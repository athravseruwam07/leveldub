import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import {
  CEFR_LEVELS,
  isCefrLevel,
  isTargetLanguage,
  TARGET_LANGUAGES,
  type AppConfig,
  type CefrLevel,
  type JobEvent,
  type LanguageCode,
  type PlaybackManifest,
  type VideoSummary,
} from "@leveldub/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { nanoid } from "nanoid";
import { z } from "zod";
import { config, configWarnings } from "../config.js";
import { jobEvents, jobs, toJobDto, type JobRecord } from "../db/jobs.js";
import { learning } from "../db/learning.js";
import { segments } from "../db/segments.js";
import { toAdaptedDto, toTrackDto, tracks } from "../db/tracks.js";
import { toVideoDto, videos, type VideoRecord } from "../db/videos.js";
import { AppError } from "../errors.js";
import { runner } from "../jobs/runner.js";
import { parseYouTubeId } from "../media/youtube.js";
import { paths } from "../storage/paths.js";
import { submit } from "../services/submissions.js";
import { tutorContext } from "../services/tutorContext.js";

const LEARNING_EVENT_TYPES = [
  "session_started",
  "play",
  "pause",
  "seek",
  "rate_changed",
  "audio_mode_changed",
  "subtitles_toggled",
  "segment_replayed",
  "video_completed",
  "tutor_question",
  "difficulty_changed",
  "recommendation_shown",
  "quiz_answered",
] as const;

const languageSchema = z.string().refine(isTargetLanguage, "Unsupported target language");
const levelSchema = z.enum(CEFR_LEVELS);

const createFromUrl = z.object({
  url: z.string().trim().min(1, "Paste a YouTube link").max(2000),
  targetLanguage: languageSchema,
  level: levelSchema,
});

const createTrack = z.object({ targetLanguage: languageSchema, level: levelSchema });

const recordEvents = z.object({
  events: z
    .array(
      z.object({
        type: z.enum(LEARNING_EVENT_TYPES),
        videoTimeSec: z.number().finite().min(0),
        segmentId: z.string().max(64).nullable(),
        payload: z.record(z.string(), z.unknown()).optional(),
        at: z.string().max(40).optional(),
      }),
    )
    .max(500),
});

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError("INVALID_REQUEST", r.error.issues[0]?.message ?? "Invalid request", { status: 400 });
  return r.data;
}

function notFound(what: string): never {
  throw new AppError("NOT_FOUND", `${what} not found.`, { status: 404 });
}

function summarize(v: VideoRecord): VideoSummary {
  const latest = jobs.latestForVideo(v.id);
  return {
    video: toVideoDto(v),
    tracks: tracks.listForVideo(v.id).map((t) => ({ id: t.id, language: t.language, level: t.level, status: t.status, createdAt: t.createdAt })),
    latestJob: latest ? toJobDto(latest) : null,
  };
}

export async function registerRoutes(app: FastifyInstance) {
  app.get("/api/health", async () => ({ ok: true }));

  app.get("/api/config", async (): Promise<AppConfig> => ({
    maxVideoSeconds: config.maxVideoSeconds,
    maxUploadMb: config.maxUploadMb,
    targetLanguages: TARGET_LANGUAGES.map((l) => ({ code: l.code, name: l.name, nativeName: l.nativeName })),
    configWarnings: configWarnings(),
  }));

  // ── Jobs ────────────────────────────────────────────────────────────────
  app.post("/api/jobs", async (req, reply) => {
    const body = parse(createFromUrl, req.body);
    const youtubeId = parseYouTubeId(body.url);
    if (!youtubeId)
      throw new AppError("INVALID_URL", "That doesn't look like a YouTube video link. Paste a link like youtube.com/watch?v=…");
    const res = submit({
      input: { source: "youtube", url: `https://www.youtube.com/watch?v=${youtubeId}`, youtubeId },
      sourceKey: `youtube:${youtubeId}`,
      language: body.targetLanguage as LanguageCode,
      level: body.level,
    });
    return reply.code(res.reused ? 200 : 202).send(res);
  });

  app.post("/api/jobs/upload", async (req, reply) => {
    if (!req.isMultipart()) throw new AppError("INVALID_REQUEST", "Send the video as multipart/form-data.");
    const fields: Record<string, string> = {};
    let upload: { path: string; name: string; sha256: string; size: number } | null = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === "field") {
          fields[part.fieldname] = String(part.value);
          continue;
        }
        if (part.fieldname !== "file" || upload) {
          part.file.resume();
          continue;
        }
        const name = path.basename(part.filename || "video.mp4");
        if (!/\.mp4$/i.test(name) && part.mimetype !== "video/mp4") {
          part.file.resume();
          throw new AppError("UNSUPPORTED_FILE", "Only MP4 videos are supported. Convert the file to .mp4 and try again.");
        }
        const dest = path.join(paths.uploadsDir(), `${nanoid(12)}.mp4`);
        const hash = createHash("sha256");
        let size = 0;
        const tap = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            size += chunk.length;
            cb(null, chunk);
          },
        });
        try {
          await pipeline(part.file, tap, createWriteStream(dest));
        } catch (err) {
          await rm(dest, { force: true });
          throw err;
        }
        if (part.file.truncated) {
          await rm(dest, { force: true });
          throw new AppError("FILE_TOO_LARGE", `This file is larger than ${config.maxUploadMb} MB.`, { status: 413 });
        }
        if (size === 0) {
          await rm(dest, { force: true });
          throw new AppError("EMPTY_FILE", "The uploaded file is empty.");
        }
        upload = { path: dest, name, sha256: hash.digest("hex"), size };
      }
    } catch (err) {
      if (upload) await rm(upload.path, { force: true });
      if ((err as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE")
        throw new AppError("FILE_TOO_LARGE", `This file is larger than ${config.maxUploadMb} MB.`, { status: 413 });
      throw err;
    }
    if (!upload) throw new AppError("NO_FILE", "Choose an MP4 file to upload.");
    const language = fields.targetLanguage ?? "";
    const level = fields.level ?? "";
    if (!isTargetLanguage(language) || !isCefrLevel(level)) {
      await rm(upload.path, { force: true });
      throw new AppError("INVALID_REQUEST", "Choose a target language and level.");
    }
    const res = submit({
      input: { source: "upload", filePath: upload.path, originalName: upload.name, sha256: upload.sha256 },
      sourceKey: `upload:${upload.sha256}`,
      language,
      level: level as CefrLevel,
    });
    // The new job owns the file; drop it if the work was already done or shared.
    const owned = !res.reused && jobs.get(res.job.id)?.input.source === "upload";
    const ownsThisFile = owned && (jobs.get(res.job.id)!.input as { filePath: string }).filePath === upload.path;
    if (!ownsThisFile) await rm(upload.path, { force: true });
    return reply.code(res.reused ? 200 : 202).send(res);
  });

  app.get<{ Params: { jobId: string } }>("/api/jobs/:jobId", async (req) => {
    const job = jobs.get(req.params.jobId) ?? notFound("Job");
    return toJobDto(job);
  });

  app.get<{ Params: { jobId: string } }>("/api/jobs/:jobId/events", (req, reply) => {
    const job = jobs.get(req.params.jobId) ?? notFound("Job");
    streamJob(reply, job, req.raw);
  });

  app.post<{ Params: { jobId: string } }>("/api/jobs/:jobId/retry", async (req) => {
    const job = jobs.get(req.params.jobId) ?? notFound("Job");
    if (job.status !== "failed") throw new AppError("NOT_RETRYABLE", "Only failed jobs can be retried.", { status: 409 });
    return toJobDto(runner.retry(job));
  });

  // ── Videos & tracks ─────────────────────────────────────────────────────
  app.get("/api/videos", async () =>
    videos
      .listRecent(30)
      .map(summarize)
      // Hide entries that never became playable unless they are still processing.
      .filter((s) => s.video.videoUrl || s.latestJob?.status === "queued" || s.latestJob?.status === "running"),
  );

  app.get<{ Params: { videoId: string } }>("/api/videos/:videoId", async (req) => {
    const v = videos.get(req.params.videoId) ?? notFound("Video");
    return summarize(v);
  });

  app.post<{ Params: { videoId: string } }>("/api/videos/:videoId/tracks", async (req, reply) => {
    const v = videos.get(req.params.videoId) ?? notFound("Video");
    const body = parse(createTrack, req.body);
    const res = submit({
      input: { source: "existing", videoId: v.id },
      sourceKey: v.sourceKey,
      language: body.targetLanguage as LanguageCode,
      level: body.level,
    });
    return reply.code(res.reused ? 200 : 202).send(res);
  });

  app.get<{ Params: { trackId: string } }>("/api/tracks/:trackId/playback", async (req): Promise<PlaybackManifest> => {
    const track = tracks.get(req.params.trackId) ?? notFound("Track");
    if (track.status !== "ready") throw new AppError("TRACK_NOT_READY", "This track is still being generated.", { status: 409 });
    const video = videos.get(track.videoId) ?? notFound("Video");
    return {
      video: toVideoDto(video),
      track: toTrackDto(track),
      segments: segments.listForVideo(video.id),
      adaptedSegments: tracks.segments(track.id).map(toAdaptedDto),
      subtitles: tracks.subtitles(track.id),
      siblingTracks: tracks
        .listForVideo(video.id)
        .filter((t) => t.language === track.language && t.id !== track.id)
        .map((t) => ({ id: t.id, level: t.level, status: t.status })),
    };
  });

  app.get<{ Params: { trackId: string }; Querystring: { t?: string; sessionId?: string } }>(
    "/api/tracks/:trackId/context",
    async (req) => {
      const track = tracks.get(req.params.trackId) ?? notFound("Track");
      const t = Number(req.query.t ?? 0);
      return tutorContext(track, Number.isFinite(t) ? t : 0, { sessionId: req.query.sessionId });
    },
  );

  // ── Learning sessions ───────────────────────────────────────────────────
  app.post("/api/sessions", async (req, reply) => {
    const { trackId } = parse(z.object({ trackId: z.string().min(1) }), req.body);
    const track = tracks.get(trackId) ?? notFound("Track");
    return reply.code(201).send(learning.createSession({ videoId: track.videoId, trackId, language: track.language, level: track.level }));
  });

  app.post<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/events", async (req) => {
    const session = learning.getSession(req.params.sessionId) ?? notFound("Session");
    const body = parse(recordEvents, typeof req.body === "string" ? JSON.parse(req.body) : req.body);
    const accepted = learning.recordEvents(
      session.id,
      body.events.map((e) => ({
        type: e.type,
        videoTimeSec: e.videoTimeSec,
        segmentId: e.segmentId,
        payload: e.payload ?? {},
        clientAt: e.at ?? null,
      })),
    );
    return { accepted };
  });

  app.get<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/events", async (req) => {
    learning.getSession(req.params.sessionId) ?? notFound("Session");
    return learning.listEvents(req.params.sessionId);
  });
}

/** Server-Sent Events: current state first, then every change until done. */
function streamJob(reply: FastifyReply, job: JobRecord, raw: NodeJS.EventEmitter) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  const send = (j: JobRecord) => {
    const event: JobEvent = { type: "job", job: toJobDto(j) };
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  send(job);
  const onJob = (j: JobRecord) => {
    if (j.id === job.id) send(j);
  };
  jobEvents.on("job", onJob);
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
  const close = () => {
    clearInterval(heartbeat);
    jobEvents.off("job", onJob);
  };
  raw.on("close", close);
  res.on("close", close);
}

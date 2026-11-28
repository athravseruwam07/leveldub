/** Phase 2 routes: live control, tutor, difficulty, insights, quizzes. See packages/shared/src/live.ts. */
import {
  CEFR_LEVELS,
  type LiveCommandResponse,
  type LiveSessionInfo,
  type PlayerAction,
} from "@leveldub/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { learning } from "../db/learning.js";
import { tracks } from "../db/tracks.js";
import { videos } from "../db/videos.js";
import { AppError } from "../errors.js";
import { changeDifficulty, syncSessionTrack } from "../services/difficulty.js";
import { insightsFor } from "../services/insights.js";
import { liveHub } from "../services/liveHub.js";
import { createQuiz, getQuiz, submitQuiz } from "../services/quiz.js";
import { askTutor, tutorAudio, tutorHistory } from "../services/tutor.js";
import { transcribeClip } from "../ai/elevenlabs.js";

const snapshotSchema = z.object({
  currentTime: z.number(),
  duration: z.number(),
  playing: z.boolean(),
  rate: z.number(),
  volume: z.number(),
  muted: z.boolean(),
  audioMode: z.enum(["original", "dubbed"]),
  subtitles: z.object({ target: z.boolean(), source: z.boolean() }),
  fullscreen: z.boolean(),
  activeSegmentId: z.string().nullable(),
});

const actionSchema: z.ZodType<PlayerAction> = z.union([
  z.object({ type: z.enum(["play", "pause", "togglePlay", "previousSegment", "nextSegment"]) }),
  z.object({ type: z.literal("seek"), time: z.number().min(0) }),
  z.object({ type: z.literal("seekBy"), seconds: z.number() }),
  z.object({ type: z.literal("setRate"), rate: z.number().min(0.25).max(3) }),
  z.object({ type: z.literal("setVolume"), volume: z.number().min(0).max(1) }),
  z.object({ type: z.literal("setMuted"), muted: z.boolean() }),
  z.object({ type: z.literal("setAudioMode"), mode: z.enum(["original", "dubbed"]) }),
  z.object({ type: z.literal("setSubtitleVisible"), slot: z.enum(["target", "source"]), visible: z.boolean() }),
  z.object({ type: z.literal("toggleSubtitle"), slot: z.enum(["target", "source"]) }),
  z.object({ type: z.literal("replaySegment"), segmentId: z.string().optional(), rate: z.number().min(0.25).max(2).optional() }),
  z.object({ type: z.literal("seekToSegment"), segmentId: z.string() }),
  z.object({ type: z.literal("setFullscreen"), fullscreen: z.boolean() }),
]) as z.ZodType<PlayerAction>;

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError("INVALID_REQUEST", r.error.issues[0]?.message ?? "Invalid request", { status: 400 });
  return r.data;
}

const source = z.enum(["voiceos", "app"]).optional();

export async function registerLiveRoutes(app: FastifyInstance) {
  // ── Live channel ──────────────────────────────────────────────────────
  app.get<{ Params: { sessionId: string } }>("/api/live/:sessionId/stream", (req, reply) => {
    if (!learning.getSession(req.params.sessionId)) throw new AppError("NOT_FOUND", "Session not found.", { status: 404 });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");
    const detach = liveHub.attach(req.params.sessionId, res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15_000);
    const close = () => {
      clearInterval(heartbeat);
      detach();
    };
    req.raw.on("close", close);
  });

  app.post<{ Params: { sessionId: string } }>("/api/live/:sessionId/state", async (req) => {
    const body = parse(z.object({ trackId: z.string(), snapshot: snapshotSchema, visible: z.boolean() }), req.body);
    if (!learning.getSession(req.params.sessionId)) throw new AppError("NOT_FOUND", "Session not found.", { status: 404 });
    liveHub.report(req.params.sessionId, body);
    syncSessionTrack(req.params.sessionId, body.trackId);
    return { ok: true };
  });

  app.get("/api/live/current", async (): Promise<LiveSessionInfo> => {
    const p = liveHub.current();
    if (!p?.trackId) throw new AppError("NO_ACTIVE_PLAYER", "Nothing is playing in LevelDub right now.", { status: 404 });
    const track = tracks.get(p.trackId);
    const video = track ? videos.get(track.videoId) : null;
    if (!track || !video) throw new AppError("NO_ACTIVE_PLAYER", "Nothing is playing in LevelDub right now.", { status: 404 });
    return {
      sessionId: p.sessionId,
      trackId: track.id,
      videoId: video.id,
      videoTitle: video.title,
      level: track.level,
      snapshot: p.snapshot,
      lastSeenSec: Math.round((Date.now() - p.lastSeen) / 1000),
    };
  });

  app.post("/api/live/command", async (req): Promise<LiveCommandResponse> => {
    const body = parse(
      z.object({ sessionId: z.string().optional(), action: actionSchema, source, label: z.string().max(80).optional() }),
      req.body,
    );
    const p = body.sessionId ? liveHub.get(body.sessionId) : liveHub.current();
    if (!p) return { delivered: false, sessionId: null, snapshot: null };
    const delivered = liveHub.send(p.sessionId, {
      type: "action",
      id: liveHub.newId(),
      action: body.action,
      source: body.source ?? "voiceos",
      label: body.label ?? null,
    });
    return { delivered, sessionId: p.sessionId, snapshot: p.snapshot };
  });

  // ── Tutor ─────────────────────────────────────────────────────────────
  app.post("/api/tutor/ask", async (req) => {
    const body = parse(
      z.object({ question: z.string().trim().min(1).max(500), sessionId: z.string().optional(), timeSec: z.number().min(0).optional(), source }),
      req.body,
    );
    return askTutor(body);
  });

  /** Push-to-talk: a recorded spoken question (multipart: audio, sessionId, timeSec). */
  app.post("/api/tutor/ask-audio", async (req) => {
    if (!req.isMultipart()) throw new AppError("INVALID_REQUEST", "Send the question as multipart/form-data.");
    const fields: Record<string, string> = {};
    let audio: { data: Buffer; mime: string } | null = null;
    for await (const part of req.parts({ limits: { fileSize: 10 * 1024 * 1024 } })) {
      if (part.type === "field") fields[part.fieldname] = String(part.value);
      else if (part.fieldname === "audio" && !audio) audio = { data: await part.toBuffer(), mime: part.mimetype || "audio/webm" };
      else part.file.resume();
    }
    if (!audio || audio.data.length < 1000)
      throw new AppError("NO_QUESTION", "I didn't hear anything. Hold T, ask your question, then let go.");
    const question = await transcribeClip(audio.data, audio.mime);
    if (question.replace(/[^\p{L}\p{N}]/gu, "").length < 2)
      throw new AppError("NO_QUESTION", "I didn't catch a question. Hold T, ask, then let go.");
    const timeSec = Number(fields.timeSec);
    return askTutor({
      question,
      ...(fields.sessionId ? { sessionId: fields.sessionId } : {}),
      ...(Number.isFinite(timeSec) && timeSec >= 0 ? { timeSec } : {}),
      source: "app",
    });
  });

  app.get<{ Params: { id: string }; Querystring: { kind?: string } }>("/api/tutor/answers/:id/audio", async (req, reply) => {
    const kind = req.query.kind === "pronunciation" ? "pronunciation" : "speech";
    const audio = await tutorAudio(req.params.id, kind);
    if (!audio) throw new AppError("NOT_FOUND", "No audio for this answer.", { status: 404 });
    return reply.header("content-type", "audio/mpeg").header("cache-control", "private, max-age=86400").send(audio);
  });

  app.get<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/tutor", async (req) => tutorHistory(req.params.sessionId));

  // ── Difficulty & insights ─────────────────────────────────────────────
  app.post<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/difficulty", async (req) => {
    const body = parse(
      z.object({ direction: z.enum(["easier", "harder"]).optional(), level: z.enum(CEFR_LEVELS).optional(), source }),
      req.body ?? {},
    );
    const { sessionId: _s, ...change } = changeDifficulty(req.params.sessionId, body);
    return change;
  });

  /** Difficulty change for whatever is playing now (VoiceOS). */
  app.post("/api/live/difficulty", async (req) => {
    const body = parse(z.object({ direction: z.enum(["easier", "harder"]).optional(), level: z.enum(CEFR_LEVELS).optional() }), req.body ?? {});
    return changeDifficulty(undefined, { ...body, source: "voiceos" });
  });

  app.get<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/insights", async (req) => insightsFor(req.params.sessionId));

  // ── Quizzes ───────────────────────────────────────────────────────────
  app.post<{ Params: { sessionId: string } }>("/api/sessions/:sessionId/quiz", async (req) => createQuiz(req.params.sessionId));
  app.get<{ Params: { quizId: string } }>("/api/quizzes/:quizId", async (req) => getQuiz(req.params.quizId));
  app.post<{ Params: { quizId: string } }>("/api/quizzes/:quizId/answers", async (req) => {
    const body = parse(z.object({ answers: z.array(z.object({ questionId: z.string(), answer: z.string().max(300) })).max(50) }), req.body);
    return submitQuiz(req.params.quizId, body);
  });
}

/**
 * Ingest: get a playable video, its audio and an English transcript with
 * canonical dialogue segments. Every step is skipped when its output already
 * exists, so retries and repeat submissions resume instead of restarting.
 */
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { SOURCE_LANGUAGE, LANGUAGES } from "@leveldub/shared";
import { nanoid } from "nanoid";
import { transcribe, type ScribeResult } from "../ai/elevenlabs.js";
import { config } from "../config.js";
import { segments as segmentRepo } from "../db/segments.js";
import { videos, type VideoRecord } from "../db/videos.js";
import { AppError } from "../errors.js";
import { extractAudio, extractPoster, normalizeVideo, probe } from "../media/ffmpeg.js";
import { separateBackground } from "../media/separation.js";
import { downloadYouTube, fetchYouTubeInfo } from "../media/youtube.js";
import { segmentWords, type TimedWord } from "../pipeline/segmenter.js";
import { ensureDir, paths } from "../storage/paths.js";
import type { JobContext } from "./context.js";

/** Background separation runs alongside transcription and dubbing. */
const separationTasks = new Map<string, Promise<string | null>>();

/** Isolated voices from separation (speaker cloning samples). */
export function vocalsPath(videoId: string) {
  return path.join(paths.videoDir(videoId), "vocals.wav");
}

export function startSeparation(video: VideoRecord): Promise<string | null> {
  const target = path.join(paths.videoDir(video.id), "background.wav");
  const vocals = vocalsPath(video.id);
  // Re-run only when cloning needs the voice stem an older video doesn't have.
  if (existsSync(target) && (existsSync(vocals) || !config.voiceCloning)) return Promise.resolve(target);
  let task = separationTasks.get(video.id);
  if (!task && video.audioPath) {
    const work = ensureDir(paths.tmpDir(`sep_${video.id}`));
    task = separateBackground(video.audioPath, target, work, vocals)
      .then((p) => {
        if (p) videos.update(video.id, { backgroundPath: p, backgroundMode: "separated" });
        return p;
      })
      .catch(() => null)
      .finally(() => {
        separationTasks.delete(video.id);
        void rm(work, { recursive: true, force: true });
      });
    separationTasks.set(video.id, task);
  }
  return task ?? Promise.resolve(null);
}

function checkDuration(seconds: number) {
  if (!seconds || seconds < 2)
    throw new AppError("VIDEO_TOO_SHORT", "This video is too short to dub. Try one with spoken dialogue.");
  if (seconds > config.maxVideoSeconds) {
    const max = Math.round(config.maxVideoSeconds / 60);
    throw new AppError("VIDEO_TOO_LONG", `This video is ${Math.round(seconds / 60)} minutes long. The limit is ${max} minutes.`);
  }
}

/** Resolve or create the video record and make sure the playable MP4 exists. */
async function loadVideo(ctx: JobContext): Promise<VideoRecord> {
  const input = ctx.job.input;
  ctx.stage("loading_video");

  if (input.source === "existing") {
    const v = videos.get(input.videoId);
    if (!v) throw new AppError("VIDEO_NOT_FOUND", "This video no longer exists.");
    return v;
  }

  let video: VideoRecord | null;
  if (input.source === "youtube") {
    const sourceKey = `youtube:${input.youtubeId}`;
    video = videos.findBySourceKey(sourceKey);
    if (!video?.videoPath || !existsSync(video.videoPath)) {
      ctx.progress(0.02, "Checking the video on YouTube");
      const info = await fetchYouTubeInfo(input.youtubeId);
      if (info.isLive) throw new AppError("VIDEO_LIVE", "Live streams can't be dubbed. Try a regular video.");
      checkDuration(info.durationSec);
      video ??= videos.insert({
        id: `vid_${nanoid(10)}`,
        sourceType: "youtube",
        sourceRef: input.url,
        sourceKey,
        title: info.title,
        sourceLanguage: SOURCE_LANGUAGE,
      });
      ctx.setVideo(video.id);
      ctx.progress(0.05, "Downloading from YouTube");
      const file = await downloadYouTube(input.youtubeId, ctx.tmpDir, (p) => ctx.progress(0.05 + p * 0.6, "Downloading from YouTube"));
      video = await finalizeVideoFile(ctx, video, file, 0.65);
    }
  } else {
    const sourceKey = `upload:${input.sha256}`;
    video = videos.findBySourceKey(sourceKey);
    if (!video?.videoPath || !existsSync(video.videoPath)) {
      if (!existsSync(input.filePath))
        throw new AppError("UPLOAD_MISSING", "The uploaded file is no longer available. Please upload it again.");
      // Validate before creating a library entry, so broken files leave no trace.
      const info = await probe(input.filePath);
      if (!info.video) throw new AppError("NO_VIDEO_STREAM", "This file has no video track.");
      if (!info.audio) throw new AppError("NO_AUDIO", "This video has no audio track, so there's no dialogue to dub.");
      checkDuration(info.durationSec);
      video ??= videos.insert({
        id: `vid_${nanoid(10)}`,
        sourceType: "upload",
        sourceRef: input.originalName,
        sourceKey,
        title: input.originalName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Uploaded video",
        sourceLanguage: SOURCE_LANGUAGE,
      });
      ctx.setVideo(video.id);
      video = await finalizeVideoFile(ctx, video, input.filePath, 0.1);
    }
  }
  ctx.setVideo(video.id);
  return video;
}

async function finalizeVideoFile(ctx: JobContext, video: VideoRecord, file: string, base: number) {
  const info = await probe(file);
  if (!info.video) throw new AppError("NO_VIDEO_STREAM", "This file has no video track.");
  if (!info.audio) throw new AppError("NO_AUDIO", "This video has no audio track, so there's no dialogue to dub.");
  checkDuration(info.durationSec);
  const dir = ensureDir(paths.videoDir(video.id));
  const out = path.join(dir, "video.mp4");
  const tmpOut = path.join(ctx.tmpDir, "normalized.mp4");
  ctx.progress(base, "Preparing the video for playback");
  await normalizeVideo(file, tmpOut, info, (p) => ctx.progress(base + p * (0.95 - base), "Preparing the video for playback"));
  const { rename } = await import("node:fs/promises");
  await rename(tmpOut, out);
  const final = await probe(out);
  const poster = path.join(dir, "poster.jpg");
  await extractPoster(out, poster, Math.min(final.durationSec * 0.15, 20)).catch(() => undefined);
  return videos.update(video.id, {
    videoPath: out,
    posterPath: existsSync(poster) ? poster : null,
    durationSec: final.durationSec,
    width: final.video?.width ?? null,
    height: final.video?.height ?? null,
  });
}

async function ensureAudio(ctx: JobContext, video: VideoRecord): Promise<VideoRecord> {
  ctx.stage("extracting_audio");
  const dir = paths.videoDir(video.id);
  const master = path.join(dir, "audio.wav");
  const stt = path.join(dir, "stt.mp3");
  if (!existsSync(master) || !existsSync(stt)) {
    await extractAudio(video.videoPath!, master, stt, video.durationSec);
  }
  ctx.progress(1);
  return videos.update(video.id, { audioPath: master, sttAudioPath: stt });
}

function scribeWords(result: ScribeResult): TimedWord[] {
  return (result.words ?? [])
    .filter((w) => w.type === "word" && typeof w.start === "number" && typeof w.end === "number" && w.text.trim())
    .map((w) => ({ text: w.text.trim(), start: w.start!, end: Math.max(w.end!, w.start!), speaker: w.speaker_id ?? "speaker_0" }));
}

async function ensureTranscript(ctx: JobContext, video: VideoRecord) {
  ctx.stage("transcribing", "Listening to the dialogue");
  if (segmentRepo.hasTranscript(video.id) && segmentRepo.listForVideo(video.id).length) {
    ctx.progress(1);
    return;
  }
  const result = await transcribe(video.sttAudioPath!);
  const sourceIso3 = LANGUAGES[video.sourceLanguage].iso6393;
  const detected = (result.language_code ?? "").toLowerCase();
  if (detected && detected !== sourceIso3 && detected !== video.sourceLanguage && (result.language_probability ?? 0) > 0.75) {
    throw new AppError(
      "WRONG_SOURCE_LANGUAGE",
      `This video's dialogue doesn't seem to be in ${LANGUAGES[video.sourceLanguage].name}. Only ${LANGUAGES[video.sourceLanguage].name} videos are supported right now.`,
    );
  }
  const words = scribeWords(result);
  if (words.length < 3) throw new AppError("NO_SPEECH", "We couldn't find any spoken dialogue in this video.");
  const segs = segmentWords(video.id, words);
  const rawPath = path.join(paths.videoDir(video.id), "transcript.json");
  await writeFile(rawPath, JSON.stringify(result));
  segmentRepo.replaceForVideo(
    {
      videoId: video.id,
      language: video.sourceLanguage,
      provider: "elevenlabs",
      model: config.elevenlabs.sttModel,
      detectedLanguage: result.language_code ?? null,
      languageProbability: result.language_probability ?? null,
      rawPath,
    },
    segs,
  );
  ctx.progress(1, `${segs.length} lines of dialogue`);
  ctx.log.info("Segmented transcript", { words: words.length, segments: segs.length });
}

export async function ingest(ctx: JobContext): Promise<VideoRecord> {
  let video = await loadVideo(ctx);
  if (video.ingestStatus === "ready" && segmentRepo.listForVideo(video.id).length) {
    ctx.skip(["loading_video", "extracting_audio", "transcribing"]);
    startSeparation(video);
    return video;
  }
  video = await ensureAudio(ctx, video);
  startSeparation(video); // runs in parallel with transcription and dubbing
  await ensureTranscript(ctx, video);
  return videos.update(video.id, { ingestStatus: "ready" });
}

export function separationFor(video: VideoRecord) {
  return startSeparation(video);
}

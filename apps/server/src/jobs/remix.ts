/**
 * Rebuild a finished track's full-length audio from its stored per-line clips
 * and the video's background. No AI calls: used when the mixing method
 * changes, so existing tracks pick it up for free.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { tracks } from "../db/tracks.js";
import { segments } from "../db/segments.js";
import { videos } from "../db/videos.js";
import { decodeToFloat32 } from "../media/ffmpeg.js";
import { buildDuckedBackground, buildSpeechTimeline, mixTrack, writeSpeechWav } from "../pipeline/mixer.js";
import { SAMPLE_RATE } from "../pipeline/speech.js";
import { ensureDir, paths } from "../storage/paths.js";

export async function remixTrack(trackId: string): Promise<void> {
  const track = tracks.get(trackId);
  if (!track || track.status !== "ready" || !track.audioPath) throw new Error(`Track ${trackId} is not ready`);
  const video = videos.get(track.videoId)!;
  const lines = tracks.segments(trackId);
  const work = await mkdtemp(path.join(ensureDir(paths.tmpDir("remix")), `${trackId}-`));
  try {
    const placed = await Promise.all(
      lines.map(async (l) => {
        if (!l.clipPath || !existsSync(l.clipPath)) throw new Error(`Missing clip for ${l.segmentId}`);
        return { start: l.start, samples: await decodeToFloat32(l.clipPath, SAMPLE_RATE) };
      }),
    );
    let background = video.backgroundPath && existsSync(video.backgroundPath) ? video.backgroundPath : null;
    let mode: "separated" | "ducked" = "separated";
    if (!background) {
      mode = "ducked";
      background = path.join(work, "background.wav");
      const windows = [
        ...segments.listForVideo(video.id).map((s) => ({ start: s.start, end: s.end })),
        ...placed.map((p) => ({ start: p.start, end: p.start + p.samples.length / SAMPLE_RATE })),
      ];
      await buildDuckedBackground(video.audioPath!, windows, background);
    }
    const speechWav = path.join(work, "speech.wav");
    await writeSpeechWav(buildSpeechTimeline(placed, video.durationSec), speechWav);
    const out = path.join(work, "dub.m4a");
    await mixTrack({ backgroundWav: background, speechWav, output: out, durationSec: video.durationSec });
    await rename(out, track.audioPath);
    // Touch the track so its audio URL changes and browsers fetch the new mix.
    tracks.update(trackId, { backgroundMode: mode });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

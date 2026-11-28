import { config } from "../config.js";
import { AppError } from "../errors.js";
import { run, type RunOptions } from "./process.js";

export interface ProbeResult {
  durationSec: number;
  formatName: string;
  video: { codec: string; width: number; height: number; pixFmt: string | null } | null;
  audio: { codec: string; channels: number; sampleRate: number } | null;
}

interface FfprobeJson {
  format?: { duration?: string; format_name?: string };
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    channels?: number;
    sample_rate?: string;
    duration?: string;
    disposition?: { attached_pic?: number };
  }[];
}

export async function probe(file: string): Promise<ProbeResult> {
  const r = await run(config.binaries.ffprobe, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    file,
  ]);
  if (r.code !== 0) throw new AppError("UNREADABLE_MEDIA", "This file isn't a video we can read.", { cause: r.stderr });
  const j = JSON.parse(r.stdout) as FfprobeJson;
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const duration = Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0);
  return {
    durationSec: Number.isFinite(duration) ? duration : 0,
    formatName: j.format?.format_name ?? "",
    video: v ? { codec: v.codec_name ?? "", width: v.width ?? 0, height: v.height ?? 0, pixFmt: v.pix_fmt ?? null } : null,
    audio: a ? { codec: a.codec_name ?? "", channels: a.channels ?? 0, sampleRate: Number(a.sample_rate ?? 0) } : null,
  };
}

export async function audioDuration(file: string): Promise<number> {
  return (await probe(file)).durationSec;
}

/**
 * Run ffmpeg, reporting 0–1 progress against an expected output duration.
 * Throws with the tail of stderr on failure.
 */
export async function ffmpeg(
  args: string[],
  opts: { expectedDurationSec?: number; onProgress?: (p: number) => void } & Pick<RunOptions, "signal"> = {},
): Promise<void> {
  const full = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", ...args];
  const r = await run(config.binaries.ffmpeg, full, {
    signal: opts.signal,
    onLine: (line, stream) => {
      if (stream !== "stdout" || !opts.onProgress || !opts.expectedDurationSec) return;
      const m = /^out_time_us=(\d+)/.exec(line);
      if (m) opts.onProgress(Math.min(1, Number(m[1]) / 1e6 / opts.expectedDurationSec));
    },
  });
  if (r.code !== 0) {
    throw new Error(`ffmpeg failed (${r.code}): ${r.stderr.trim().split("\n").slice(-6).join(" | ")}`);
  }
}

/** True if browsers can play this file as-is (after a faststart remux). */
export function isBrowserFriendly(p: ProbeResult): boolean {
  const videoOk = p.video?.codec === "h264" && (p.video.pixFmt === "yuv420p" || p.video.pixFmt === "yuvj420p");
  const audioOk = !p.audio || p.audio.codec === "aac" || p.audio.codec === "mp3";
  return videoOk && audioOk && p.formatName.includes("mp4");
}

/** Produce a web-playable MP4 (H.264/AAC, faststart), remuxing when possible. */
export async function normalizeVideo(
  input: string,
  output: string,
  p: ProbeResult,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  if (isBrowserFriendly(p)) {
    await ffmpeg(["-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart", output], {
      expectedDurationSec: p.durationSec,
      onProgress,
    });
    return;
  }
  await ffmpeg(
    [
      "-i",
      input,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "scale='min(1280,iw)':-2:flags=bicubic,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      output,
    ],
    { expectedDurationSec: p.durationSec, onProgress },
  );
}

export async function extractPoster(input: string, output: string, atSec: number): Promise<void> {
  await ffmpeg(["-ss", atSec.toFixed(2), "-i", input, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "3", output]);
}

/** Master audio for mixing/separation and a compact mono copy for transcription. */
export async function extractAudio(input: string, masterWav: string, sttMp3: string, durationSec: number) {
  await ffmpeg(["-i", input, "-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", masterWav], {
    expectedDurationSec: durationSec,
  });
  await ffmpeg(["-i", masterWav, "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k", sttMp3]);
}

/** Decode any audio file to mono float32 PCM samples, optionally through a filter chain. */
export async function decodeToFloat32(file: string, sampleRate: number, audioFilter?: string): Promise<Float32Array> {
  const { spawn } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    const child = spawn(config.binaries.ffmpeg, [
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      "-i",
      file,
      ...(audioFilter ? ["-af", audioFilter] : []),
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-f",
      "f32le",
      "pipe:1",
    ]);
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg decode failed: ${stderr.slice(-400)}`));
      const buf = Buffer.concat(chunks);
      const out = new Float32Array(buf.length / 4);
      for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

/** Encode mono float32 samples straight to an AAC .m4a file. */
export async function encodeSamplesToM4a(samples: Float32Array, sampleRate: number, output: string): Promise<void> {
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(config.binaries.ffmpeg, [
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "f32le",
      "-ar",
      String(sampleRate),
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-movflags",
      "+faststart",
      output,
    ]);
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg encode failed: ${stderr.slice(-400)}`))));
    child.stdin.on("error", reject);
    child.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  });
}

/** Write mono float32 samples to a 16-bit WAV file. */
export async function writeWav(file: string, samples: Float32Array, sampleRate: number): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    data.writeInt16LE(Math.round(s * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  await writeFile(file, Buffer.concat([header, data]));
}

/** Build an ffmpeg atempo chain for any factor (each stage must be 0.5–2). */
export function atempoChain(factor: number): string {
  const parts: string[] = [];
  let f = factor;
  while (f > 2) {
    parts.push("atempo=2");
    f /= 2;
  }
  while (f < 0.5) {
    parts.push("atempo=0.5");
    f /= 0.5;
  }
  parts.push(`atempo=${f.toFixed(4)}`);
  return parts.join(",");
}

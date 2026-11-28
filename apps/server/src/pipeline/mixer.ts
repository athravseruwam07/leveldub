/**
 * Builds the full-length dubbed audio track: dub lines placed at absolute
 * timeline positions over a background with the original voices removed
 * (separated) or pushed down (ducked).
 */
import { ffmpeg, decodeToFloat32, writeWav } from "../media/ffmpeg.js";
import { SAMPLE_RATE } from "./speech.js";

export interface PlacedClip {
  start: number;
  samples: Float32Array;
}

/** Mix clips onto a silent timeline of the video's length. */
export function buildSpeechTimeline(clips: PlacedClip[], durationSec: number): Float32Array {
  const timeline = new Float32Array(Math.ceil(durationSec * SAMPLE_RATE) + SAMPLE_RATE);
  for (const c of clips) {
    const offset = Math.max(0, Math.round(c.start * SAMPLE_RATE));
    const n = Math.min(c.samples.length, timeline.length - offset);
    for (let i = 0; i < n; i++) timeline[offset + i]! += c.samples[i]!;
  }
  return timeline;
}

/**
 * Fallback background when voices can't be separated: the original audio,
 * smoothly turned down wherever anyone speaks (original or dub).
 */
export async function buildDuckedBackground(
  masterWav: string,
  windows: { start: number; end: number }[],
  output: string,
): Promise<void> {
  const samples = await decodeToFloat32(masterWav, SAMPLE_RATE);
  const DUCK = 0.1;
  const RAMP = Math.floor(0.12 * SAMPLE_RATE);
  const gain = new Float32Array(samples.length).fill(1);
  for (const w of windows) {
    const a = Math.max(0, Math.floor((w.start - 0.1) * SAMPLE_RATE));
    const b = Math.min(samples.length, Math.ceil((w.end + 0.1) * SAMPLE_RATE));
    for (let i = a; i < b; i++) gain[i] = DUCK;
  }
  // Smooth the gain curve so ducking never clicks.
  const smoothed = new Float32Array(gain.length);
  let acc = 0;
  for (let i = 0; i < gain.length; i++) {
    acc += gain[i]!;
    if (i >= RAMP) acc -= gain[i - RAMP]!;
    smoothed[i] = acc / Math.min(i + 1, RAMP);
  }
  for (let i = 0; i < samples.length; i++) samples[i]! *= smoothed[i]!;
  await writeWav(output, samples, SAMPLE_RATE);
}

/** Final mix: background ducks under the dub (sidechain), limiter, AAC. */
export async function mixTrack(opts: {
  backgroundWav: string;
  speechWav: string;
  output: string;
  durationSec: number;
  onProgress?: (p: number) => void;
}): Promise<void> {
  const graph = [
    "[1:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asplit=2[sp][sc]",
    "[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.9[bg]",
    "[bg][sc]sidechaincompress=threshold=0.03:ratio=3:attack=20:release=400[bgd]",
    "[bgd][sp]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95:level=disabled[out]",
  ].join(";");
  await ffmpeg(
    [
      "-i",
      opts.backgroundWav,
      "-i",
      opts.speechWav,
      "-filter_complex",
      graph,
      "-map",
      "[out]",
      "-t",
      opts.durationSec.toFixed(3),
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      opts.output,
    ],
    { expectedDurationSec: opts.durationSec, onProgress: opts.onProgress },
  );
}

export async function writeSpeechWav(timeline: Float32Array, file: string) {
  await writeWav(file, timeline, SAMPLE_RATE);
}

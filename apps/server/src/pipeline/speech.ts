/**
 * Speech rendering for one line: synthesize, trim edge silence, measure,
 * and time-stretch to fit its slot.
 */
import { synthesize } from "../ai/elevenlabs.js";
import { atempoChain, decodeToFloat32 } from "../media/ffmpeg.js";

export const SAMPLE_RATE = 44_100;
const SILENCE = 0.006; // ≈ -44 dBFS
const LEAD_PAD = 0.02;
const TAIL_PAD = 0.08;

export interface SynthInput {
  text: string;
  voiceId: string;
  languageCode: string;
  speed: number;
  previousText?: string;
  nextText?: string;
}

export interface Clip {
  mp3Path: string;
  /** Trimmed boundaries within the mp3, in seconds. */
  trimStart: number;
  trimEnd: number;
  /** Spoken duration after trimming, at tempo 1. */
  duration: number;
}

/** Synthesize (cached) and measure a line's speech. */
export async function synthesizeClip(input: SynthInput): Promise<Clip> {
  const mp3Path = await synthesize(input);
  const samples = await decodeToFloat32(mp3Path, SAMPLE_RATE);
  let first = 0;
  let last = samples.length - 1;
  while (first < samples.length && Math.abs(samples[first]!) < SILENCE) first++;
  while (last > first && Math.abs(samples[last]!) < SILENCE) last--;
  if (first >= last) return { mp3Path, trimStart: 0, trimEnd: samples.length / SAMPLE_RATE, duration: samples.length / SAMPLE_RATE };
  const trimStart = Math.max(0, first / SAMPLE_RATE - LEAD_PAD);
  const trimEnd = Math.min(samples.length / SAMPLE_RATE, last / SAMPLE_RATE + TAIL_PAD);
  return { mp3Path, trimStart, trimEnd, duration: trimEnd - trimStart };
}

/**
 * Final samples for a clip: trimmed, sped up by `tempo` (pitch preserved),
 * optionally cut to `maxSec` with a short fade so nothing spills over the
 * next line.
 */
export async function renderClipSamples(clip: Clip, tempo: number, maxSec?: number): Promise<Float32Array> {
  const filters = [`atrim=start=${clip.trimStart.toFixed(4)}:end=${clip.trimEnd.toFixed(4)}`, "asetpts=PTS-STARTPTS"];
  if (tempo > 1.001) filters.push(atempoChain(tempo));
  let samples = await decodeToFloat32(clip.mp3Path, SAMPLE_RATE, filters.join(","));
  if (maxSec !== undefined && samples.length / SAMPLE_RATE > maxSec) {
    samples = samples.slice(0, Math.floor(maxSec * SAMPLE_RATE));
    const fade = Math.min(samples.length, Math.floor(0.06 * SAMPLE_RATE));
    for (let i = 0; i < fade; i++) samples[samples.length - 1 - i]! *= i / fade;
  }
  return samples;
}

/**
 * Original-voice dubbing: clone each speaker from their isolated voice
 * (Demucs vocals stem) with ElevenLabs Instant Voice Cloning, so the adapted
 * Spanish is spoken in their own voice. Clones are reused across levels of
 * the same video and evicted oldest-first when the account's slots run out.
 */
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { DialogueSegment } from "@leveldub/shared";
import { cloneVoice, deleteVoice, listVoices, VoiceLimitError } from "../ai/elevenlabs.js";
import { getDb, now } from "../db/database.js";
import { createLogger } from "../logger.js";
import { ffmpeg } from "../media/ffmpeg.js";

const logger = createLogger("cloning");

/** Less than this much clean speech makes a poor clone; use a stock voice instead. */
const MIN_SAMPLE_SEC = 8;
const MAX_SAMPLE_SEC = 90;

interface Row {
  video_id: string;
  speaker: string;
  voice_id: string;
}

async function existingClone(videoId: string, speaker: string): Promise<string | null> {
  const row = getDb()
    .prepare("SELECT * FROM cloned_voices WHERE video_id = ? AND speaker = ?")
    .get(videoId, speaker) as Row | undefined;
  if (!row) return null;
  const voices = await listVoices();
  if (voices.length && !voices.some((v) => v.voice_id === row.voice_id)) {
    // Deleted on the ElevenLabs side; forget it.
    getDb().prepare("DELETE FROM cloned_voices WHERE video_id = ? AND speaker = ?").run(videoId, speaker);
    return null;
  }
  getDb().prepare("UPDATE cloned_voices SET last_used_at = ? WHERE video_id = ? AND speaker = ?").run(now(), videoId, speaker);
  return row.voice_id;
}

/** Drop a clone ElevenLabs won't use, so later jobs don't retry it. */
export async function forgetClone(videoId: string, voiceId: string): Promise<void> {
  getDb().prepare("DELETE FROM cloned_voices WHERE video_id = ? AND voice_id = ?").run(videoId, voiceId);
  await deleteVoice(voiceId).catch(() => undefined);
}

/** Free a voice slot by deleting the least recently used clone from another video. */
async function evictOne(exceptVideoId: string): Promise<boolean> {
  const row = getDb()
    .prepare("SELECT * FROM cloned_voices WHERE video_id != ? ORDER BY last_used_at LIMIT 1")
    .get(exceptVideoId) as Row | undefined;
  if (!row) return false;
  await deleteVoice(row.voice_id);
  getDb().prepare("DELETE FROM cloned_voices WHERE video_id = ? AND speaker = ?").run(row.video_id, row.speaker);
  logger.info("Evicted cloned voice to free a slot", { videoId: row.video_id, speaker: row.speaker });
  return true;
}

/** Concatenate the speaker's longest lines from the vocals stem into one sample. */
async function buildSample(vocalsWav: string, lines: DialogueSegment[], out: string): Promise<number> {
  const picked: { start: number; end: number }[] = [];
  let total = 0;
  for (const s of [...lines].sort((a, b) => b.end - b.start - (a.end - a.start))) {
    if (total >= MAX_SAMPLE_SEC) break;
    const len = Math.min(s.end - s.start, MAX_SAMPLE_SEC - total);
    if (len < 0.8) continue;
    picked.push({ start: s.start, end: s.start + len });
    total += len;
  }
  if (total < MIN_SAMPLE_SEC) return total;
  picked.sort((a, b) => a.start - b.start);
  const filter = picked
    .map((w, i) => `[0:a]atrim=start=${w.start.toFixed(2)}:end=${w.end.toFixed(2)},asetpts=N/SR/TB[a${i}]`)
    .join(";");
  const concat = `${picked.map((_, i) => `[a${i}]`).join("")}concat=n=${picked.length}:v=0:a=1[out]`;
  await ffmpeg(["-i", vocalsWav, "-filter_complex", `${filter};${concat}`, "-map", "[out]", "-ac", "1", "-b:a", "128k", out]);
  return total;
}

/**
 * Voice ID cloned from this speaker, creating it if needed. Returns null when
 * cloning isn't possible (too little speech, no vocals stem, API refusal), so
 * the caller can fall back to a stock voice.
 */
export async function cloneSpeaker(opts: {
  videoId: string;
  videoTitle: string;
  speaker: string;
  lines: DialogueSegment[];
  vocalsWav: string;
  workDir: string;
}): Promise<string | null> {
  const cached = await existingClone(opts.videoId, opts.speaker);
  if (cached) return cached;
  if (!existsSync(opts.vocalsWav)) return null;
  const samplePath = path.join(opts.workDir, `clone_${opts.speaker}.mp3`);
  try {
    const seconds = await buildSample(opts.vocalsWav, opts.lines, samplePath);
    if (seconds < MIN_SAMPLE_SEC) {
      logger.info("Not enough clean speech to clone; using a stock voice", { speaker: opts.speaker, seconds });
      return null;
    }
    const sample = await readFile(samplePath);
    const create = () =>
      cloneVoice({
        name: `LevelDub ${opts.videoId} ${opts.speaker}`,
        sample,
        description: `Original voice of ${opts.speaker} in "${opts.videoTitle}" (LevelDub dubbing).`,
      });
    let voiceId: string;
    try {
      voiceId = await create();
    } catch (err) {
      if (!(err instanceof VoiceLimitError) || !(await evictOne(opts.videoId))) throw err;
      voiceId = await create();
    }
    const t = now();
    getDb()
      .prepare("INSERT OR REPLACE INTO cloned_voices (video_id, speaker, voice_id, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)")
      .run(opts.videoId, opts.speaker, voiceId, t, t);
    logger.info("Cloned speaker voice", { speaker: opts.speaker, seconds: Math.round(seconds) });
    return voiceId;
  } catch (err) {
    logger.warn("Voice cloning failed; using a stock voice", { speaker: opts.speaker, error: String(err).slice(0, 300) });
    return null;
  } finally {
    await rm(samplePath, { force: true });
  }
}

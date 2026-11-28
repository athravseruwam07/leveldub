/**
 * End-to-end synchronization check for a finished track.
 *
 * Transcribes the generated dub with ElevenLabs Scribe and compares when each
 * line's Spanish speech actually starts against its original line's start on
 * the canonical timeline. Reports per-line onset error, so drift (errors
 * growing over the video) is directly visible.
 *
 *   pnpm --filter @leveldub/server verify-sync <trackId>
 */
import { initDb } from "../src/db/database.js";
import { segments } from "../src/db/segments.js";
import { tracks } from "../src/db/tracks.js";
import { videos } from "../src/db/videos.js";
import { transcribe } from "../src/ai/elevenlabs.js";
import { initStorage } from "../src/storage/paths.js";

const trackId = process.argv[2];
if (!trackId) {
  console.error("usage: verify-sync <trackId>");
  process.exit(2);
}
initStorage();
initDb();
const track = tracks.get(trackId);
if (!track?.audioPath) throw new Error(`Track ${trackId} not found or not ready`);
const video = videos.get(track.videoId)!;
const segs = segments.listForVideo(video.id);
const lines = tracks.segments(track.id);

const stt = await transcribe(track.audioPath);
const words = stt.words.filter((w) => w.type === "word" && typeof w.start === "number");
console.log(`Video "${video.title}" ${video.durationSec.toFixed(1)}s · track ${track.level} · ${lines.length} lines · dub language detected: ${stt.language_code}`);

const rows: { id: string; expected: number; actual: number | null; err: number | null }[] = [];
for (const [i, l] of lines.entries()) {
  const next = lines[i + 1];
  // First recognised word that starts inside this line's window.
  const w = words.find((x) => x.start! >= l.start - 0.4 && x.start! < (next ? next.start - 0.05 : l.end + 1));
  const actual = w ? w.start! : null;
  rows.push({ id: l.segmentId, expected: l.start, actual, err: actual === null ? null : actual - l.start });
}
const errs = rows.filter((r) => r.err !== null).map((r) => Math.abs(r.err!));
for (const r of rows)
  console.log(
    `${r.id}  expected ${r.expected.toFixed(2)}s  heard ${r.actual === null ? "  —  " : r.actual.toFixed(2) + "s"}  ${r.err === null ? "(no speech found)" : (r.err >= 0 ? "+" : "") + r.err.toFixed(2) + "s"}`,
  );
const mean = errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length);
const half = Math.floor(errs.length / 2);
const firstHalf = errs.slice(0, half);
const secondHalf = errs.slice(half);
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
console.log(
  `\nLines with detected speech: ${errs.length}/${rows.length} · mean |onset error| ${mean.toFixed(3)}s · max ${Math.max(...errs).toFixed(3)}s`,
);
console.log(`Drift check: first half mean ${avg(firstHalf).toFixed(3)}s vs second half mean ${avg(secondHalf).toFixed(3)}s`);
console.log(`Segments on canonical timeline: ${segs.length}`);
process.exit(errs.length >= rows.length * 0.9 && mean < 0.35 ? 0 : 1);

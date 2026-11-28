/** WebVTT generation. Cue identifiers are the stable segment IDs. */

export interface Cue {
  id: string;
  start: number;
  end: number;
  text: string;
}

function ts(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(r).padStart(3, "0")}`;
}

export function toVtt(cues: Cue[]): string {
  const body = cues
    .filter((c) => c.text.trim() && c.end > c.start)
    .map((c) => `${c.id}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text.replace(/\n+/g, " ").replace(/-->/g, "→")}`)
    .join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

/**
 * Display windows for dub subtitles: from the line's start until its speech
 * ends, held for at least `minSec` when there's room, never overlapping the
 * next line.
 */
export function displayWindows(
  lines: { id: string; start: number; end: number }[],
  minSec = 1.2,
): Map<string, { start: number; end: number }> {
  const out = new Map<string, { start: number; end: number }>();
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    const limit = next ? next.start - 0.02 : Infinity;
    const end = Math.min(Math.max(l.end, l.start + minSec), limit);
    out.set(l.id, { start: l.start, end: Math.max(end, l.start + 0.3) });
  });
  return out;
}

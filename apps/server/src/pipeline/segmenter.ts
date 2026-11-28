import type { DialogueSegment, Word } from "@leveldub/shared";

export interface TimedWord extends Word {
  speaker: string;
}

export interface SegmenterOptions {
  /** Silence that always ends a line. */
  maxGapSec: number;
  /** A sentence ending closes the line once it's at least this long. */
  minSentenceSec: number;
  /** Past this length, a clause boundary (comma etc.) closes the line. */
  softMaxSec: number;
  /** Lines are never longer than this. */
  hardMaxSec: number;
}

export const DEFAULT_SEGMENTER: SegmenterOptions = {
  maxGapSec: 0.65,
  minSentenceSec: 1.1,
  softMaxSec: 6.5,
  hardMaxSec: 11,
};

const SENTENCE_END = /[.!?…]["')\]]*$/;
const CLAUSE_END = /[,;:—–-]["')\]]*$/;

export function segmentId(index: number): string {
  return `seg_${String(index + 1).padStart(4, "0")}`;
}

/**
 * Group timed words into dialogue lines: one speaker per line, split on
 * pauses and sentence boundaries, with length caps so every line is a
 * readable subtitle and a speakable dub unit.
 */
export function segmentWords(
  videoId: string,
  words: TimedWord[],
  opts: SegmenterOptions = DEFAULT_SEGMENTER,
): DialogueSegment[] {
  const lines: TimedWord[][] = [];
  let cur: TimedWord[] = [];

  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const gap = w.start - prev.end;
      const dur = w.end - cur[0]!.start;
      const curDur = prev.end - cur[0]!.start;
      const split =
        w.speaker !== prev.speaker ||
        gap >= opts.maxGapSec ||
        (SENTENCE_END.test(prev.text) && curDur >= opts.minSentenceSec) ||
        (curDur >= opts.softMaxSec && CLAUSE_END.test(prev.text)) ||
        dur > opts.hardMaxSec;
      if (split) {
        lines.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) lines.push(cur);

  return mergeFragments(lines).map((ws, index) => ({
    id: segmentId(index),
    videoId,
    index,
    start: round(ws[0]!.start),
    end: round(ws[ws.length - 1]!.end),
    speaker: ws[0]!.speaker,
    text: ws.map((w) => w.text).join(" ").replace(/\s+([,.!?;:…])/g, "$1").trim(),
    words: ws.map((w) => ({ text: w.text, start: round(w.start), end: round(w.end) })),
  }));
}

/** Fold tiny one- or two-word fragments into the previous line of the same speaker. */
function mergeFragments(lines: TimedWord[][]): TimedWord[][] {
  const out: TimedWord[][] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    const dur = line[line.length - 1]!.end - line[0]!.start;
    if (
      prev &&
      line.length <= 2 &&
      dur < 0.6 &&
      prev[0]!.speaker === line[0]!.speaker &&
      line[0]!.start - prev[prev.length - 1]!.end < 0.35 &&
      line[line.length - 1]!.end - prev[0]!.start <= DEFAULT_SEGMENTER.hardMaxSec
    ) {
      prev.push(...line);
    } else out.push([...line]);
  }
  return out;
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}

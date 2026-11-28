/**
 * Time-indexed lookups over subtitle lines and dialogue segments. All
 * queries are O(log n) binary searches so they can run every frame.
 */
import type { AdaptedSegment, DialogueSegment, LanguageCode } from "@leveldub/shared";
import { buildCues } from "./subtitleCues";

export interface TimedItem {
  id: string;
  start: number;
  end: number;
}

export class TimelineIndex<T extends TimedItem> {
  readonly items: readonly T[];
  private readonly byId: Map<string, number>;

  constructor(items: readonly T[]) {
    this.items = [...items]
      .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    this.byId = new Map(this.items.map((item, i) => [item.id, i]));
  }

  get length(): number {
    return this.items.length;
  }

  indexOf(id: string): number {
    return this.byId.get(id) ?? -1;
  }

  get(id: string): T | null {
    const i = this.byId.get(id);
    return i === undefined ? null : (this.items[i] ?? null);
  }

  /** Index of the last item with start <= t, or -1. */
  lastStartedIndex(t: number): number {
    let lo = 0;
    let hi = this.items.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const item = this.items[mid];
      if (item && item.start <= t) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  /** Item active at t (start <= t < end), or null. */
  activeAt(t: number): T | null {
    const i = this.lastStartedIndex(t);
    if (i < 0) return null;
    const item = this.items[i];
    if (item && t < item.end) return item;
    // Lines can overlap slightly; a still-running previous line wins over a gap.
    const prev = this.items[i - 1];
    if (prev && t < prev.end) return prev;
    return null;
  }

  /** Index of the first item with start > t, or -1. */
  nextIndexAfter(t: number): number {
    const i = this.lastStartedIndex(t) + 1;
    return i < this.items.length ? i : -1;
  }
}

/** One line of dialogue as the player sees it: both languages, one span. */
export interface PlayerLine extends TimedItem {
  index: number;
  speaker: string;
  /** Original-language text. */
  source: string;
  /** Adapted target-language text, if this line was adapted. */
  target: string | null;
  sourceStart: number;
  sourceEnd: number;
  targetStart: number | null;
  targetEnd: number | null;
}

/**
 * Builds the timelines the player needs from a manifest:
 *  - `lines`: one entry per dialogue segment spanning both the original and
 *    the dubbed timing, used for navigation and the transcript.
 *  - `source` / `target`: subtitle cues, a film-sized piece of a line at a
 *    time, with both languages shown in the same windows (see subtitleCues).
 */
export function buildTimelines(segments: DialogueSegment[], adapted: AdaptedSegment[], language: LanguageCode) {
  const adaptedById = new Map(adapted.map((a) => [a.segmentId, a]));
  const lines: PlayerLine[] = segments.map((seg) => {
    const a = adaptedById.get(seg.id);
    const hasTarget = a !== undefined && Number.isFinite(a.start) && Number.isFinite(a.end) && a.end > a.start;
    return {
      id: seg.id,
      index: seg.index,
      speaker: seg.speaker,
      source: seg.text,
      target: a?.text ?? null,
      sourceStart: seg.start,
      sourceEnd: seg.end,
      targetStart: hasTarget ? a.start : null,
      targetEnd: hasTarget ? a.end : null,
      start: hasTarget ? Math.min(seg.start, a.start) : seg.start,
      end: hasTarget ? Math.max(seg.end, a.end) : seg.end,
    };
  });

  const cues = buildCues(lines, language);
  return { lines: new TimelineIndex(lines), source: new TimelineIndex(cues.source), target: new TimelineIndex(cues.target) };
}

export type Timelines = ReturnType<typeof buildTimelines>;

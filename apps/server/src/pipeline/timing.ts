/**
 * Timeline planning. Every dub line is anchored to its original line's
 * start time on the canonical timeline, never to the end of the previous
 * clip, so timing errors can't accumulate into drift.
 */
import { CEFR, LANGUAGES, type CefrLevel, type DialogueSegment, type LanguageCode } from "@leveldub/shared";

/** How far a dub line may run past its original line into following silence. */
export const MAX_SPILL_SEC = 1.2;
/** Gap kept before the next line starts. */
export const LINE_GUARD_SEC = 0.06;
/** Speed-ups at or below this are applied without rewriting the line. */
export const MAX_FREE_TEMPO = 1.15;
/** Never speed speech up beyond this; past it, the clip is trimmed. */
export const MAX_TEMPO = 1.5;

export interface Slot {
  segmentId: string;
  start: number;
  /** Latest time this line's dub may end. */
  end: number;
  duration: number;
}

export function planSlots(segments: DialogueSegment[], videoDurationSec: number): Slot[] {
  return segments.map((seg, i) => {
    const next = segments[i + 1];
    const hardEnd = next ? next.start - LINE_GUARD_SEC : videoDurationSec;
    let end = Math.min(seg.end + MAX_SPILL_SEC, hardEnd);
    // Overlapping speakers in the original: allow the overlap rather than squeeze.
    if (end < seg.end) end = seg.end;
    end = Math.min(end, Math.max(videoDurationSec, seg.end));
    return { segmentId: seg.id, start: seg.start, end, duration: Math.max(0.25, end - seg.start) };
  });
}

/** Syllable budget for a line so its dub fits the slot at the level's pace. */
export function syllableBudget(slot: Slot, language: LanguageCode, level: CefrLevel): number {
  const rate = LANGUAGES[language].syllablesPerSecond * CEFR[level].speechRate;
  return Math.max(2, Math.floor(slot.duration * rate * 0.92));
}

export interface FitDecision {
  /** Playback-speed factor applied to the clip (1 = unchanged). */
  tempo: number;
  /** Line is too long even for a free speed-up and should be rewritten. */
  needsRewrite: boolean;
  /** Clip must be cut at the slot end after the maximum speed-up. */
  truncate: boolean;
}

export function decideFit(clipSec: number, slot: Slot, allowRewrite: boolean): FitDecision {
  const need = clipSec / slot.duration;
  if (need <= 1) return { tempo: 1, needsRewrite: false, truncate: false };
  if (need <= MAX_FREE_TEMPO) return { tempo: need, needsRewrite: false, truncate: false };
  if (allowRewrite) return { tempo: need, needsRewrite: true, truncate: false };
  if (need <= MAX_TEMPO) return { tempo: need, needsRewrite: false, truncate: false };
  return { tempo: MAX_TEMPO, needsRewrite: false, truncate: true };
}

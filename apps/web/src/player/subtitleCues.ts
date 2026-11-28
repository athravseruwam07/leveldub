/**
 * Film-style subtitle cues. A dialogue segment can run for ten seconds or
 * more (it's the unit the dub is built from), which is far too much text to
 * show at once. Each segment is split into cues of at most two short lines,
 * timed within the dubbed audio. The English shares the segment's window:
 * cue for cue when it fits, otherwise in a few more pieces across the same
 * span, so the two languages always appear and disappear together.
 */
import type { LanguageCode } from "@leveldub/shared";
import type { TimedItem } from "./timeline";

export interface SubtitleCue extends TimedItem {
  text: string;
}

/** About two lines of ~42 characters, the usual limit for film subtitles. */
const MAX_TARGET_CHARS = 84;
/** The English line is smaller, so it can hold a little more. */
const MAX_SOURCE_CHARS = 100;
/** Every cue gets at least this much of the window, however short its text. */
const CUE_BASE_WEIGHT = 8;

const PHRASE_END = /[.!?…;:,—–]["')\]»]*$/;
const SENTENCE_END = /[.!?…]["')\]»]*$/;
/**
 * Words a subtitle line shouldn't end on (it reads as cut mid-phrase). The
 * first list covers Spanish and English; other languages add their own.
 */
const DANGLING_BASE = "a al and as at but by de del el en for from in la las lo los of on or para pero por que the to un una unos unas y o with your tu su mi my";
const DANGLING_EXTRA: Partial<Record<LanguageCode, string>> = {
  fr: "à au aux ce ces dans des du et le les leur ma mais mes mon ne ou par pour qui sa ses son sur ta tes ton une vos votre",
  de: "am an auf aus bei das dem den der des die ein eine einem einen einer im in mit nach oder sein seine über um und unter vom von vor zu zum zur",
  pt: "à ao aos as às com da das do dos e em mas na nas no nos num numa os ou pela pelo seu sua um uma",
};
const danglingCache = new Map<LanguageCode, Set<string>>();
function danglingWords(language: LanguageCode): Set<string> {
  let set = danglingCache.get(language);
  if (!set) {
    set = new Set(`${DANGLING_BASE} ${DANGLING_EXTRA[language] ?? ""}`.trim().split(/\s+/));
    danglingCache.set(language, set);
  }
  return set;
}

/** How many pieces keep `text` within `maxChars` each. */
export function pieceCount(text: string, maxChars: number): number {
  return Math.max(1, Math.min(Math.ceil(text.length / maxChars), words(text).length));
}

function words(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

/**
 * Splits text into `n` pieces of similar length, breaking at word
 * boundaries and preferring the end of a sentence or clause near each ideal
 * cut point.
 */
export function splitText(text: string, n: number, language: LanguageCode = "es"): string[] {
  const dangling = danglingWords(language);
  const w = words(text);
  if (n <= 1 || w.length <= 1) return [w.join(" ")];
  n = Math.min(n, w.length);

  // Character offset after each word (cut after word i).
  const ends: number[] = [];
  let pos = 0;
  for (const word of w) {
    pos += (pos ? 1 : 0) + word.length;
    ends.push(pos);
  }
  const total = pos;

  const cuts: number[] = [];
  let from = 0;
  for (let j = 1; j < n; j++) {
    const ideal = (total * j) / n;
    // Leave at least one word for each remaining piece.
    const last = w.length - (n - j) - 1;
    let best = from;
    let bestScore = Infinity;
    const avg = total / n;
    for (let i = from; i <= last; i++) {
      const word = w[i]!;
      const bare = word.toLowerCase().replace(/[^\p{L}]/gu, "");
      const bonus = SENTENCE_END.test(word) ? 0.6 * avg : PHRASE_END.test(word) ? 0.4 * avg : 0;
      const penalty = dangling.has(bare) ? 0.4 * avg : 0;
      const score = Math.abs(ends[i]! - ideal) - bonus + penalty;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    cuts.push(best);
    from = best + 1;
  }

  const pieces: string[] = [];
  let start = 0;
  for (const cut of [...cuts, w.length - 1]) {
    pieces.push(w.slice(start, cut + 1).join(" "));
    start = cut + 1;
  }
  return pieces;
}

/** Splits [start, end] among pieces in proportion to their length. */
export function windowsFor(pieces: string[], start: number, end: number): { start: number; end: number }[] {
  const weights = pieces.map((p) => p.length + CUE_BASE_WEIGHT);
  const sum = weights.reduce((a, b) => a + b, 0);
  const span = end - start;
  const out: { start: number; end: number }[] = [];
  let t = start;
  weights.forEach((wgt, i) => {
    const next = i === weights.length - 1 ? end : t + (span * wgt) / sum;
    out.push({ start: t, end: next });
    t = next;
  });
  return out;
}

interface CueSegment {
  id: string;
  source: string;
  sourceStart: number;
  sourceEnd: number;
  target: string | null;
  targetStart: number | null;
  targetEnd: number | null;
}

/**
 * Cues for both languages. With a dub, both follow the dubbed audio's timing
 * (that's what the viewer hears); a line that wasn't dubbed keeps its
 * original timing and shows only the English.
 */
export function buildCues(segments: CueSegment[], targetLanguage: LanguageCode = "es"): { target: SubtitleCue[]; source: SubtitleCue[] } {
  const target: SubtitleCue[] = [];
  const source: SubtitleCue[] = [];
  for (const seg of segments) {
    const dubbed = seg.target !== null && seg.targetStart !== null && seg.targetEnd !== null;
    const start = dubbed ? seg.targetStart! : seg.sourceStart;
    const end = dubbed ? seg.targetEnd! : seg.sourceEnd;

    if (!dubbed) {
      const pieces = splitText(seg.source, pieceCount(seg.source, MAX_SOURCE_CHARS));
      const windows = windowsFor(pieces, start, end);
      pieces.forEach((text, i) => source.push({ id: `${seg.id}#${i}`, ...windows[i]!, text }));
      continue;
    }

    // The dubbed language sets the cues; it's what the viewer is reading along to.
    const targetPieces = splitText(seg.target!, pieceCount(seg.target!, MAX_TARGET_CHARS), targetLanguage);
    const targetWindows = windowsFor(targetPieces, start, end);
    targetPieces.forEach((text, i) => target.push({ id: `${seg.id}#${i}`, ...targetWindows[i]!, text }));

    // English: cue for cue when it fits in as many pieces, otherwise more
    // pieces spread over the same span.
    const n = Math.max(targetPieces.length, pieceCount(seg.source, MAX_SOURCE_CHARS));
    const sourcePieces = splitText(seg.source, n);
    const sourceWindows = sourcePieces.length === targetPieces.length ? targetWindows : windowsFor(sourcePieces, start, end);
    sourcePieces.forEach((text, i) => source.push({ id: `${seg.id}#${i}`, ...sourceWindows[i]!, text }));
  }
  return { target, source };
}

/**
 * Approximate spoken-syllable counts, used to budget dub lines before any
 * speech is generated. Accuracy of ±10% is plenty: real clip durations are
 * measured afterwards and corrected.
 */
import type { LanguageCode } from "@leveldub/shared";

const STRONG = new Set("aeoáéóíú");
const VOWELS = new Set("aeiouáéíóúü");

function spanishWordSyllables(word: string): number {
  let count = 0;
  let prevVowel: string | null = null;
  for (const ch of word) {
    if (!VOWELS.has(ch)) {
      prevVowel = null;
      continue;
    }
    if (prevVowel === null) count++;
    // Two strong vowels (or an accented i/u) form a hiatus: a new syllable.
    else if (STRONG.has(ch) && STRONG.has(prevVowel)) count++;
    prevVowel = ch;
  }
  return Math.max(count, word.length ? 1 : 0);
}

function englishWordSyllables(word: string): number {
  const w = word.replace(/e$/, "");
  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups?.length ?? 1);
}

/** Digits are spoken as words; estimate ~2 syllables per digit. */
function digitSyllables(token: string): number {
  const digits = token.replace(/\D/g, "").length;
  return digits * 2;
}

export function countSyllables(text: string, language: LanguageCode): number {
  const tokens = text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let total = 0;
  for (const t of tokens) {
    if (/\d/.test(t)) total += digitSyllables(t);
    else total += language === "es" ? spanishWordSyllables(t) : englishWordSyllables(t);
  }
  return total;
}

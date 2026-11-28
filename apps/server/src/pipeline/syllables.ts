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

const FRENCH_VOWELS = /[aeiouyàâæéèêëîïôœùûü]+/g;
const GERMAN_VOWELS = /[aeiouyäöü]+/g;
const PORTUGUESE_VOWELS = /[aeiouáàâãéêíóôõúü]+/g;

/** French: vowel groups, less the final mute e ("parle", "parlent", "belles"). */
function frenchWordSyllables(word: string): number {
  const groups = word.match(FRENCH_VOWELS)?.length ?? 0;
  const muteEnding = groups > 1 && /[^aeiouyàâæéèêëîïôœùûü](e|es|ent)$/.test(word) && !/[^aeiou]ient$/.test(word);
  return Math.max(1, groups - (muteEnding ? 1 : 0));
}

/** German: vowel groups (ei, au, eu, ie and doubled vowels are one syllable). */
function germanWordSyllables(word: string): number {
  return Math.max(1, word.match(GERMAN_VOWELS)?.length ?? 1);
}

/** Portuguese: vowel groups, splitting a hiatus of two full vowels ("dia", "poeta"). */
function portugueseWordSyllables(word: string): number {
  let count = 0;
  for (const group of word.match(PORTUGUESE_VOWELS) ?? []) {
    count += 1;
    // Nasal diphthongs (ão, õe, ãe) and falling diphthongs (ai, ei, ou…) stay one syllable.
    if (/[ãõ]/.test(group)) continue;
    for (let i = 1; i < group.length; i++) {
      const a = group[i - 1]!;
      const b = group[i]!;
      const hiatus = ("aeoáéóâêô".includes(a) && "aeoáéóâêô".includes(b)) || "íú".includes(b) || ("iu".includes(a) && "aeoáéóâêô".includes(b));
      if (hiatus) count += 1;
    }
  }
  return Math.max(1, count);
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

function wordSyllables(word: string, language: LanguageCode): number {
  switch (language) {
    case "es":
      return spanishWordSyllables(word);
    case "fr":
      return frenchWordSyllables(word);
    case "de":
      return germanWordSyllables(word);
    case "pt":
      return portugueseWordSyllables(word);
    default:
      return englishWordSyllables(word);
  }
}

export function countSyllables(text: string, language: LanguageCode): number {
  const tokens = text.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let total = 0;
  for (const t of tokens) {
    if (/\d/.test(t)) total += digitSyllables(t);
    else total += wordSyllables(t, language);
  }
  return total;
}

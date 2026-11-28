import { CEFR, LANGUAGES, type CefrLevel, type LanguageCode } from "@leveldub/shared";

/** Native name of a language ("Español"), falling back to its code. */
export function nativeName(code: LanguageCode): string {
  return LANGUAGES[code]?.nativeName ?? code.toUpperCase();
}

/** English name of a language ("Spanish"). */
export function englishName(code: LanguageCode): string {
  return LANGUAGES[code]?.name ?? code.toUpperCase();
}

/** "Español · B1 Intermediate" */
export function trackLabel(code: LanguageCode, level: CefrLevel): string {
  return `${nativeName(code)} · ${level} ${CEFR[level].label}`;
}

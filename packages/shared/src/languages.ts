/**
 * Language registry. Every language-specific behaviour (names, TTS codes,
 * prompt wording, speaking rates) is looked up here, so adding a language is
 * a config change rather than a hunt through the codebase.
 */

export type LanguageCode = "en" | "es" | "fr" | "de" | "pt";

export interface LanguageInfo {
  code: LanguageCode;
  /** English name, used in prompts and UI. */
  name: string;
  /** Name in the language itself. */
  nativeName: string;
  /** ISO 639-3 code (ElevenLabs Scribe uses these for transcription). */
  iso6393: string;
  /** Can learners pick this as the language to learn? */
  availableAsTarget: boolean;
  /** Can videos be in this language? */
  availableAsSource: boolean;
  /** Typical natural speaking rate, syllables per second, for timing budgets. */
  syllablesPerSecond: number;
  /** Optional regional variety used when adapting dialogue. */
  variety?: string;
}

export const LANGUAGES: Record<LanguageCode, LanguageInfo> = {
  en: {
    code: "en",
    name: "English",
    nativeName: "English",
    iso6393: "eng",
    availableAsTarget: false,
    availableAsSource: true,
    syllablesPerSecond: 5.2,
  },
  es: {
    code: "es",
    name: "Spanish",
    nativeName: "Español",
    iso6393: "spa",
    availableAsTarget: true,
    availableAsSource: false,
    syllablesPerSecond: 6.6,
    variety: "neutral Latin American Spanish",
  },
  // Speaking rates are scaled from measured rates relative to Spanish
  // (French a little slower in syllables per second, German noticeably slower).
  fr: {
    code: "fr",
    name: "French",
    nativeName: "Français",
    iso6393: "fra",
    availableAsTarget: true,
    availableAsSource: false,
    syllablesPerSecond: 6.1,
    variety: "standard European French",
  },
  de: {
    code: "de",
    name: "German",
    nativeName: "Deutsch",
    iso6393: "deu",
    availableAsTarget: true,
    availableAsSource: false,
    syllablesPerSecond: 5.1,
    variety: "standard German (Hochdeutsch)",
  },
  pt: {
    code: "pt",
    name: "Portuguese",
    nativeName: "Português",
    iso6393: "por",
    availableAsTarget: true,
    availableAsSource: false,
    syllablesPerSecond: 6.2,
    variety: "Brazilian Portuguese",
  },
};

export const SOURCE_LANGUAGE: LanguageCode = "en";

export const TARGET_LANGUAGES = Object.values(LANGUAGES).filter((l) => l.availableAsTarget);

export function isTargetLanguage(code: string): code is LanguageCode {
  return code in LANGUAGES && LANGUAGES[code as LanguageCode].availableAsTarget;
}

export function getLanguage(code: LanguageCode): LanguageInfo {
  return LANGUAGES[code];
}

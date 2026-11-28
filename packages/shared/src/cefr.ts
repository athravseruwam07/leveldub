/**
 * CEFR proficiency levels: learner-facing descriptions plus the adaptation
 * and speech parameters the pipeline uses for each level.
 */

export const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type CefrLevel = (typeof CEFR_LEVELS)[number];

export interface CefrLevelInfo {
  level: CefrLevel;
  /** Short label, e.g. "Absolute beginner". */
  label: string;
  /** One plain-language sentence for learners who don't know CEFR. */
  description: string;
  /** Guidance given to the language model when adapting dialogue. */
  adaptationGuide: string;
  /**
   * Speech-rate factor relative to the language's natural rate. Lower levels
   * get slower, clearer speech and therefore shorter lines.
   */
  speechRate: number;
  /** ElevenLabs voice speed setting (0.7–1.2). */
  ttsSpeed: number;
}

export const CEFR: Record<CefrLevel, CefrLevelInfo> = {
  A1: {
    level: "A1",
    label: "Absolute beginner",
    description: "You know a few words and simple phrases. Dialogue uses short, everyday sentences.",
    adaptationGuide:
      "Use only very high-frequency vocabulary (top ~500 words) and the present tense. Very short, simple sentences (subject-verb-object), one idea per sentence. No idioms, no subordinate clauses. Replace specific or rare words with simple general ones. Keep proper names.",
    speechRate: 0.78,
    ttsSpeed: 0.88,
  },
  A2: {
    level: "A2",
    label: "Elementary",
    description: "You can handle simple, routine conversations about familiar topics.",
    adaptationGuide:
      "Use common everyday vocabulary (top ~1,500 words). Present, simple past (pretérito) and 'ir a' future. Short sentences joined with y, pero, porque. No idioms; explain them plainly. Avoid the subjunctive.",
    speechRate: 0.85,
    ttsSpeed: 0.93,
  },
  B1: {
    level: "B1",
    label: "Intermediate",
    description: "You can follow the main points of clear speech on familiar subjects.",
    adaptationGuide:
      "Use broad everyday vocabulary. Past tenses (pretérito and imperfecto), future, conditional, and the most common present subjunctive uses. Some compound sentences. Replace rare idioms with common ones or plain wording.",
    speechRate: 0.88,
    ttsSpeed: 0.97,
  },
  B2: {
    level: "B2",
    label: "Upper intermediate",
    description: "You can understand most natural conversation and the gist of complex topics.",
    adaptationGuide:
      "Natural, fluent Spanish with varied vocabulary and the full range of tenses including the subjunctive. Common idioms are fine. Simplify only highly technical or obscure wording.",
    speechRate: 0.95,
    ttsSpeed: 1.0,
  },
  C1: {
    level: "C1",
    label: "Advanced",
    description: "You understand demanding, fast speech and implicit meaning.",
    adaptationGuide:
      "Rich, idiomatic, natural Spanish as a native speaker would say it, including colloquial expressions, nuanced connectors and complex structures.",
    speechRate: 1.0,
    ttsSpeed: 1.02,
  },
  C2: {
    level: "C2",
    label: "Proficient",
    description: "You understand virtually everything, including subtle humour and slang.",
    adaptationGuide:
      "Fully native, idiomatic Spanish with no simplification: colloquialisms, wordplay equivalents, register shifts and cultural adaptation of references where it reads more naturally.",
    speechRate: 1.03,
    ttsSpeed: 1.04,
  },
};

export function isCefrLevel(value: string): value is CefrLevel {
  return (CEFR_LEVELS as readonly string[]).includes(value);
}

/** Neighbouring level, for future "make it easier/harder". */
export function shiftLevel(level: CefrLevel, delta: -1 | 1): CefrLevel | null {
  const next = CEFR_LEVELS[CEFR_LEVELS.indexOf(level) + delta];
  return next ?? null;
}

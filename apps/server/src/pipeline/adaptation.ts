/**
 * Language adaptation: rewrite each English line in the target language at the learner's
 * CEFR level, sized to fit its timing slot. The model only ever sees line
 * IDs and text; timing stays in code.
 */
import { CEFR, LANGUAGES, adaptationGuide, type CefrLevel, type DialogueSegment, type LanguageCode } from "@leveldub/shared";
import { cachedJson, hashKey } from "../ai/cache.js";
import { generateJson, geminiModel, text } from "../ai/gemini.js";
import { AppError } from "../errors.js";
import { createLogger } from "../logger.js";
import { countSyllables } from "./syllables.js";
import { syllableBudget, type Slot } from "./timing.js";

const logger = createLogger("adaptation");
const PROMPT_VERSION = "adapt-v4";
const CHUNK_SIZE = 70;
const CONTEXT_LINES = 4;

export interface AdaptedLine {
  id: string;
  text: string;
}

const LINES_SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          text: { type: "string", description: "The adapted line, exactly as it should be spoken." },
        },
        required: ["id", "text"],
      },
    },
  },
  required: ["lines"],
};

/**
 * Language-specific examples in the prompt. Spanish keeps the exact wording
 * it was tuned with.
 */
const PROMPT_EXAMPLES: Record<Exclude<LanguageCode, "en">, { keyFacts: string; address: string }> = {
  es: { keyFacts: "Gira a la derecha en Main Street. Luego, a la izquierda.", address: "tú or usted" },
  fr: { keyFacts: "Tourne à droite dans Main Street. Puis à gauche.", address: "tu or vous" },
  de: { keyFacts: "Bieg rechts in die Main Street ab. Dann links.", address: "du or Sie" },
  pt: { keyFacts: "Vire à direita na Main Street. Depois, à esquerda.", address: "você or o senhor / a senhora" },
};

function systemPrompt(language: LanguageCode, level: CefrLevel): string {
  const examples = PROMPT_EXAMPLES[language as Exclude<LanguageCode, "en">] ?? PROMPT_EXAMPLES.es;
  const lang = LANGUAGES[language];
  const cefr = CEFR[level];
  return [
    `You are an expert dubbing adapter and ${lang.name} teacher. You turn English video dialogue into ${lang.name} dub lines for a learner at CEFR level ${level} (${cefr.label}). The learner hears your lines spoken over the original video, so they must be comprehensible at ${level} and must fit the original timing.`,
    "",
    `Level ${level} rules: ${adaptationGuide(level, language)}`,
    "",
    "Always:",
    "- Preserve the meaning, narrative and every important fact: names, numbers, places, directions, cause and effect. Never invent information.",
    `- Key facts beat full sentences: at lower levels, split ideas into short simple sentences but keep the facts (e.g. "${examples.keyFacts}" rather than dropping the street). Cut only flourish, repetition and side remarks.`,
    `- Keep the form of address (${examples.address}) consistent for each pair of speakers across the whole video.`,
    "- Adapt, don't translate word for word: choose vocabulary, grammar and idioms appropriate to the level. Make it sound like natural speech, not a textbook.",
    "- Stay within each line's max_syllables (spoken syllables). This is a hard timing limit: the line is spoken in the original line's time slot. Be concise: drop fillers (um, like, you know), repetitions and false starts; condense secondary detail before core meaning.",
    "- Return exactly one line per input id, with the same ids. Never merge, split, reorder or skip lines, and keep each line's content in that line.",
    "- Use punctuation that reads naturally aloud. Write numbers, dates, units and symbols as they are spoken, in words.",
    `- Use ${lang.variety ?? `standard ${lang.name}`}.`,
    "- If a line is only a sound or interjection (\"Hmm\", \"Wow\"), give the natural equivalent; never return an empty line.",
    "- Lines marked context_only are for understanding only; do not return them.",
  ].join("\n");
}

interface PromptLine {
  id: string;
  speaker: string;
  english: string;
  seconds: number;
  max_syllables: number;
  context_only?: boolean;
}

function buildLines(segments: DialogueSegment[], slots: Map<string, Slot>, language: LanguageCode, level: CefrLevel) {
  return segments.map<PromptLine>((s) => {
    const slot = slots.get(s.id)!;
    return {
      id: s.id,
      speaker: s.speaker,
      english: s.text,
      seconds: Math.round(slot.duration * 10) / 10,
      max_syllables: syllableBudget(slot, language, level),
    };
  });
}

async function callAdapt(
  system: string,
  payload: Record<string, unknown>,
  expectIds: string[],
  label: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let missing = expectIds;
  for (let round = 0; round < 2 && missing.length; round++) {
    const res = await generateJson<{ lines: AdaptedLine[] }>({
      label,
      system,
      parts: [text(JSON.stringify(round === 0 ? payload : { ...payload, only_return_ids: missing }))],
      schema: LINES_SCHEMA,
      temperature: 0.5,
    });
    for (const l of res.lines ?? []) {
      const t = l.text?.trim();
      if (t && expectIds.includes(l.id) && !out.has(l.id)) out.set(l.id, t);
    }
    missing = expectIds.filter((id) => !out.has(id));
    if (missing.length) logger.warn(`${label}: model skipped lines`, { missing: missing.length });
  }
  if (missing.length)
    throw new AppError("ADAPTATION_INCOMPLETE", "The language model didn't adapt every line. Retrying usually helps.", {
      retryable: true,
    });
  return out;
}

/**
 * Adapt all lines, in parallel chunks with surrounding context. Cached by
 * transcript, level, model and prompt version.
 */
export async function adaptDialogue(opts: {
  videoTitle: string;
  segments: DialogueSegment[];
  slots: Slot[];
  language: LanguageCode;
  level: CefrLevel;
  onProgress?: (done: number, total: number) => void;
}): Promise<Map<string, string>> {
  const { segments, language, level } = opts;
  const slotMap = new Map(opts.slots.map((s) => [s.segmentId, s]));
  const all = buildLines(segments, slotMap, language, level);
  const key = hashKey(PROMPT_VERSION, geminiModel(), language, level, opts.videoTitle, all);

  const result = await cachedJson<Record<string, string>>("adapt", key, async () => {
    const system = systemPrompt(language, level);
    const chunks: { lines: PromptLine[]; ids: string[] }[] = [];
    for (let i = 0; i < all.length; i += CHUNK_SIZE) {
      const body = all.slice(i, i + CHUNK_SIZE);
      const before = all.slice(Math.max(0, i - CONTEXT_LINES), i).map((l) => ({ ...l, context_only: true }));
      const after = all.slice(i + CHUNK_SIZE, i + CHUNK_SIZE + CONTEXT_LINES).map((l) => ({ ...l, context_only: true }));
      chunks.push({ lines: [...before, ...body, ...after], ids: body.map((l) => l.id) });
    }
    let done = 0;
    const maps = await Promise.all(
      chunks.map(async (c, i) => {
        const m = await callAdapt(
          system,
          { video_title: opts.videoTitle, target_level: level, lines: c.lines },
          c.ids,
          `adapt ${level} chunk ${i + 1}/${chunks.length}`,
        );
        done += c.ids.length;
        opts.onProgress?.(done, all.length);
        return m;
      }),
    );
    return Object.fromEntries(maps.flatMap((m) => [...m.entries()]));
  });

  const lines = new Map(Object.entries(result));
  // Pre-flight timing check: rewrite clearly-too-long lines before paying for speech.
  const tooLong = all.filter((l) => countSyllables(lines.get(l.id) ?? "", language) > l.max_syllables * 1.25);
  if (tooLong.length) {
    logger.info("Lines over syllable budget before speech; shortening", { count: tooLong.length });
    const shortened = await shortenLines({
      language,
      level,
      lines: tooLong.map((l) => ({
        id: l.id,
        english: l.english,
        current: lines.get(l.id)!,
        targetSeconds: l.seconds,
        maxSyllables: l.max_syllables,
      })),
    });
    for (const [id, t] of shortened) lines.set(id, t);
  }
  return lines;
}

const SHORTEN_SCHEMA = LINES_SCHEMA;

/** Rewrite specific lines shorter so their speech fits the target duration. */
export async function shortenLines(opts: {
  language: LanguageCode;
  level: CefrLevel;
  lines: { id: string; english: string; current: string; targetSeconds: number; maxSyllables: number; currentSeconds?: number }[];
}): Promise<Map<string, string>> {
  if (!opts.lines.length) return new Map();
  const { language, level } = opts;
  const key = hashKey("shorten-v2", geminiModel(), language, level, opts.lines);
  const result = await cachedJson<Record<string, string>>("shorten", key, async () => {
    const system = [
      systemPrompt(language, level),
      "",
      "TASK NOW: each line below is too long for its time slot when spoken. Rewrite it shorter so it fits max_syllables (and target_seconds), keeping the essential meaning and staying at the same CEFR level. Cut fillers and secondary detail first; prefer shorter synonyms and simpler constructions.",
    ].join("\n");
    const m = await callAdapt(
      system,
      {
        lines: opts.lines.map((l) => ({
          id: l.id,
          english: l.english,
          current_text: l.current,
          current_seconds: l.currentSeconds,
          target_seconds: Math.round(l.targetSeconds * 10) / 10,
          max_syllables: l.maxSyllables,
        })),
      },
      opts.lines.map((l) => l.id),
      `shorten ${opts.lines.length} lines`,
    );
    return Object.fromEntries(m);
  });
  return new Map(Object.entries(result));
}

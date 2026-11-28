/**
 * Contextual tutor: answers a learner's question about the moment they are
 * watching ("what did he just say?", "what does that word mean?", "how do I
 * pronounce that?"). Pauses the player, shows an answer card, and returns a
 * short spoken answer for VoiceOS (or a generated voice for in-app questions).
 */
import { readFile } from "node:fs/promises";
import { CEFR, LANGUAGES, type AskTutorRequest, type CommandSource, type LanguageCode, type TutorAnswer, type TutorIntent } from "@leveldub/shared";
import { nanoid } from "nanoid";
import { synthesize } from "../ai/elevenlabs.js";
import { generateJson, text } from "../ai/gemini.js";
import { getDb, now } from "../db/database.js";
import { learning } from "../db/learning.js";
import { tracks } from "../db/tracks.js";
import { videos } from "../db/videos.js";
import { AppError } from "../errors.js";
import { createLogger } from "../logger.js";
import { liveHub } from "./liveHub.js";
import { tutorContext } from "./tutorContext.js";

const logger = createLogger("tutor");

/** Clear, neutral voice for the tutor (handles mixed English/Spanish). */
const TUTOR_VOICE = "EXAVITQu4vr4xnSDxMaL";

/** Examples quoted in the prompt, in the language being learned. Spanish keeps its tuned wording. */
const EXAMPLES: Record<Exclude<LanguageCode, "en">, { word: string; base: string; speak: string }> = {
  es: {
    word: "'valioso' (valuable)",
    base: "'from decir'",
    speak: "It means you're really good, as advertised. Tal como dicen is a handy way to say just like they say.",
  },
  fr: {
    word: "'précieux' (valuable)",
    base: "'from dire'",
    speak: "It means you're really good, just as they say. Comme on dit is a handy way to say as people say.",
  },
  de: {
    word: "'wertvoll' (valuable)",
    base: "'from sagen'",
    speak: "It means you're really good, just like they say. Wie man sagt is a handy way to say as people say.",
  },
  pt: {
    word: "'valioso' (valuable)",
    base: "'from dizer'",
    speak: "It means you're really good, just like they say. Como dizem is a handy way to say as people say.",
  },
};

const INTENTS: TutorIntent[] = ["repeat_line", "meaning", "grammar", "translate", "pronunciation", "other"];

const SCHEMA = {
  type: "object",
  properties: {
    intent: { type: "string", enum: INTENTS },
    segment_id: { type: "string", description: "id of the line the question is about, or empty string" },
    title: { type: "string", description: "Card heading: the target-language word, phrase or line being explained (max ~8 words)" },
    body: { type: "string", description: "Explanation for the card, max ~80 words, plain text" },
    speak: { type: "string", description: "1–2 short sentences to say aloud, max ~35 words" },
    translation: { type: "string", description: "Natural English translation of the chosen target-language line, or empty string" },
    terms: {
      type: "array",
      items: {
        type: "object",
        properties: { term: { type: "string" }, meaning: { type: "string" }, note: { type: "string" } },
        required: ["term", "meaning", "note"],
      },
    },
    pronunciation_text: { type: "string", description: "Target-language word/phrase to pronounce slowly, or empty string" },
  },
  required: ["intent", "segment_id", "title", "body", "speak", "translation", "terms", "pronunciation_text"],
};

interface ModelAnswer {
  intent: TutorIntent;
  segment_id: string;
  title: string;
  body: string;
  speak: string;
  translation: string;
  terms: { term: string; meaning: string; note: string }[];
  pronunciation_text: string;
}

function resolveSession(req: AskTutorRequest) {
  const player = req.sessionId ? liveHub.get(req.sessionId) : liveHub.current();
  const sessionId = req.sessionId ?? player?.sessionId;
  if (!sessionId) throw new AppError("NO_ACTIVE_PLAYER", "Open a video in LevelDub first, then ask again.", { status: 409 });
  const session = learning.getSession(sessionId);
  if (!session?.trackId) throw new AppError("NOT_FOUND", "That learning session doesn't exist.", { status: 404 });
  const trackId = player?.trackId ?? session.trackId;
  const track = tracks.get(trackId);
  if (!track) throw new AppError("NOT_FOUND", "That video track doesn't exist.", { status: 404 });
  const time = req.timeSec ?? player?.snapshot?.currentTime ?? session.lastPositionSec;
  return { session, track, time };
}

export async function askTutor(req: AskTutorRequest): Promise<{ answer: TutorAnswer; sessionId: string }> {
  const question = req.question.trim();
  if (!question) throw new AppError("INVALID_REQUEST", "Ask a question about the video.");
  const source: CommandSource = req.source ?? "app";
  const { session, track, time } = resolveSession(req);
  const commandId = liveHub.newId();

  // Pause immediately and show the card while the answer is prepared.
  liveHub.send(session.id, { type: "action", id: liveHub.newId(), action: { type: "pause" }, source, label: null });
  liveHub.send(session.id, { type: "tutor_thinking", id: commandId, question, source });

  try {
    const answer = await buildAnswer({ question, source, sessionId: session.id, trackId: track.id, time });
    liveHub.send(session.id, { type: "tutor_answer", id: commandId, answer });
    learning.recordEvents(session.id, [
      {
        type: "tutor_question",
        videoTimeSec: time,
        segmentId: answer.segmentId,
        payload: { question, intent: answer.intent, answerId: answer.id, source },
        clientAt: null,
      },
    ]);
    return { answer, sessionId: session.id };
  } catch (err) {
    const message = err instanceof AppError ? err.message : "The tutor couldn't answer right now. Try again in a moment.";
    liveHub.send(session.id, { type: "tutor_failed", id: commandId, question, message });
    throw err;
  }
}

async function buildAnswer(opts: {
  question: string;
  source: CommandSource;
  sessionId: string;
  trackId: string;
  time: number;
}): Promise<TutorAnswer> {
  const track = tracks.get(opts.trackId)!;
  const video = videos.get(track.videoId)!;
  const ctx = tutorContext(track, opts.time, { recent: 5 });
  const lang = LANGUAGES[track.language];
  const cefr = CEFR[track.level];
  const lines = [...ctx.recent, ...(ctx.current ? [ctx.current] : [])].map((l) => ({
    id: l.segmentId,
    speaker: l.speaker,
    start_sec: Math.round(l.start * 10) / 10,
    [lang.name.toLowerCase()]: l.adapted,
    english_original: l.original,
    is_current: l.segmentId === ctx.current?.segmentId,
  }));

  const ex = EXAMPLES[track.language as Exclude<LanguageCode, "en">] ?? EXAMPLES.es;
  const system = [
    `You are a warm, concise ${lang.name} tutor inside a video player. The learner is an English speaker learning ${lang.name} at CEFR ${track.level} (${cefr.label}). They are watching "${video.title}" dubbed into ${lang.name} at their level.`,
    `They paused to ask about what they just heard. The lines below are the most recent dialogue (the one marked is_current, or else the last one, is on screen now). The ${lang.name.toLowerCase()} field is what they HEARD and read in the subtitles; english_original is the source video's dialogue, given only so you know what the speaker meant.`,
    "Your job is to teach the " + lang.name + ". Every answer is about the " + lang.name + " words they heard: what they mean and how they work. Never summarize, explain or comment on the video's topic, and never quote english_original.",
    "Rules:",
    "- Questions like \"what does this mean?\", \"explain this sentence\", \"what did he say?\" are about the current " + lang.name + " line: give its natural English meaning, then point out the 1–2 " + lang.name + " words or structures that carry that meaning.",
    "- Decide what they mean by \"that\", \"this\", \"he\", \"this word\": usually the current or most recent line, or its least common word.",
    "- Answer in clear, simple English. Quote " + lang.name + " words exactly as they appear in the line, each with its English meaning, e.g. " + ex.word + ".",
    "- intent: repeat_line (what was said), meaning (a word/phrase), grammar (why it's built that way), translate (what a line means), pronunciation (how to say something), other.",
    "- translate / repeat_line: title is the " + lang.name + " line (or the part asked about). meaning: title is the word or phrase. grammar: title names the structure. pronunciation: set pronunciation_text to the word/phrase; body breaks it into syllables with stress and one tip for English speakers.",
    "- translation: a natural English translation of the " + lang.name + " line you chose (translate the " + lang.name + ", not english_original).",
    "- body (max ~70 words): the card already shows the line and that translation above it, so the body explains the " + lang.name + ": the key words or phrases and how they build the meaning, any idiom or nuance, and for grammar the rule at a depth suited to " + track.level + " with one tiny example. Start straight with the " + lang.name + " words; never open with \"This sentence means\" or \"This translates to\", and don't repeat the translation.",
    "- speak: what a tutor would say out loud in 1–2 short, natural sentences: the meaning, then one " + lang.name + " word or phrase from the line and what it means (e.g. " + ex.speak + "). It is read by a voice: no lists, no symbols, no quotation marks.",
    "- terms: up to 4 useful " + lang.name + " words or phrases from the line (term exactly as in the line, meaning in English, note: part of speech or base form, e.g. " + ex.base + ", or empty string).",
    "- Never invent dialogue that isn't in the lines.",
  ].join("\n");

  const res = await generateJson<ModelAnswer>({
    label: "tutor answer",
    system,
    parts: [text(JSON.stringify({ question: opts.question, lines }))],
    schema: SCHEMA,
    temperature: 0.3,
    tier: "fast",
    timeoutMs: 25_000,
  });

  const id = `ans_${nanoid(12)}`;
  const chosen = [...ctx.recent, ...(ctx.current ? [ctx.current] : [])].find((l) => l.segmentId === res.segment_id) ?? ctx.current;
  const intent = INTENTS.includes(res.intent) ? res.intent : "other";

  // Audio: slow pronunciation for pronunciation questions; spoken answer for in-app questions.
  // Slow audio only where hearing it helps: pronunciation and word-meaning questions.
  const pronText = intent === "pronunciation" || intent === "meaning" ? res.pronunciation_text?.trim() : "";
  const [pronPath, speechPath] = await Promise.all([
    pronText
      ? synthesize({ text: pronText, voiceId: TUTOR_VOICE, languageCode: track.language, speed: 0.8 }).catch((e) => {
          logger.warn("Pronunciation audio failed", { error: String(e) });
          return null;
        })
      : Promise.resolve(null),
    opts.source === "app"
      ? synthesize({ text: res.speak, voiceId: TUTOR_VOICE, languageCode: "en", speed: 1 }).catch((e) => {
          logger.warn("Spoken answer failed", { error: String(e) });
          return null;
        })
      : Promise.resolve(null),
  ]);

  const words = `${res.speak} ${res.body}`.split(/\s+/).length;
  const answer: TutorAnswer = {
    id,
    question: opts.question,
    intent,
    speak: res.speak,
    title: res.title,
    body: trimRestatedTranslation(res.body),
    line:
      chosen && chosen.adapted
        ? { segmentId: chosen.segmentId, text: chosen.adapted, translation: res.translation || chosen.original }
        : null,
    terms: (res.terms ?? []).slice(0, 4).map((t) => ({ term: t.term, meaning: t.meaning, ...(t.note ? { note: t.note } : {}) })),
    pronunciation: pronPath && pronText ? { text: pronText, audioUrl: `/api/tutor/answers/${id}/audio?kind=pronunciation` } : null,
    speechUrl: speechPath ? `/api/tutor/answers/${id}/audio?kind=speech` : null,
    resumeAfterSec: Math.min(14, Math.max(4, Math.round(words / 3.2))),
    segmentId: chosen?.segmentId ?? null,
    timeSec: opts.time,
    source: opts.source,
    createdAt: now(),
  };
  getDb()
    .prepare(
      `INSERT INTO tutor_answers (id, session_id, track_id, segment_id, answer_json, speech_path, pronunciation_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, opts.sessionId, opts.trackId, answer.segmentId, JSON.stringify(answer), speechPath, pronPath, answer.createdAt);
  logger.info("Answered", { intent, segmentId: answer.segmentId, source: opts.source });
  return answer;
}

/**
 * The card shows the line's translation right above the body, so an opening
 * "This translates to …" sentence only repeats it. The model sometimes adds
 * one anyway; drop it when something else follows.
 */
export function trimRestatedTranslation(body: string): string {
  const trimmed = body.replace(/^\s*(?:this|that|it)(?: (?:sentence|line|phrase))? (?:translates to|means|is saying)\b[^.!?]*[.!?]\s*/i, "");
  return trimmed.trim() ? trimmed.trim() : body.trim();
}

export async function tutorAudio(answerId: string, kind: "speech" | "pronunciation"): Promise<Buffer | null> {
  const row = getDb().prepare("SELECT speech_path, pronunciation_path FROM tutor_answers WHERE id = ?").get(answerId) as
    | { speech_path: string | null; pronunciation_path: string | null }
    | undefined;
  const file = kind === "speech" ? row?.speech_path : row?.pronunciation_path;
  return file ? readFile(file).catch(() => null) : null;
}

export function tutorHistory(sessionId: string): TutorAnswer[] {
  return (
    getDb()
      .prepare("SELECT answer_json FROM tutor_answers WHERE session_id = ? ORDER BY created_at DESC LIMIT 50")
      .all(sessionId) as { answer_json: string }[]
  ).map((r) => JSON.parse(r.answer_json) as TutorAnswer);
}

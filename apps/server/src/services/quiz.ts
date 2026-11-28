/**
 * Personalized end-of-video quizzes, built from the lines the learner
 * struggled with (tutor questions, replays, rewinds), topped up with the
 * video's richest lines. Answers stay on the server; grading is accent- and
 * punctuation-tolerant for typed answers.
 */
import { CEFR, LANGUAGES, type Quiz, type QuizQuestion, type QuizResult, type SubmitQuizRequest } from "@leveldub/shared";
import { nanoid } from "nanoid";
import { generateJson, text } from "../ai/gemini.js";
import { getDb, now } from "../db/database.js";
import { learning } from "../db/learning.js";
import { segments } from "../db/segments.js";
import { tracks } from "../db/tracks.js";
import { AppError } from "../errors.js";
import { mediaUrl } from "../storage/paths.js";
import { struggledSegments } from "./insights.js";

const TARGET_QUESTIONS = 6;

interface StoredQuestion extends QuizQuestion {
  answer: string;
  explanation: string;
}

interface StoredQuiz extends Omit<Quiz, "questions" | "result"> {
  questions: StoredQuestion[];
}

const SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          segment_id: { type: "string" },
          kind: { type: "string", enum: ["listening", "vocabulary", "translation", "fill_blank"] },
          prompt: { type: "string" },
          sentence: { type: "string", description: "fill_blank: the line with exactly one ____ ; otherwise empty string" },
          choices: { type: "array", items: { type: "string" }, description: "4 options for multiple choice; empty for typed fill_blank" },
          answer: { type: "string", description: "The correct choice text exactly, or the missing word for typed fill_blank" },
          explanation: { type: "string", description: "One short sentence explaining the answer" },
        },
        required: ["segment_id", "kind", "prompt", "sentence", "choices", "answer", "explanation"],
      },
    },
  },
  required: ["questions"],
};

function toPublic(q: StoredQuiz, result: QuizResult | null): Quiz {
  return {
    ...q,
    questions: q.questions.map(({ answer: _a, explanation: _e, ...pub }) => pub),
    result,
  };
}

function load(quizId: string): { quiz: StoredQuiz; result: QuizResult | null } | null {
  const row = getDb().prepare("SELECT quiz_json, result_json FROM quizzes WHERE id = ?").get(quizId) as
    | { quiz_json: string; result_json: string | null }
    | undefined;
  if (!row) return null;
  return { quiz: JSON.parse(row.quiz_json) as StoredQuiz, result: row.result_json ? (JSON.parse(row.result_json) as QuizResult) : null };
}

export function getQuiz(quizId: string): Quiz {
  const q = load(quizId);
  if (!q) throw new AppError("NOT_FOUND", "Quiz not found.", { status: 404 });
  return toPublic(q.quiz, q.result);
}

export async function createQuiz(sessionId: string): Promise<Quiz> {
  const session = learning.getSession(sessionId);
  if (!session?.trackId) throw new AppError("NOT_FOUND", "Session not found.", { status: 404 });
  const existing = getDb()
    .prepare("SELECT id FROM quizzes WHERE session_id = ? AND track_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(sessionId, session.trackId) as { id: string } | undefined;
  if (existing) return getQuiz(existing.id);

  const track = tracks.get(session.trackId)!;
  const segs = segments.listForVideo(track.videoId);
  const adapted = new Map(tracks.segments(track.id).map((s) => [s.segmentId, s]));
  const events = learning.listEvents(sessionId);
  const struggled = struggledSegments(events).filter((id) => adapted.has(id));
  // Top up with the longest (richest) lines the learner didn't flag.
  const fillers = segs
    .filter((s) => !struggled.includes(s.id) && (adapted.get(s.id)?.text.split(/\s+/).length ?? 0) >= 4)
    .sort((a, b) => (adapted.get(b.id)?.text.length ?? 0) - (adapted.get(a.id)?.text.length ?? 0))
    .map((s) => s.id);
  const chosen = [...struggled.slice(0, TARGET_QUESTIONS), ...fillers].slice(0, TARGET_QUESTIONS);
  if (chosen.length < 2) throw new AppError("QUIZ_TOO_SHORT", "This video doesn't have enough dialogue for a quiz.");

  const lang = LANGUAGES[track.language];
  const lines = chosen.map((id) => {
    const s = segs.find((x) => x.id === id)!;
    return { id, [lang.name.toLowerCase()]: adapted.get(id)!.text, english: s.text, struggled: struggled.includes(id) };
  });
  const res = await generateJson<{
    questions: { segment_id: string; kind: QuizQuestion["kind"]; prompt: string; sentence: string; choices: string[]; answer: string; explanation: string }[];
  }>({
    label: "quiz",
    system: [
      `You write short ${lang.name} comprehension quizzes for a learner at CEFR ${track.level} (${CEFR[track.level].label}), based on lines from a video they just watched.`,
      `Write exactly one question per line given (${lines.length} total), mixing kinds: listening (they hear the ${lang.name} line; ask what it means; English choices), vocabulary (meaning of one useful word/phrase from the line; English choices), translation (pick the correct English meaning of the ${lang.name} line, or the correct ${lang.name} for an English sentence), fill_blank (the ${lang.name} line with one key word replaced by ____).`,
      "Use at least one of each kind when there are 4+ lines. Prefer listening/vocabulary for lines marked struggled.",
      "Multiple choice: exactly 4 plausible choices, one correct, 'answer' must equal the correct choice text exactly. For fill_blank give 4 choices too unless the missing word is short and unambiguous, then choices may be empty (typed answer).",
      "Prompts are in English and short. Quote only words that are in the line. Explanations: one short sentence.",
    ].join("\n"),
    parts: [text(JSON.stringify({ lines }))],
    schema: SCHEMA,
    temperature: 0.5,
    tier: "fast",
    timeoutMs: 40_000,
  });

  const questions: StoredQuestion[] = (res.questions ?? [])
    .filter((q) => adapted.has(q.segment_id) && q.answer?.trim())
    .slice(0, TARGET_QUESTIONS)
    .map((q) => {
      const choices = q.choices?.length ? shuffle([...new Set(q.choices)]) : null;
      if (choices && !choices.includes(q.answer)) choices[Math.floor(Math.random() * choices.length)] = q.answer;
      return {
        id: `q_${nanoid(8)}`,
        kind: q.kind,
        prompt: q.prompt,
        sentence: q.kind === "fill_blank" ? q.sentence || null : null,
        clipUrl: q.kind === "listening" ? mediaUrl(adapted.get(q.segment_id)!.clipPath) : null,
        choices,
        segmentId: q.segment_id,
        answer: q.answer,
        explanation: q.explanation,
      };
    });
  if (questions.length < 2) throw new AppError("QUIZ_FAILED", "Couldn't build a quiz right now. Try again.", { retryable: true });

  const flagged = chosen.filter((id) => struggled.includes(id)).length;
  const quiz: StoredQuiz = {
    id: `quiz_${nanoid(10)}`,
    sessionId,
    trackId: track.id,
    level: track.level,
    basis: flagged
      ? `${flagged} of these questions come from lines you asked about, replayed or rewound.`
      : "Built from the key lines of this video.",
    questions,
    createdAt: now(),
  };
  getDb()
    .prepare("INSERT INTO quizzes (id, session_id, track_id, level, quiz_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(quiz.id, sessionId, track.id, track.level, JSON.stringify(quiz), quiz.createdAt);
  return toPublic(quiz, null);
}

/** Lowercase, strip accents, punctuation and extra spaces. */
export function normalizeAnswer(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function submitQuiz(quizId: string, req: SubmitQuizRequest): QuizResult {
  const q = load(quizId);
  if (!q) throw new AppError("NOT_FOUND", "Quiz not found.", { status: 404 });
  if (q.result) return q.result;
  const given = new Map(req.answers.map((a) => [a.questionId, a.answer ?? ""]));
  const results = q.quiz.questions.map((qq) => {
    const g = given.get(qq.id) ?? "";
    const correct = normalizeAnswer(g) === normalizeAnswer(qq.answer);
    return { questionId: qq.id, correct, given: g, expected: qq.answer, explanation: qq.explanation };
  });
  const result: QuizResult = { quizId, score: results.filter((r) => r.correct).length, total: results.length, results };
  getDb().prepare("UPDATE quizzes SET result_json = ? WHERE id = ?").run(JSON.stringify(result), quizId);
  learning.recordEvents(
    q.quiz.sessionId,
    results.map((r) => {
      const qq = q.quiz.questions.find((x) => x.id === r.questionId)!;
      return {
        type: "quiz_answered" as const,
        videoTimeSec: 0,
        segmentId: qq.segmentId,
        payload: { quizId, questionId: r.questionId, kind: qq.kind, correct: r.correct },
        clientAt: null,
      };
    }),
  );
  return result;
}

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Phase 2 contract: live control of an open player, the contextual tutor,
 * mid-video difficulty changes, learning insights and personalized quizzes.
 *
 * Routes (prefix /api):
 *   GET  /live/:sessionId/stream          -> text/event-stream of LiveCommand (server → open player)
 *   POST /live/:sessionId/state           <- PlayerStateReport (player heartbeat, ~2 s and on change) -> { ok: true }
 *   GET  /live/current                    -> LiveSessionInfo | 404  (the player the user is watching now)
 *   POST /live/command                    <- LiveCommandRequest -> LiveCommandResponse
 *   POST /tutor/ask                       <- AskTutorRequest -> AskTutorResponse (pauses the player, pushes an answer card)
 *   POST /tutor/ask-audio                 <- multipart: audio (webm/mp4 recording), sessionId, timeSec -> AskTutorResponse
 *                                            (push-to-talk: transcribed server-side, then asked like /tutor/ask)
 *   GET  /tutor/answers/:id/audio         -> audio/mpeg spoken answer (when the answer has speechUrl)
 *   POST /sessions/:sessionId/difficulty  <- DifficultyRequest -> DifficultyChange
 *   GET  /sessions/:sessionId/insights    -> LearningInsights
 *   POST /sessions/:sessionId/quiz        -> Quiz (creates one, or returns the existing quiz for the session)
 *   GET  /quizzes/:quizId                 -> Quiz
 *   POST /quizzes/:quizId/answers         <- SubmitQuizRequest -> QuizResult
 */
import type { CefrLevel } from "./cefr.js";
import type { Job } from "./domain.js";
import type { PlayerAction, PlayerSnapshot } from "./player.js";

// ── Live control ──────────────────────────────────────────────────────────

export type CommandSource = "voiceos" | "app";

/** Messages the server pushes to an open player. */
export type LiveCommand =
  /** Run a player action; `label` is a short confirmation to flash (e.g. "Back 10 seconds"). */
  | { type: "action"; id: string; action: PlayerAction; source: CommandSource; label: string | null }
  /** A tutor question arrived; show the answer card in a "thinking" state. */
  | { type: "tutor_thinking"; id: string; question: string; source: CommandSource }
  | { type: "tutor_answer"; id: string; answer: TutorAnswer }
  | { type: "tutor_failed"; id: string; question: string; message: string }
  /** Switch to (or prepare) another difficulty level of the same video. */
  | { type: "difficulty"; id: string; change: DifficultyChange; source: CommandSource };

export interface PlayerStateReport {
  trackId: string;
  snapshot: PlayerSnapshot;
  /** Is the tab visible? Background players are not targeted by voice. */
  visible: boolean;
}

export interface LiveSessionInfo {
  sessionId: string;
  trackId: string;
  videoId: string;
  videoTitle: string;
  level: CefrLevel;
  snapshot: PlayerSnapshot | null;
  /** Seconds since the player last reported. */
  lastSeenSec: number;
}

export interface LiveCommandRequest {
  /** Omit to target the player the user is watching now. */
  sessionId?: string;
  action: PlayerAction;
  source?: CommandSource;
  label?: string;
}

export interface LiveCommandResponse {
  delivered: boolean;
  sessionId: string | null;
  /** Player state just before the command, if known. */
  snapshot: PlayerSnapshot | null;
}

// ── Tutor ─────────────────────────────────────────────────────────────────

export type TutorIntent = "repeat_line" | "meaning" | "grammar" | "translate" | "pronunciation" | "other";

export interface AskTutorRequest {
  question: string;
  /** Omit to use the player the user is watching now. */
  sessionId?: string;
  /** Override the moment in the video (defaults to the player's current time). */
  timeSec?: number;
  source?: CommandSource;
}

export interface TutorTerm {
  /** Word or phrase in the target language, as it appears in the line. */
  term: string;
  meaning: string;
  note?: string;
}

export interface TutorAnswer {
  id: string;
  question: string;
  intent: TutorIntent;
  /** One or two sentences, suitable to be spoken aloud. */
  speak: string;
  /** Card heading, e.g. the line or word being explained. */
  title: string;
  /** Short explanation shown on the card (plain text, may contain line breaks). */
  body: string;
  /** The relevant target-language line and its meaning, when applicable. */
  line: { segmentId: string; text: string; translation: string } | null;
  terms: TutorTerm[];
  /** Slow, clear pronunciation of `text` (pronunciation questions). */
  pronunciation: { text: string; audioUrl: string } | null;
  /** Spoken version of `speak` for in-app questions (VoiceOS speaks its own answers). */
  speechUrl: string | null;
  /** Suggested pause before resuming when nothing else is playing. */
  resumeAfterSec: number;
  segmentId: string | null;
  timeSec: number;
  source: CommandSource;
  createdAt: string;
}

export interface AskTutorResponse {
  answer: TutorAnswer;
  sessionId: string;
}

// ── Difficulty ────────────────────────────────────────────────────────────

export interface DifficultyRequest {
  direction?: "easier" | "harder";
  level?: CefrLevel;
  source?: CommandSource;
}

export interface DifficultyChange {
  from: CefrLevel;
  to: CefrLevel;
  /** ready: switch now · generating: track is being made (follow `job`) · unavailable: no such level. */
  status: "ready" | "generating" | "unavailable";
  trackId: string | null;
  job: Job | null;
  message: string;
}

// ── Learning insights ─────────────────────────────────────────────────────

export interface LearningSignals {
  minutesWatched: number;
  tutorQuestions: number;
  replays: number;
  slowReplays: number;
  rewinds: number;
  slowedPlayback: number;
  difficultyChanges: number;
}

export interface LearningInsights {
  sessionId: string;
  level: CefrLevel;
  signals: LearningSignals;
  /** 0 (cruising) – 1 (struggling), from recent signals. */
  struggleScore: number;
  recommendation: { direction: "easier" | "harder"; level: CefrLevel; reason: string } | null;
  /** Lines the learner asked about, replayed or rewound to, most-struggled first. */
  struggledSegmentIds: string[];
}

// ── Quizzes ───────────────────────────────────────────────────────────────

export type QuizQuestionKind = "listening" | "vocabulary" | "translation" | "fill_blank";

export interface QuizQuestion {
  id: string;
  kind: QuizQuestionKind;
  /** Instruction / question text. */
  prompt: string;
  /** Target-language sentence with "____" for fill_blank questions. */
  sentence: string | null;
  /** Audio of the original dubbed line (listening questions). */
  clipUrl: string | null;
  /** Multiple-choice options; null means a typed answer. */
  choices: string[] | null;
  segmentId: string | null;
}

export interface Quiz {
  id: string;
  sessionId: string;
  trackId: string;
  level: CefrLevel;
  /** Why these questions: e.g. "Based on 3 lines you replayed and 2 questions you asked." */
  basis: string;
  questions: QuizQuestion[];
  createdAt: string;
  result: QuizResult | null;
}

export interface SubmitQuizRequest {
  answers: { questionId: string; answer: string }[];
}

export interface QuizResult {
  quizId: string;
  score: number;
  total: number;
  results: { questionId: string; correct: boolean; given: string; expected: string; explanation: string }[];
}

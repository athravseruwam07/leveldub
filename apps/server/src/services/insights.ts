/**
 * Lightweight adaptive-learning engine. Turns a session's interaction events
 * (tutor questions, replays, slow replays, rewinds, slowed playback,
 * difficulty changes) into a struggle score, a level recommendation and a
 * ranking of the lines the learner found hardest (used by quizzes).
 */
import { shiftLevel, type CefrLevel, type LearningEvent, type LearningInsights, type LearningSignals } from "@leveldub/shared";
import { learning } from "../db/learning.js";
import { AppError } from "../errors.js";

/** Only recent behaviour drives recommendations. */
const WINDOW_MS = 8 * 60_000;
/** Don't recommend again right after a level change. */
const SETTLE_MS = 2 * 60_000;

const WEIGHTS = {
  tutorQuestions: 0.22,
  replays: 0.1,
  slowReplays: 0.16,
  rewinds: 0.08,
  slowedPlayback: 0.14,
};

function time(e: LearningEvent) {
  return Date.parse(e.createdAt);
}

export function computeSignals(events: LearningEvent[], since = 0): LearningSignals {
  const recent = events.filter((e) => time(e) >= since);
  const count = (pred: (e: LearningEvent) => boolean) => recent.filter(pred).length;
  // Watched time: sum of play→pause/seek spans, approximated from positions.
  let watched = 0;
  let playingFrom: { t: number; at: number } | null = null;
  for (const e of events) {
    if (e.type === "play") playingFrom = { t: e.videoTimeSec, at: time(e) };
    else if (playingFrom && (e.type === "pause" || e.type === "seek" || e.type === "video_completed")) {
      watched += Math.max(0, Math.min((time(e) - playingFrom.at) / 1000, e.videoTimeSec - playingFrom.t + 2));
      playingFrom = e.type === "seek" ? { t: e.videoTimeSec, at: time(e) } : null;
    }
  }
  if (playingFrom) watched += Math.max(0, (Date.now() - playingFrom.at) / 1000);
  return {
    minutesWatched: Math.round((watched / 60) * 10) / 10,
    tutorQuestions: count((e) => e.type === "tutor_question"),
    replays: count((e) => e.type === "segment_replayed" && !(Number(e.payload.rate) < 1)),
    slowReplays: count((e) => e.type === "segment_replayed" && Number(e.payload.rate) < 1),
    rewinds: count((e) => e.type === "seek" && Number(e.payload.to) < Number(e.payload.from) - 1),
    slowedPlayback: count((e) => e.type === "rate_changed" && Number(e.payload.rate) < 1),
    difficultyChanges: count((e) => e.type === "difficulty_changed"),
  };
}

export function struggleScore(s: LearningSignals): number {
  const raw =
    s.tutorQuestions * WEIGHTS.tutorQuestions +
    s.replays * WEIGHTS.replays +
    s.slowReplays * WEIGHTS.slowReplays +
    s.rewinds * WEIGHTS.rewinds +
    s.slowedPlayback * WEIGHTS.slowedPlayback;
  return Math.round(Math.min(1, raw) * 100) / 100;
}

/** Lines ranked by how much the learner struggled with them. */
export function struggledSegments(events: LearningEvent[]): string[] {
  const score = new Map<string, number>();
  const add = (id: string | null, w: number) => {
    if (id) score.set(id, (score.get(id) ?? 0) + w);
  };
  for (const e of events) {
    if (e.type === "tutor_question") add(e.segmentId, 3);
    else if (e.type === "segment_replayed") add(e.segmentId, Number(e.payload.rate) < 1 ? 2.5 : 2);
    else if (e.type === "seek" && Number(e.payload.to) < Number(e.payload.from) - 1) add(e.segmentId, 1);
    else if (e.type === "quiz_answered" && e.payload.correct === false) add(e.segmentId, 1.5);
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export function recommend(
  level: CefrLevel,
  signals: LearningSignals,
  score: number,
  lastChangeAt: number | null,
): LearningInsights["recommendation"] {
  if (lastChangeAt && Date.now() - lastChangeAt < SETTLE_MS) return null;
  const easier = shiftLevel(level, -1);
  const harder = shiftLevel(level, 1);
  if (score >= 0.6 && easier) {
    const reasons = [
      signals.tutorQuestions && `${signals.tutorQuestions} question${signals.tutorQuestions > 1 ? "s" : ""}`,
      signals.slowReplays + signals.replays && `${signals.slowReplays + signals.replays} replay${signals.slowReplays + signals.replays > 1 ? "s" : ""}`,
      signals.rewinds && `${signals.rewinds} rewind${signals.rewinds > 1 ? "s" : ""}`,
    ].filter(Boolean);
    return { direction: "easier", level: easier, reason: `Lots of help needed recently (${reasons.join(", ")}).` };
  }
  if (score === 0 && signals.minutesWatched >= 3 && harder) {
    return { direction: "harder", level: harder, reason: "You've followed along without help for a few minutes." };
  }
  return null;
}

export function insightsFor(sessionId: string): LearningInsights {
  const session = learning.getSession(sessionId);
  if (!session) throw new AppError("NOT_FOUND", "Session not found.", { status: 404 });
  const events = learning.listEvents(sessionId);
  const lastChange = [...events].reverse().find((e) => e.type === "difficulty_changed");
  const lastChangeAt = lastChange ? time(lastChange) : null;
  // Signals since the window start, or since the last level change if more recent.
  const since = Math.max(Date.now() - WINDOW_MS, lastChangeAt ?? 0);
  const recentSignals = computeSignals(events, since);
  const allSignals = computeSignals(events);
  const score = struggleScore(recentSignals);
  return {
    sessionId,
    level: session.level,
    signals: allSignals,
    struggleScore: score,
    recommendation: recommend(session.level, { ...recentSignals, minutesWatched: allSignals.minutesWatched }, score, lastChangeAt),
    struggledSegmentIds: struggledSegments(events),
  };
}

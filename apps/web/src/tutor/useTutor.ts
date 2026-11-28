/**
 * Tutor state for one watch page: the answer card over the video and the
 * session's answer history.
 *
 * Questions asked in the app and through VoiceOS both arrive on the live
 * stream (`tutor_thinking` → `tutor_answer` | `tutor_failed`). An in-app
 * question also gets its answer in the HTTP response, so the same answer can
 * arrive twice: answers are de-duplicated by id, and a late "thinking"
 * frame for a question that's already answered is ignored.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CommandSource, LiveCommand, TutorAnswer } from "@leveldub/shared";
import { api, toRequestError } from "../api/client";
import type { PlayerController } from "../player/PlayerController";

export type TutorCard =
  | { key: string; phase: "thinking"; question: string; source: CommandSource; autoResume: boolean }
  | { key: string; phase: "answer"; question: string; answer: TutorAnswer; autoResume: boolean }
  | { key: string; phase: "failed"; question: string; message: string };

export interface Tutor {
  card: TutorCard | null;
  /** Answers in this session, newest first. */
  history: TutorAnswer[];
  /** An in-app question is waiting for its answer. */
  asking: boolean;
  ask: (question: string) => Promise<boolean>;
  /** Handles tutor_* live commands. */
  handleCommand: (command: LiveCommand) => void;
  /** Hides the card (an answer still arriving goes to the history only). */
  close: () => void;
  /** Resumes playback and hides the card. */
  resume: () => void;
}

/** A "thinking" frame this long after its question was answered is stale. */
const LATE_THINKING_MS = 20_000;
/** Paused this recently (e.g. by the server just before the question) still counts as watching. */
const RECENTLY_PLAYING_MS = 4000;

const normalize = (q: string) => q.trim().toLowerCase();

export function useTutor(controller: PlayerController | null, sessionId: string | null, onAnswered?: () => void): Tutor {
  const [card, setCardState] = useState<TutorCard | null>(null);
  const [history, setHistory] = useState<TutorAnswer[]>([]);
  const [asking, setAsking] = useState(false);

  // Read synchronously by handlers that can run back to back (live frame + HTTP response).
  const cardRef = useRef<TutorCard | null>(null);
  const setCard = useCallback((next: TutorCard | null) => {
    cardRef.current = next;
    setCardState(next);
  }, []);
  const seenAnswers = useRef(new Set<string>());
  const answeredAt = useRef(new Map<string, number>());
  /** Questions whose card the viewer closed before the answer arrived. */
  const suppressed = useRef(new Set<string>());
  const lastPlayingAt = useRef(0);
  const localCounter = useRef(0);
  const onAnsweredRef = useRef(onAnswered);
  onAnsweredRef.current = onAnswered;

  // Remember when the video was last playing, so a question asked right
  // after the server paused it still resumes afterwards.
  useEffect(() => {
    if (!controller) return;
    if (controller.getState().playing) lastPlayingAt.current = Date.now();
    let wasPlaying = controller.getState().playing;
    return controller.subscribe((s) => {
      if (s.playing || wasPlaying) lastPlayingAt.current = Date.now();
      wasPlaying = s.playing;
    });
  }, [controller]);

  const wasWatching = useCallback(() => {
    if (!controller) return false;
    return controller.getState().playing || Date.now() - lastPlayingAt.current < RECENTLY_PLAYING_MS;
  }, [controller]);

  const showThinking = useCallback(
    (key: string, question: string, source: CommandSource) => {
      const q = normalize(question);
      const answered = answeredAt.current.get(q);
      if (answered !== undefined && Date.now() - answered < LATE_THINKING_MS) return;
      suppressed.current.delete(q);
      const current = cardRef.current;
      // The in-app card is already up for this question: keep it.
      if (current?.phase === "thinking" && normalize(current.question) === q) return;
      const autoResume = wasWatching();
      // The server pauses the player itself; pause here too in case that frame was missed.
      controller?.dispatch({ type: "pause" }, { source });
      setCard({ key, phase: "thinking", question, source, autoResume });
    },
    [controller, wasWatching, setCard],
  );

  const showAnswer = useCallback(
    (answer: TutorAnswer) => {
      if (seenAnswers.current.has(answer.id)) return;
      seenAnswers.current.add(answer.id);
      const q = normalize(answer.question);
      answeredAt.current.set(q, Date.now());
      setHistory((h) => [answer, ...h]);
      onAnsweredRef.current?.();
      if (suppressed.current.has(q)) return;
      const current = cardRef.current;
      const autoResume = current?.phase === "thinking" ? current.autoResume : wasWatching();
      setCard({ key: `answer:${answer.id}`, phase: "answer", question: answer.question, answer, autoResume });
    },
    [wasWatching, setCard],
  );

  const showFailed = useCallback((key: string, question: string, message: string) => {
    const q = normalize(question);
    if (suppressed.current.has(q)) return;
    // An answer for this question already arrived (e.g. through the other channel).
    const answered = answeredAt.current.get(q);
    if (answered !== undefined && Date.now() - answered < LATE_THINKING_MS) return;
    setCard({ key, phase: "failed", question, message });
  }, [setCard]);

  const handleCommand = useCallback(
    (command: LiveCommand) => {
      if (command.type === "tutor_thinking") showThinking(`live:${command.id}`, command.question, command.source);
      else if (command.type === "tutor_answer") showAnswer(command.answer);
      else if (command.type === "tutor_failed") showFailed(`failed:${command.id}`, command.question, command.message);
    },
    [showThinking, showAnswer, showFailed],
  );

  const ask = useCallback(
    async (raw: string): Promise<boolean> => {
      const question = raw.trim();
      if (!question || !controller) return false;
      localCounter.current += 1;
      const key = `local:${localCounter.current}`;
      // Allow asking the same thing again later.
      answeredAt.current.delete(normalize(question));
      showThinking(key, question, "app");
      setAsking(true);
      try {
        const response = await api.askTutor({
          question,
          ...(sessionId ? { sessionId } : {}),
          timeSec: Math.round(controller.getState().currentTime * 100) / 100,
          source: "app",
        });
        showAnswer(response.answer);
        return true;
      } catch (raw) {
        const error = toRequestError(raw);
        showFailed(`failed:${key}`, question, error.notFound ? "The tutor isn't available on this server yet." : error.message);
        return false;
      } finally {
        setAsking(false);
      }
    },
    [controller, sessionId, showThinking, showAnswer, showFailed],
  );

  const close = useCallback(() => {
    const current = cardRef.current;
    if (current?.phase === "thinking") suppressed.current.add(normalize(current.question));
    setCard(null);
  }, [setCard]);

  const resume = useCallback(() => {
    setCard(null);
    controller?.dispatch({ type: "play" }, { source: "app" });
  }, [controller, setCard]);

  return { card, history, asking, ask, handleCommand, close, resume };
}

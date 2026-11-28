/**
 * Tutor state for one watch page: the answer card over the video and the
 * session's answer history.
 *
 * Push-to-talk questions (hold T) go listening → thinking → answer in one
 * card. Questions asked through VoiceOS arrive on the live stream
 * (`tutor_thinking` → `tutor_answer` | `tutor_failed`). An in-app question
 * also gets its answer in the HTTP response, so the same answer can arrive
 * twice: answers are de-duplicated by id, and a late "thinking" frame for a
 * question that's already answered is ignored.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CommandSource, LiveCommand, TutorAnswer } from "@leveldub/shared";
import { api, toRequestError } from "../api/client";
import type { PlayerController } from "../player/PlayerController";

interface CardBase {
  key: string;
  /** Stable for one question across phases, so the card doesn't remount. */
  thread: string;
}

export type TutorCard =
  | (CardBase & { phase: "listening"; autoResume: boolean })
  | (CardBase & { phase: "thinking"; question: string; source: CommandSource; autoResume: boolean })
  | (CardBase & { phase: "answer"; question: string; answer: TutorAnswer; autoResume: boolean })
  | (CardBase & { phase: "failed"; question: string; message: string; autoResume: boolean });

export interface Tutor {
  card: TutorCard | null;
  /**
   * The full answer is showing. Answers are spoken with only a small chip on
   * screen; the viewer opens the details from it. Answers with nothing to
   * play (no speech) open straight away.
   */
  detailsOpen: boolean;
  openDetails: () => void;
  /** Folds the details back into the bubble. */
  closeDetails: () => void;
  /** Answers in this session, newest first. */
  history: TutorAnswer[];
  /** A question is waiting for its answer. */
  asking: boolean;
  /** Push-to-talk started: pause and show the listening card. */
  listen: () => void;
  /** Push-to-talk abandoned (too short, cancelled, mic error). */
  stopListening: (opts: { resume: boolean; message?: string }) => void;
  /** Push-to-talk finished: send the recording. */
  askAudio: (audio: Blob) => Promise<void>;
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
const isVoiceThread = (card: TutorCard | null) => !!card && card.thread.startsWith("voice:");

export function useTutor(controller: PlayerController | null, sessionId: string | null, onAnswered?: () => void): Tutor {
  const [card, setCardState] = useState<TutorCard | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [history, setHistory] = useState<TutorAnswer[]>([]);
  const [asking, setAsking] = useState(false);

  // Read synchronously by handlers that can run back to back (live frame + HTTP response).
  const cardRef = useRef<TutorCard | null>(null);
  const setCard = useCallback((next: TutorCard | null, opts?: { details?: boolean }) => {
    const prev = cardRef.current;
    cardRef.current = next;
    setCardState(next);
    if (!next || next.thread !== prev?.thread) setDetailsOpen(opts?.details ?? false);
    else if (opts?.details !== undefined) setDetailsOpen(opts.details);
  }, []);
  const seenAnswers = useRef(new Set<string>());
  const answeredAt = useRef(new Map<string, number>());
  /** Questions whose card the viewer closed before the answer arrived. */
  const suppressed = useRef(new Set<string>());
  const lastPlayingAt = useRef(0);
  const voiceCounter = useRef(0);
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
      // A spoken question waiting for its transcript: fill it in, same card.
      if (current?.phase === "thinking" && isVoiceThread(current) && !current.question) {
        setCard({ ...current, question });
        return;
      }
      if (current?.phase === "thinking" && normalize(current.question) === q) return;
      const autoResume = wasWatching();
      // The server pauses the player itself; pause here too in case that frame was missed.
      controller?.dispatch({ type: "pause" }, { source });
      setCard({ key, thread: q, phase: "thinking", question, source, autoResume });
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
      const continues =
        current?.phase === "thinking" && (normalize(current.question) === q || (isVoiceThread(current) && !current.question));
      const autoResume = current?.phase === "thinking" ? current.autoResume : wasWatching();
      setCard({
        key: `answer:${answer.id}`,
        thread: continues ? current.thread : q,
        phase: "answer",
        question: answer.question,
        answer,
        autoResume,
      }, { details: !answer.speechUrl });
    },
    [wasWatching, setCard],
  );

  const showFailed = useCallback(
    (key: string, question: string, message: string) => {
      const q = normalize(question);
      if (q && suppressed.current.has(q)) return;
      // An answer for this question already arrived (e.g. through the other channel).
      const answered = answeredAt.current.get(q);
      if (q && answered !== undefined && Date.now() - answered < LATE_THINKING_MS) return;
      const current = cardRef.current;
      const continues = current && current.phase === "thinking" && (normalize(current.question) === q || isVoiceThread(current));
      setCard({
        key,
        thread: continues ? current.thread : q || key,
        phase: "failed",
        question: question || (current?.phase === "thinking" ? current.question : ""),
        message,
        autoResume: continues ? current.autoResume : false,
      });
    },
    [setCard],
  );

  const handleCommand = useCallback(
    (command: LiveCommand) => {
      if (command.type === "tutor_thinking") showThinking(`live:${command.id}`, command.question, command.source);
      else if (command.type === "tutor_answer") showAnswer(command.answer);
      else if (command.type === "tutor_failed") showFailed(`failed:${command.id}`, command.question, command.message);
    },
    [showThinking, showAnswer, showFailed],
  );

  const listen = useCallback(() => {
    if (!controller) return;
    const current = cardRef.current;
    if (current?.phase === "listening") return;
    // Keep the original intent if this follows another answer that paused the video.
    const autoResume = wasWatching() || (current !== null && "autoResume" in current && current.autoResume);
    controller.dispatch({ type: "pause" }, { source: "app" });
    voiceCounter.current += 1;
    const thread = `voice:${voiceCounter.current}`;
    setCard({ key: thread, thread, phase: "listening", autoResume });
  }, [controller, wasWatching, setCard]);

  const stopListening = useCallback(
    ({ resume, message }: { resume: boolean; message?: string }) => {
      const current = cardRef.current;
      if (current?.phase !== "listening") return;
      if (message) {
        setCard({ key: `${current.thread}:failed`, thread: current.thread, phase: "failed", question: "", message, autoResume: current.autoResume });
        return;
      }
      setCard(null);
      if (resume && current.autoResume) controller?.dispatch({ type: "play" }, { source: "app" });
    },
    [controller, setCard],
  );

  const askAudio = useCallback(
    async (audio: Blob) => {
      if (!controller) return;
      const current = cardRef.current;
      const thread = current?.phase === "listening" ? current.thread : `voice:${++voiceCounter.current}`;
      const autoResume = current?.phase === "listening" ? current.autoResume : false;
      setCard({ key: `${thread}:thinking`, thread, phase: "thinking", question: "", source: "app", autoResume });
      setAsking(true);
      try {
        const response = await api.askTutorAudio(audio, {
          sessionId,
          timeSec: Math.round(controller.getState().currentTime * 100) / 100,
        });
        showAnswer(response.answer);
      } catch (raw) {
        const error = toRequestError(raw);
        const latest = cardRef.current;
        // Only report if this question's card is still the one showing.
        if (latest?.thread === thread && latest.phase !== "answer") {
          showFailed(`${thread}:failed`, latest.phase === "thinking" ? latest.question : "", error.notFound ? "The tutor isn't available on this server yet." : error.message);
        }
      } finally {
        setAsking(false);
      }
    },
    [controller, sessionId, showAnswer, showFailed, setCard],
  );

  const close = useCallback(() => {
    const current = cardRef.current;
    if (current?.phase === "thinking" && current.question) suppressed.current.add(normalize(current.question));
    setCard(null);
  }, [setCard]);

  const resume = useCallback(() => {
    setCard(null);
    controller?.dispatch({ type: "play" }, { source: "app" });
  }, [controller, setCard]);

  const openDetails = useCallback(() => setDetailsOpen(true), []);
  const closeDetails = useCallback(() => setDetailsOpen(false), []);

  return { card, detailsOpen, openDetails, closeDetails, history, asking, listen, stopListening, askAudio, handleCommand, close, resume };
}

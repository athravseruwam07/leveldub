import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Pause, Play, RotateCcw, Volume2, X } from "lucide-react";
import type { TutorAnswer } from "@leveldub/shared";
import { usePlayerState } from "../player/context";
import type { PlayerController } from "../player/PlayerController";
import { selectPlaying } from "../player/selectors";
import { cx } from "../lib/cx";
import type { TutorCard } from "./useTutor";
import { PUSH_TO_TALK_LABEL, usePushToTalkContext } from "./pushToTalk";

interface AnswerCardProps {
  card: TutorCard;
  controller: PlayerController;
  onClose: () => void;
  onResume: () => void;
  /** Over the video (wide screens, fullscreen) or below it (phones). */
  variant: "overlay" | "inline";
  targetLang: string;
  sourceLang: string;
}

/** Pause after the spoken answer ends before playback resumes, in seconds. */
const AFTER_AUDIO_SEC = 3;
const MIN_READ_SEC = 2;

/** Actions that mean the viewer took over playback themselves. */
const MANUAL_ACTIONS = new Set(["play", "pause", "togglePlay", "seek", "seekBy", "seekToSegment", "previousSegment", "nextSegment", "replaySegment"]);

/**
 * The tutor's answer, shown where the viewer is looking. Plays the spoken
 * answer (in-app questions) and slow pronunciation, then resumes the video
 * by itself unless the viewer engages with the card or takes over playback.
 */
export function AnswerCard({ card, controller, onClose, onResume, variant, targetLang, sourceLang }: AnswerCardProps) {
  const playing = usePlayerState(selectPlaying);
  const [interacted, setInteracted] = useState(false);
  const engage = useCallback(() => setInteracted(true), []);

  // Taking over playback (keyboard, controls) cancels the auto-resume.
  useEffect(() => {
    return controller.onEvent((event) => {
      if (event.type === "action" && !event.meta && MANUAL_ACTIONS.has(event.action.type)) setInteracted(true);
    });
  }, [controller]);

  // Escape dismisses the card (unless typing, or an open menu handles it).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || card.phase === "listening") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable], [data-keyboard-local]")) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, card.phase]);

  const answer = card.phase === "answer" ? card.answer : null;
  const audio = useAnswerAudio(answer, controller, playing);

  const countdownSec =
    card.phase === "answer" && card.autoResume && !interacted && !playing && audio.done
      ? audio.played
        ? AFTER_AUDIO_SEC
        : Math.max(MIN_READ_SEC, card.answer.resumeAfterSec || 0)
      : null;
  const remaining = useCountdown(countdownSec, onResume);

  const ptt = usePushToTalkContext();
  const voice =
    (card.phase === "thinking" && card.source === "voiceos") || (card.phase === "answer" && card.answer.source === "voiceos");
  const question = card.phase === "listening" ? "" : card.question;
  const status =
    card.phase === "listening" ? "Listening…" : card.phase === "thinking" && !question ? "Got it. Transcribing…" : null;

  return (
    <section
      aria-label="Tutor answer"
      aria-live="polite"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") engage();
      }}
      onPointerDown={engage}
      onFocus={engage}
      className={cx(
        "animate-rise-in flex flex-col overflow-hidden rounded-2xl bg-ink-900/95 text-left shadow-2xl ring-1 ring-white/10 backdrop-blur-md",
        variant === "overlay"
          ? "absolute bottom-[5.75rem] left-3 z-30 max-h-[calc(100%-7rem)] w-[min(25rem,calc(100%-1.5rem))] sm:bottom-[6.5rem] sm:left-5 sm:max-h-[calc(100%-8rem)]"
          : "mx-4 mt-3 sm:mx-0",
      )}
    >
      <header className="flex items-start gap-2.5 px-4 pt-3.5 pb-2">
        <span className="mt-0.5 shrink-0 rounded-full bg-white/[0.07] px-2 py-0.5 text-[10px] font-bold tracking-wider text-ink-300 uppercase">
          {voice ? "VoiceOS" : "Tutor"}
        </span>
        <p className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug text-ink-400">{status ?? (question ? `“${question}”` : "")}</p>
        <button
          type="button"
          onClick={card.phase === "listening" ? () => ptt?.cancel() : onClose}
          className="-mt-1 -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
          aria-label="Close answer"
        >
          <X className="size-4" strokeWidth={2} />
        </button>
      </header>

      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-4 pb-1">
        {card.phase === "listening" && <ListeningBody level={ptt?.level ?? null} />}
        {card.phase === "thinking" && <ThinkingBody />}
        {card.phase === "failed" && <p className="pb-2 text-sm leading-relaxed text-danger">{card.message}</p>}
        {card.phase === "answer" && (
          <AnswerBody
            answer={card.answer}
            controller={controller}
            targetLang={targetLang}
            sourceLang={sourceLang}
            pronunciationPlaying={audio.current === "pronunciation"}
            onPronunciation={() => {
              engage();
              audio.togglePronunciation();
            }}
          />
        )}
      </div>

      <footer className="flex items-center gap-2 border-t border-white/[0.06] px-4 py-2.5">
        <div className="min-w-0 flex-1 text-xs text-ink-400">
          {card.phase === "listening" && (
            <span>
              Let go of <kbd className="rounded bg-white/10 px-1 font-sans text-[10px] font-semibold text-ink-200">{PUSH_TO_TALK_LABEL}</kbd> to ask ·{" "}
              <kbd className="rounded bg-white/10 px-1 font-sans text-[10px] font-semibold text-ink-200">Esc</kbd> to cancel
            </span>
          )}
          {card.phase === "answer" && audio.current === "speech" && (
            <span className="inline-flex items-center gap-1.5">
              <Volume2 className="size-3.5" strokeWidth={2} aria-hidden />
              Speaking…
            </span>
          )}
          {remaining !== null && countdownSec !== null && (
            <span className="inline-flex items-center gap-2">
              <CountdownRing fraction={remaining / countdownSec} />
              Resuming in {Math.ceil(remaining)} s
            </span>
          )}
        </div>
        {card.phase !== "listening" && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-ink-300 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
          >
            Close
          </button>
        )}
        {card.phase !== "thinking" && card.phase !== "listening" && (
          <button
            type="button"
            onClick={onResume}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 py-1.5 pr-3.5 pl-3 text-[13px] font-semibold text-ink-950 transition-colors duration-200 hover:bg-white"
          >
            <Play className="size-3.5 fill-current" strokeWidth={1.5} aria-hidden />
            Resume
          </button>
        )}
      </footer>
    </section>
  );
}

/** Mic level bars while push-to-talk is recording. */
function ListeningBody({ level }: { level: { current: number } | null }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let frame = 0;
    const weights = [0.55, 0.85, 1, 0.8, 0.6];
    const tick = () => {
      const l = level?.current ?? 0;
      bars.current.forEach((bar, i) => {
        if (bar) bar.style.transform = `scaleY(${Math.max(0.12, Math.min(1, l * weights[i]! * 1.6))})`;
      });
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [level]);
  return (
    <div className="flex items-center gap-3 pt-1 pb-3" role="status">
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
        <Mic className="size-[18px]" strokeWidth={2} aria-hidden />
      </span>
      <div aria-hidden className="flex h-7 items-center gap-1">
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            ref={(el) => {
              bars.current[i] = el;
            }}
            className="h-full w-1 origin-center rounded-full bg-accent/80 transition-transform duration-75"
            style={{ transform: "scaleY(0.12)" }}
          />
        ))}
      </div>
      <p className="text-sm text-ink-200">Ask about what you just heard</p>
      <span className="sr-only">Listening. Let go to ask, or press Escape to cancel.</span>
    </div>
  );
}

function ThinkingBody() {
  return (
    <div className="pb-3" role="status">
      <span className="sr-only">The tutor is thinking…</span>
      <div aria-hidden className="flex flex-col gap-2 pt-1">
        <div className="h-4 w-2/3 animate-pulse rounded bg-white/[0.08]" />
        <div className="h-3 w-full animate-pulse rounded bg-white/[0.05] [animation-delay:150ms]" />
        <div className="h-3 w-5/6 animate-pulse rounded bg-white/[0.05] [animation-delay:300ms]" />
      </div>
      <p aria-hidden className="mt-3 text-xs text-ink-500">
        Thinking about this moment…
      </p>
    </div>
  );
}

interface AnswerBodyProps {
  answer: TutorAnswer;
  controller: PlayerController;
  targetLang: string;
  sourceLang: string;
  pronunciationPlaying: boolean;
  onPronunciation: () => void;
}

/** Title, explanation, the line, terms and pronunciation. Shared by the card and the Tutor tab. */
export function AnswerBody({ answer, controller, targetLang, sourceLang, pronunciationPlaying, onPronunciation }: AnswerBodyProps) {
  return (
    <div className="flex flex-col gap-3 pb-3">
      <div>
        <h3 className="font-display text-lg leading-snug font-normal text-ink-50">{answer.title}</h3>
        {answer.body && <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-ink-200">{answer.body}</p>}
      </div>

      {answer.line && (
        <div className="flex items-start gap-3 rounded-xl bg-white/[0.04] px-3 py-2.5 ring-1 ring-white/[0.05]">
          <div className="min-w-0 flex-1">
            <p lang={targetLang} className="text-[15px] leading-snug font-medium text-ink-50">
              {answer.line.text}
            </p>
            <p lang={sourceLang} className="mt-0.5 text-[13px] leading-snug text-ink-400">
              {answer.line.translation}
            </p>
          </div>
          <button
            type="button"
            onClick={() => controller.dispatch({ type: "replaySegment", segmentId: answer.line!.segmentId }, { source: "app" })}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-ink-200 ring-1 ring-white/10 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
          >
            <RotateCcw className="size-3.5" strokeWidth={2} aria-hidden />
            Replay line
          </button>
        </div>
      )}

      {answer.terms.length > 0 && (
        <dl className="flex flex-col gap-1.5">
          {answer.terms.map((t) => (
            <div key={t.term} className="text-sm leading-snug">
              <dt lang={targetLang} className="inline font-semibold text-accent">
                {t.term}
              </dt>
              <dd className="inline text-ink-200">
                {" "}
                — {t.meaning}
                {t.note && <span className="block text-[13px] text-ink-400">{t.note}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {answer.pronunciation && (
        <button
          type="button"
          onClick={onPronunciation}
          aria-pressed={pronunciationPlaying}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left ring-1 ring-white/10 transition-colors duration-200 hover:bg-white/[0.04]"
        >
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
            {pronunciationPlaying ? (
              <Pause className="size-3.5 fill-current" strokeWidth={1.5} />
            ) : (
              <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.5} />
            )}
          </span>
          <span className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-wider text-ink-400 uppercase">Hear it slowly</span>
            <span lang={targetLang} className="block truncate text-sm font-medium text-ink-50">
              {answer.pronunciation.text}
            </span>
          </span>
        </button>
      )}
    </div>
  );
}

function CountdownRing({ fraction }: { fraction: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const f = Math.min(Math.max(fraction, 0), 1);
  return (
    <svg viewBox="0 0 18 18" className="size-[18px] -rotate-90" aria-hidden>
      <circle cx="9" cy="9" r={r} fill="none" strokeWidth="2" className="stroke-white/10" />
      <circle cx="9" cy="9" r={r} fill="none" strokeWidth="2" strokeLinecap="round" className="stroke-accent" strokeDasharray={c} strokeDashoffset={c * (1 - f)} />
    </svg>
  );
}

// ── Hooks ──────────────────────────────────────────────────────────────

type AudioKind = "speech" | "pronunciation";

/**
 * Plays an answer's audio once: the spoken answer (if any), then the slow
 * pronunciation for pronunciation questions. Stops when the video plays.
 */
function useAnswerAudio(answer: TutorAnswer | null, controller: PlayerController, playing: boolean) {
  const [current, setCurrent] = useState<AudioKind | null>(null);
  const [done, setDone] = useState(false);
  const [played, setPlayed] = useState(false);
  const elRef = useRef<HTMLAudioElement | null>(null);

  const stop = useCallback(() => {
    const el = elRef.current;
    if (el) {
      el.onended = null;
      el.onerror = null;
      el.pause();
    }
    setCurrent(null);
  }, []);

  const play = useCallback(
    (kind: AudioKind, url: string, then?: () => void) => {
      const el = elRef.current ?? new Audio();
      elRef.current = el;
      el.onended = null;
      el.onerror = null;
      el.pause();
      const { volume, muted } = controller.getState();
      el.volume = volume;
      el.muted = muted;
      el.src = url;
      const finish = () => {
        el.onended = null;
        el.onerror = null;
        setCurrent(null);
        then?.();
      };
      el.onended = finish;
      el.onerror = finish;
      setCurrent(kind);
      el.play().then(
        () => setPlayed(true),
        // Autoplay refused or the file failed: carry on as if it had played.
        finish,
      );
    },
    [controller],
  );

  // The automatic sequence, once per answer.
  useEffect(() => {
    if (!answer) return;
    setDone(false);
    setPlayed(false);
    const queue: Array<[AudioKind, string]> = [];
    if (answer.speechUrl) queue.push(["speech", answer.speechUrl]);
    if (answer.intent === "pronunciation" && answer.pronunciation) queue.push(["pronunciation", answer.pronunciation.audioUrl]);
    let cancelled = false;
    const next = () => {
      if (cancelled) return;
      const item = queue.shift();
      if (!item) {
        setDone(true);
        return;
      }
      play(item[0], item[1], next);
    };
    next();
    return () => {
      cancelled = true;
      stop();
    };
  }, [answer, play, stop]);

  // Never talk over the video.
  useEffect(() => {
    if (playing) stop();
  }, [playing, stop]);

  useEffect(
    () => () => {
      const el = elRef.current;
      if (el) {
        el.onended = null;
        el.onerror = null;
        el.pause();
        el.removeAttribute("src");
      }
    },
    [],
  );

  const togglePronunciation = useCallback(() => {
    if (!answer?.pronunciation) return;
    if (current === "pronunciation") {
      stop();
      setDone(true);
      return;
    }
    play("pronunciation", answer.pronunciation.audioUrl, () => setDone(true));
  }, [answer, current, play, stop]);

  return { current, done, played, togglePronunciation };
}

/** Counts down from `seconds` (null = idle) and calls `onDone` at zero. Returns the seconds left. */
function useCountdown(seconds: number | null, onDone: () => void): number | null {
  const [remaining, setRemaining] = useState<number | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (seconds === null) {
      setRemaining(null);
      return;
    }
    const start = performance.now();
    setRemaining(seconds);
    const timer = setInterval(() => {
      const left = seconds - (performance.now() - start) / 1000;
      if (left <= 0) {
        clearInterval(timer);
        setRemaining(null);
        doneRef.current();
      } else {
        setRemaining(left);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [seconds]);

  return remaining;
}

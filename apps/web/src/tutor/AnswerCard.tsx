import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, ChevronDown, ChevronUp, Mic, Pause, Play, Volume2, X } from "lucide-react";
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
  /** The full answer is open (otherwise a small chip stands in for it). */
  detailsOpen: boolean;
  onOpenDetails: () => void;
  /** Folds the details back into the bubble. */
  onCloseDetails: () => void;
  onClose: () => void;
  onResume: () => void;
  /**
   * Where the details go on narrow screens (below the video). Null keeps them
   * over the video (wide screens, fullscreen).
   */
  inlineSlot: HTMLElement | null;
  targetLang: string;
  sourceLang: string;
}

/** Pause after the spoken answer ends before playback resumes, in seconds. */
const AFTER_AUDIO_SEC = 3;
const MIN_READ_SEC = 2;
/** An answer that arrives while the video is already playing stays this long. */
const CHIP_LINGER_MS = 5000;
/** An answer chip left on a paused video (no auto-resume) clears itself after this. */
const CHIP_IDLE_MS = 8000;
/** A question still unanswered after this long is given up on (it still lands in the Tutor tab if it arrives). */
const THINKING_TIMEOUT_MS = 40_000;
/** Recording ended but the recording bubble is still up: tidy it away after this. */
const STALE_LISTENING_MS = 1500;
/** How long an error bubble stays. */
const ERROR_LINGER_MS = 7000;

/** Actions that mean the viewer took over playback themselves. */
const MANUAL_ACTIONS = new Set(["play", "pause", "togglePlay", "seek", "seekBy", "seekToSegment", "previousSegment", "nextSegment", "replaySegment"]);

/**
 * The tutor over the video. Asking shows only a small bubble (recording,
 * then thinking). The answer is spoken, with a chip the viewer can open for
 * the full explanation; the video then resumes by itself unless the viewer
 * engages or takes over playback.
 */
export function AnswerCard({ card, controller, detailsOpen, onOpenDetails, onCloseDetails, onClose, onResume, inlineSlot, targetLang, sourceLang }: AnswerCardProps) {
  const playing = usePlayerState(selectPlaying);
  const [interacted, setInteracted] = useState(false);
  const engage = useCallback(() => setInteracted(true), []);

  // Taking over playback (keyboard, controls) cancels the auto-resume.
  useEffect(() => {
    return controller.onEvent((event) => {
      if (event.type === "action" && !event.meta && MANUAL_ACTIONS.has(event.action.type)) setInteracted(true);
    });
  }, [controller]);

  // Escape dismisses (unless typing, or an open menu handles it). While
  // recording, push-to-talk handles Escape itself.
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
  const showDetails = card.phase === "answer" && detailsOpen;

  const countdownSec =
    card.phase === "answer" && card.autoResume && !interacted && !playing && audio.done
      ? audio.played
        ? AFTER_AUDIO_SEC
        : Math.max(MIN_READ_SEC, card.answer.resumeAfterSec || 0)
      : null;
  // Resuming puts the answer away; it stays in the Tutor tab.
  const remaining = useCountdown(countdownSec, onResume);

  // The video starting again (keyboard, controls) ends the chip too.
  const wasPlaying = useRef(playing);
  useEffect(() => {
    const started = playing && !wasPlaying.current;
    wasPlaying.current = playing;
    if (started && card.phase === "answer" && !showDetails) onClose();
  }, [playing, card.phase, showDetails, onClose]);

  // A bubble never outstays its welcome: it leaves a few seconds after the
  // video is going again, an error leaves by itself, and a question that
  // never gets an answer is given up on.
  const idleChip = card.phase === "answer" && !showDetails && !playing && audio.done && countdownSec === null;
  const lingerMs =
    card.phase === "failed"
      ? ERROR_LINGER_MS
      : card.phase !== "listening" && !showDetails && playing
        ? CHIP_LINGER_MS
        : idleChip
          ? CHIP_IDLE_MS
          : card.phase === "thinking"
            ? THINKING_TIMEOUT_MS
            : null;
  useEffect(() => {
    if (lingerMs === null) return;
    const timer = setTimeout(onClose, lingerMs);
    return () => clearTimeout(timer);
  }, [lingerMs, card.phase, onClose]);

  const openDetails = () => {
    engage();
    // Reading takes the viewer's attention: hold the video.
    if (playing) controller.dispatch({ type: "pause" }, { source: "app" });
    onOpenDetails();
  };

  const ptt = usePushToTalkContext();
  // The recording bubble belongs to a live recording; if push-to-talk has
  // already finished without handing over (a missed key-up, a lost event),
  // don't leave it on screen.
  const staleListening = card.phase === "listening" && (!ptt || ptt.state === "idle");
  useEffect(() => {
    if (!staleListening) return;
    const timer = setTimeout(onClose, STALE_LISTENING_MS);
    return () => clearTimeout(timer);
  }, [staleListening, onClose]);

  const voice =
    (card.phase === "thinking" && card.source === "voiceos") || (card.phase === "answer" && card.answer.source === "voiceos");

  const status: ReactNode =
    audio.current === "speech" ? (
      <span className="inline-flex items-center gap-1.5">
        <Volume2 className="size-3.5" strokeWidth={2} aria-hidden />
        Speaking…
      </span>
    ) : remaining !== null && countdownSec !== null ? (
      <span className="inline-flex items-center gap-2">
        <CountdownRing fraction={remaining / countdownSec} />
        Resuming in {Math.ceil(remaining)} s
      </span>
    ) : null;

  if (showDetails) {
    const details = (
      <DetailsCard
        answer={card.answer}
        question={card.question}
        voice={voice}
        targetLang={targetLang}
        sourceLang={sourceLang}
        placement={inlineSlot ? "inline" : "overlay"}
        status={status}
        onEngage={engage}
        onCollapse={onCloseDetails}
        onResume={onResume}
        pronunciationPlaying={audio.current === "pronunciation"}
        onPronunciation={() => {
          engage();
          audio.togglePronunciation();
        }}
      />
    );
    return inlineSlot ? createPortal(details, inlineSlot) : details;
  }

  return (
    <div className={cx("pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3", AT_BUBBLE)} aria-live="polite">
      {card.phase === "listening" && (
        <Bubble key="listening" label="Recording your question">
          <ListeningBubble level={ptt?.level ?? null} />
        </Bubble>
      )}
      {card.phase === "thinking" && (
        <Bubble key="thinking" label="The tutor is thinking">
          <ThinkingBubble question={card.question} />
        </Bubble>
      )}
      {card.phase === "failed" && (
        <Bubble key="failed" label="The tutor couldn't answer" wide>
          <AlertCircle className="size-4 shrink-0 text-danger" strokeWidth={2} aria-hidden />
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-100">{card.message}</p>
          <button
            type="button"
            onClick={onClose}
            className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors duration-200 hover:bg-white/10 hover:text-ink-50"
            aria-label="Dismiss"
          >
            <X className="size-3.5" strokeWidth={2} />
          </button>
        </Bubble>
      )}
      {card.phase === "answer" && (
        <AnswerChip
          answer={card.answer}
          speaking={audio.current === "speech"}
          countdown={remaining !== null && countdownSec !== null ? { remaining, total: countdownSec } : null}
          showResume={!playing && countdownSec === null && audio.done}
          onOpen={openDetails}
          onResume={onResume}
        />
      )}
    </div>
  );
}

// ── Bubbles ────────────────────────────────────────────────────────────

/**
 * Where the bubble sits: bottom centre, just above the control bar, and
 * lower when the controls hide. The details card grows from the same spot.
 */
const AT_BUBBLE =
  "bottom-[5.25rem] transition-[bottom] duration-300 ease-soft sm:bottom-24 group-data-[controls=hidden]/chrome:bottom-4 sm:group-data-[controls=hidden]/chrome:bottom-8";

const BUBBLE =
  "animate-rise-in pointer-events-auto flex items-center bg-ink-950/85 shadow-[0_8px_30px_rgba(0,0,0,0.45)] ring-1 ring-white/10 backdrop-blur-xl";

function Bubble({ children, label, wide = false }: { children: ReactNode; label: string; wide?: boolean }) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cx(BUBBLE, wide ? "max-w-[min(26rem,100%)] gap-2.5 rounded-2xl px-3.5 py-2.5" : "h-10 gap-2.5 rounded-full px-3.5")}
    >
      {children}
    </div>
  );
}

const WAVE_BARS = 13;
/** Taller in the middle, like a voice. */
const WAVE_WEIGHTS = Array.from({ length: WAVE_BARS }, (_, i) => {
  const x = (i - (WAVE_BARS - 1) / 2) / ((WAVE_BARS - 1) / 2);
  return 0.45 + 0.55 * Math.cos((x * Math.PI) / 2);
});

/** Recording: a live waveform from the mic level. */
function ListeningBubble({ level }: { level: { current: number } | null }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let frame = 0;
    let smooth = 0;
    const tick = (t: number) => {
      const l = level?.current ?? 0;
      smooth += (l - smooth) * 0.35;
      bars.current.forEach((bar, i) => {
        if (!bar) return;
        const wobble = 0.7 + 0.3 * Math.sin(t / 110 + i * 1.9);
        bar.style.transform = `scaleY(${Math.max(0.14, Math.min(1, smooth * WAVE_WEIGHTS[i]! * wobble * 2.1))})`;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [level]);

  return (
    <>
      <span className="relative inline-flex size-5 shrink-0 items-center justify-center" aria-hidden>
        <span className="absolute inset-0 animate-ping rounded-full bg-accent/30" />
        <Mic className="relative size-3.5 text-accent" strokeWidth={2.25} />
      </span>
      <span aria-hidden className="flex h-5 items-center gap-[3px]">
        {WAVE_WEIGHTS.map((_, i) => (
          <span
            key={i}
            ref={(el) => {
              bars.current[i] = el;
            }}
            className="h-full w-[3px] origin-center rounded-full bg-ink-50/90"
            style={{ transform: "scaleY(0.14)" }}
          />
        ))}
      </span>
      <span className="hidden text-[11px] text-ink-500 sm:inline" aria-hidden>
        <kbd className="font-sans font-semibold text-ink-400">Esc</kbd> to cancel
      </span>
      <span className="sr-only">Listening. Let go of {PUSH_TO_TALK_LABEL} to ask, or press Escape to cancel.</span>
    </>
  );
}

/** Sent: three dots, then the transcript once it's known. */
function ThinkingBubble({ question }: { question: string }) {
  return (
    <>
      <span aria-hidden className="flex items-center gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className="animate-dot size-1.5 rounded-full bg-ink-50" style={{ animationDelay: `${i * 150}ms` }} />
        ))}
      </span>
      <span className="max-w-[min(18rem,60vw)] truncate text-[13px] text-ink-300">{question ? `“${question}”` : "Thinking…"}</span>
    </>
  );
}

interface AnswerChipProps {
  answer: TutorAnswer;
  speaking: boolean;
  countdown: { remaining: number; total: number } | null;
  showResume: boolean;
  onOpen: () => void;
  onResume: () => void;
}

const canHover = typeof window !== "undefined" && window.matchMedia?.("(hover: hover)").matches;

/** The answer while it's spoken: a small handle that opens the details. */
function AnswerChip({ answer, speaking, countdown, showResume, onOpen, onResume }: AnswerChipProps) {
  return (
    <div className={cx(BUBBLE, "h-10 gap-1 rounded-full p-1")}>
      <button
        type="button"
        onClick={onOpen}
        className="group/chip flex h-full items-center gap-2 rounded-full pr-3 pl-2.5 transition-colors duration-200 hover:bg-white/[0.08]"
        aria-label={`Show the full answer: ${answer.title}`}
      >
        <span className="inline-flex size-5 shrink-0 items-center justify-center" aria-hidden>
          {speaking ? <SpeakingBars /> : countdown ? <CountdownRing fraction={countdown.remaining / countdown.total} /> : <TutorDot />}
        </span>
        <span className="text-[13px] font-medium whitespace-nowrap text-ink-100">{canHover ? "Click for details" : "Tap for details"}</span>
        <ChevronUp
          className="size-3.5 text-ink-400 transition-transform duration-200 group-hover/chip:-translate-y-0.5 group-hover/chip:text-ink-50"
          strokeWidth={2.25}
          aria-hidden
        />
      </button>
      {showResume && (
        <button
          type="button"
          onClick={onResume}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-ink-50 text-ink-950 transition-colors duration-200 hover:bg-white"
          aria-label="Resume video"
        >
          <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.5} />
        </button>
      )}
      <span className="sr-only">{speaking ? "The tutor is answering out loud." : countdown ? `Resuming in ${Math.ceil(countdown.remaining)} seconds.` : ""}</span>
    </div>
  );
}

function SpeakingBars() {
  return (
    <span className="flex h-3.5 items-center gap-[2px]">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="animate-eq h-full w-[2.5px] rounded-full bg-accent" style={{ animationDelay: `${[0, 300, 150, 450][i]}ms` }} />
      ))}
    </span>
  );
}

function TutorDot() {
  return <span className="size-2 rounded-full bg-accent" />;
}

// ── Details ────────────────────────────────────────────────────────────

interface DetailsCardProps {
  answer: TutorAnswer;
  question: string;
  voice: boolean;
  targetLang: string;
  sourceLang: string;
  placement: "overlay" | "inline";
  status: ReactNode;
  onEngage: () => void;
  onCollapse: () => void;
  onResume: () => void;
  pronunciationPlaying: boolean;
  onPronunciation: () => void;
}

function DetailsCard({
  answer,
  question,
  voice,
  targetLang,
  sourceLang,
  placement,
  status,
  onEngage,
  onCollapse,
  onResume,
  pronunciationPlaying,
  onPronunciation,
}: DetailsCardProps) {
  const overlay = placement === "overlay";
  return (
    <section
      aria-label="Tutor answer"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") onEngage();
      }}
      onPointerDown={onEngage}
      onFocus={onEngage}
      className={cx(
        "flex flex-col overflow-hidden rounded-2xl bg-ink-900/95 text-left shadow-2xl ring-1 ring-white/10 backdrop-blur-xl",
        overlay
          ? cx(
              "animate-expand-from-pill absolute left-1/2 z-30 max-h-[calc(100%-6.5rem)] w-[min(27rem,calc(100%-1.5rem))] -translate-x-1/2 sm:max-h-[calc(100%-7.5rem)]",
              AT_BUBBLE,
            )
          : "animate-rise-in mx-4 mt-3 sm:mx-0",
      )}
    >
      <header className={cx("flex items-start gap-3 px-5 pt-4 pb-3", overlay && "animate-fade-in-late")}>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold tracking-[0.08em] text-ink-500 uppercase">{voice ? "VoiceOS · You asked" : "You asked"}</p>
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-ink-300">{question ? `“${question}”` : "About this moment"}</p>
        </div>
        <button
          type="button"
          onClick={onCollapse}
          className="-mt-0.5 -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
          aria-label="Hide details"
          title="Hide details"
        >
          <ChevronDown className="size-4" strokeWidth={2} />
        </button>
      </header>

      <div className={cx("scroll-quiet min-h-0 flex-1 overflow-y-auto px-5 pb-4", overlay && "animate-fade-in-late")}>
        <AnswerBody
          answer={answer}
          targetLang={targetLang}
          sourceLang={sourceLang}
          pronunciationPlaying={pronunciationPlaying}
          onPronunciation={onPronunciation}
        />
      </div>

      <footer className="flex items-center gap-3 border-t border-white/[0.06] px-5 py-3">
        <div className="min-w-0 flex-1 text-xs text-ink-400">{status}</div>
        <button
          type="button"
          onClick={onResume}
          className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 py-1.5 pr-3.5 pl-3 text-[13px] font-semibold text-ink-950 transition-colors duration-200 hover:bg-white"
        >
          <Play className="size-3.5 fill-current" strokeWidth={1.5} aria-hidden />
          Resume
        </button>
      </footer>
    </section>
  );
}

interface AnswerBodyProps {
  answer: TutorAnswer;
  targetLang: string;
  sourceLang: string;
  pronunciationPlaying: boolean;
  onPronunciation: () => void;
}

/** The title is the line, or a piece of it. */
const titleRepeatsLine = (title: string, line: string) => {
  const n = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return n(line).includes(n(title));
};

/** The line, the explanation, key words and pronunciation. Shared by the card and the Tutor tab. */
export function AnswerBody({ answer, targetLang, sourceLang, pronunciationPlaying, onPronunciation }: AnswerBodyProps) {
  const { line } = answer;
  // The title is often just the line again; the line block already says it.
  const showTitle = !!answer.title && !(line && titleRepeatsLine(answer.title, line.text));

  return (
    <div className="flex flex-col gap-4">
      {showTitle && <h3 className="font-display text-[19px] leading-snug font-semibold tracking-[-0.01em] text-ink-50">{answer.title}</h3>}

      {line && (
        <figure className="relative rounded-xl bg-white/[0.035] py-3 pr-4 pl-4 ring-1 ring-white/[0.06]">
          <span aria-hidden className="absolute top-3 bottom-3 left-0 w-[3px] rounded-r-full bg-accent" />
          <blockquote lang={targetLang} className="font-display text-[18px] leading-snug font-medium tracking-[-0.01em] text-ink-50">
            {line.text}
          </blockquote>
          {line.translation && (
            <figcaption lang={sourceLang} className="mt-1 text-[13px] leading-snug text-ink-400">
              {line.translation}
            </figcaption>
          )}
        </figure>
      )}

      {answer.body && <p className="text-[14px] leading-[1.6] whitespace-pre-line text-ink-200">{answer.body}</p>}

      {answer.terms.length > 0 && (
        <section aria-label="Key words">
          <h4 className="mb-2 text-[11px] font-semibold tracking-[0.08em] text-ink-500 uppercase">Key words</h4>
          <dl className="divide-y divide-white/[0.06] rounded-xl ring-1 ring-white/[0.06]">
            {answer.terms.map((t) => (
              <div key={t.term} className="flex items-baseline gap-4 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <dt lang={targetLang} className="text-[14px] font-semibold text-accent">
                    {t.term}
                  </dt>
                  {t.note && <p className="mt-0.5 text-[12px] leading-snug text-ink-500">{t.note}</p>}
                </div>
                <dd className="max-w-[60%] text-right text-[14px] leading-snug text-ink-100">{t.meaning}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {answer.pronunciation && (
        <button
          type="button"
          onClick={onPronunciation}
          aria-pressed={pronunciationPlaying}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ring-1 ring-white/10 transition-colors duration-200 hover:bg-white/[0.04]"
        >
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink">
            {pronunciationPlaying ? (
              <Pause className="size-3.5 fill-current" strokeWidth={1.5} />
            ) : (
              <Play className="ml-0.5 size-3.5 fill-current" strokeWidth={1.5} />
            )}
          </span>
          <span className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-[0.08em] text-ink-400 uppercase">Hear it slowly</span>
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

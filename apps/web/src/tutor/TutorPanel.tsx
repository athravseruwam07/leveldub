import { memo, useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowUp, ListChecks, LoaderCircle, Mic } from "lucide-react";
import type { TutorAnswer } from "@leveldub/shared";
import { usePlayer, usePlayerState } from "../player/context";
import type { PlayerController, PlayerState } from "../player/PlayerController";
import type { PlayerLine, TimelineIndex } from "../player/timeline";
import { cx } from "../lib/cx";
import { formatTime } from "../lib/format";
import { AnswerBody } from "./AnswerCard";
import { useDictation } from "./speech";
import type { Tutor } from "./useTutor";

interface TutorPanelProps {
  tutor: Tutor;
  lines: TimelineIndex<PlayerLine>;
  targetLang: string;
  sourceLang: string;
  /** Offered once enough of the video has been watched; null hides it. */
  onQuiz: (() => void) | null;
}

const selectSecond = (s: PlayerState) => Math.floor(s.currentTime);

/**
 * Ask the tutor about the moment you're watching, by typing or holding the
 * mic. Answers appear over the video and are kept here, newest first.
 */
export function TutorPanel({ tutor, lines, targetLang, sourceLang, onQuiz }: TutorPanelProps) {
  const controller = usePlayer();
  const [text, setText] = useState("");

  const submit = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || tutor.asking) return;
      setText("");
      const ok = await tutor.ask(q);
      // Keep the question for editing if it failed.
      if (!ok) setText((current) => current || q);
    },
    [tutor],
  );

  const dictation = useDictation((spoken) => void submit(spoken));

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit(text);
  };

  const second = usePlayerState(selectSecond);
  const line = currentLine(lines, second);

  const holdKey = (event: ReactKeyboardEvent<HTMLButtonElement>, down: boolean) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (down && !event.repeat) dictation.start();
    else if (!down) dictation.stop();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form onSubmit={onSubmit} className="shrink-0 border-b border-white/[0.06] p-3">
        <div
          className={cx(
            "flex items-center gap-1 rounded-xl bg-ink-850 py-1 pr-1 pl-3.5 ring-1 transition-shadow duration-200",
            dictation.listening ? "ring-accent/60" : "ring-white/10 focus-within:ring-accent/60",
          )}
        >
          <input
            type="text"
            value={dictation.listening ? dictation.transcript : text}
            onChange={(event) => setText(event.currentTarget.value)}
            placeholder={dictation.listening ? "Listening…" : "Ask about this moment…"}
            aria-label="Ask the tutor about this moment"
            enterKeyHint="send"
            maxLength={500}
            readOnly={dictation.listening}
            className="no-focus-outline h-9 min-w-0 flex-1 bg-transparent text-sm text-ink-50 placeholder:text-ink-500"
          />
          {dictation.supported && (
            <button
              type="button"
              aria-label={dictation.listening ? "Listening. Release to ask" : "Hold to ask by voice"}
              aria-pressed={dictation.listening}
              disabled={tutor.asking}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                dictation.start();
              }}
              onPointerUp={dictation.stop}
              onPointerCancel={dictation.stop}
              onKeyDown={(event) => holdKey(event, true)}
              onKeyUp={(event) => holdKey(event, false)}
              onContextMenu={(event) => event.preventDefault()}
              className={cx(
                "inline-flex size-8 shrink-0 touch-none items-center justify-center rounded-lg transition-colors duration-200 select-none",
                dictation.listening ? "bg-accent text-accent-ink" : "text-ink-400 hover:bg-white/5 hover:text-ink-50",
              )}
            >
              <Mic className="size-4" strokeWidth={2} />
            </button>
          )}
          <button
            type="submit"
            aria-label="Ask"
            disabled={tutor.asking || dictation.listening || text.trim().length === 0}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-950 transition-[background-color,opacity] duration-200 hover:bg-white disabled:opacity-30"
          >
            {tutor.asking ? <LoaderCircle className="animate-spin-slow size-4" strokeWidth={2} /> : <ArrowUp className="size-4" strokeWidth={2.25} />}
          </button>
        </div>
        {dictation.error ? (
          <p className="mt-2 px-1 text-xs text-danger">{dictation.error}</p>
        ) : (
          <p className="mt-2 truncate px-1 text-xs text-ink-500">
            <span className="tabular">{formatTime(second)}</span>
            {line?.target && (
              <>
                {" · "}
                <span lang={targetLang} className="text-ink-400">
                  {line.target}
                </span>
              </>
            )}
            {dictation.supported && !line?.target && " · Hold the mic to ask out loud"}
          </p>
        )}
      </form>

      {onQuiz && (
        <div className="flex shrink-0 items-center gap-3 border-b border-white/[0.06] px-4 py-3">
          <ListChecks className="size-[18px] shrink-0 text-ink-400" strokeWidth={1.75} aria-hidden />
          <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-300">A short quiz on the lines you found tricky.</p>
          <button
            type="button"
            onClick={onQuiz}
            className="shrink-0 rounded-full px-3 py-1.5 text-[13px] font-semibold text-ink-50 ring-1 ring-white/15 transition-colors duration-200 hover:bg-white/5"
          >
            Quiz me
          </button>
        </div>
      )}

      {tutor.history.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 py-10 text-center">
          <p className="text-sm font-medium text-ink-200">Ask about anything you just heard</p>
          <p className="text-[13px] leading-relaxed text-ink-500">
            “What does that word mean?” · “Why is it in the past tense?” · “How do you say that?” The video pauses while you read the
            answer.
          </p>
        </div>
      ) : (
        <ol className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-label="Tutor answers">
          {tutor.history.map((answer) => (
            <HistoryItem key={answer.id} answer={answer} controller={controller} targetLang={targetLang} sourceLang={sourceLang} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** The line under the playhead, or the one just heard. */
function currentLine(lines: TimelineIndex<PlayerLine>, time: number): PlayerLine | null {
  const i = lines.lastStartedIndex(time + 0.5);
  return i >= 0 ? (lines.items[i] ?? null) : null;
}

interface HistoryItemProps {
  answer: TutorAnswer;
  controller: PlayerController;
  targetLang: string;
  sourceLang: string;
}

const HistoryItem = memo(function HistoryItem({ answer, controller, targetLang, sourceLang }: HistoryItemProps) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => audioRef.current?.pause(), []);

  const togglePronunciation = () => {
    if (!answer.pronunciation) return;
    const el = audioRef.current ?? new Audio(answer.pronunciation.audioUrl);
    audioRef.current = el;
    if (playing) {
      el.pause();
      el.currentTime = 0;
      setPlaying(false);
      return;
    }
    el.onended = () => setPlaying(false);
    el.onerror = () => setPlaying(false);
    setPlaying(true);
    el.play().catch(() => setPlaying(false));
  };

  return (
    <li className="border-b border-white/[0.05] px-4 pt-3.5 last:border-b-0">
      <div className="mb-1.5 flex items-baseline gap-2 text-xs text-ink-500">
        <button
          type="button"
          onClick={() => controller.dispatch({ type: "seek", time: Math.max(answer.timeSec - 1, 0) })}
          className="tabular rounded font-semibold text-ink-400 transition-colors duration-200 hover:text-ink-50"
          aria-label={`Go to ${formatTime(answer.timeSec)}`}
        >
          {formatTime(answer.timeSec)}
        </button>
        <span className="line-clamp-1 min-w-0 flex-1">“{answer.question}”</span>
        {answer.source === "voiceos" && <span className="shrink-0 text-[10px] font-bold tracking-wider uppercase">VoiceOS</span>}
      </div>
      <AnswerBody
        answer={answer}
        controller={controller}
        targetLang={targetLang}
        sourceLang={sourceLang}
        pronunciationPlaying={playing}
        onPronunciation={togglePronunciation}
      />
    </li>
  );
});

import { memo, useEffect, useRef, useState } from "react";
import { ListChecks } from "lucide-react";
import type { TutorAnswer } from "@leveldub/shared";
import { usePlayer, usePlayerState } from "../player/context";
import type { PlayerController, PlayerState } from "../player/PlayerController";
import type { PlayerLine, TimelineIndex } from "../player/timeline";
import { formatTime } from "../lib/format";
import { AnswerBody } from "./AnswerCard";
import { PUSH_TO_TALK_LABEL, usePushToTalkContext } from "./pushToTalk";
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
 * The tutor's answers for this session, newest first. Questions are asked by
 * holding the push-to-talk key (or the mic in the player bar), or via VoiceOS.
 */
export function TutorPanel({ tutor, lines, targetLang, sourceLang, onQuiz }: TutorPanelProps) {
  const controller = usePlayer();
  const ptt = usePushToTalkContext();
  const second = usePlayerState(selectSecond);
  const line = currentLine(lines, second);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-white/[0.06] px-4 py-3 text-xs text-ink-400">
        {ptt?.supported ? (
          <span className="shrink-0">
            Hold <kbd className="rounded bg-white/10 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-ink-100">{PUSH_TO_TALK_LABEL}</kbd> to ask
          </span>
        ) : (
          <span className="shrink-0">Voice questions need a browser with microphone recording</span>
        )}
        {line?.target && (
          <span lang={targetLang} className="min-w-0 truncate text-ink-500">
            <span className="tabular">{formatTime(second)}</span> · {line.target}
          </span>
        )}
      </div>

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
            Hold {PUSH_TO_TALK_LABEL} and ask: “What does that word mean?” · “Why is it in the past tense?” · “How do you say that?” The video
            pauses, answers, and carries on.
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

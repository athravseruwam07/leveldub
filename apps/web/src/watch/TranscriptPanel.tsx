import { memo, useCallback, useEffect, useRef, useState } from "react";
import { usePlayer, usePlayerState } from "../player/context";
import { selectActiveSegment } from "../player/selectors";
import type { PlayerLine, TimelineIndex } from "../player/timeline";
import { cx } from "../lib/cx";
import { formatTime } from "../lib/format";

interface TranscriptPanelProps {
  lines: TimelineIndex<PlayerLine>;
  targetLang: string;
  sourceLang: string;
}

/** Pause auto-follow for this long after the viewer scrolls the list. */
const MANUAL_SCROLL_GRACE_MS = 4000;

/**
 * Every line of dialogue, adapted text first. The active line is
 * highlighted and kept in view; clicking a line seeks to it.
 */
export function TranscriptPanel({ lines, targetLang, sourceLang }: TranscriptPanelProps) {
  const controller = usePlayer();
  const activeId = usePlayerState(selectActiveSegment);
  const listRef = useRef<HTMLOListElement>(null);
  const lastManualScroll = useRef(0);
  const programmaticScroll = useRef(false);
  const [following, setFollowing] = useState(true);

  const scrollToActive = useCallback((id: string | null, smooth: boolean) => {
    const list = listRef.current;
    if (!list || !id) return;
    const item = list.querySelector<HTMLElement>(`[data-segment-id="${CSS.escape(id)}"]`);
    if (!item) return;
    const top = item.offsetTop - list.clientHeight * 0.3;
    programmaticScroll.current = true;
    list.scrollTo({ top: Math.max(top, 0), behavior: smooth ? "smooth" : "auto" });
    window.setTimeout(() => {
      programmaticScroll.current = false;
    }, smooth ? 500 : 50);
  }, []);

  useEffect(() => {
    if (Date.now() - lastManualScroll.current < MANUAL_SCROLL_GRACE_MS) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollToActive(activeId, !reduce);
    setFollowing(true);
  }, [activeId, scrollToActive]);

  const seekTo = useCallback(
    (segmentId: string) => controller.dispatch({ type: "seekToSegment", segmentId }),
    [controller],
  );

  const onScroll = () => {
    if (programmaticScroll.current) return;
    lastManualScroll.current = Date.now();
    setFollowing(false);
  };

  if (lines.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6 py-10 text-center text-sm text-ink-400">
        No dialogue was found in this video.
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <ol
        ref={listRef}
        onScroll={onScroll}
        onWheel={() => {
          lastManualScroll.current = Date.now();
        }}
        className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
        aria-label="Transcript"
      >
        {lines.items.map((line) => (
          <TranscriptLine
            key={line.id}
            line={line}
            active={line.id === activeId}
            targetLang={targetLang}
            sourceLang={sourceLang}
            onSelect={seekTo}
          />
        ))}
      </ol>
      {!following && activeId && (
        <button
          type="button"
          onClick={() => {
            lastManualScroll.current = 0;
            scrollToActive(activeId, true);
            setFollowing(true);
          }}
          className="animate-rise-in absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-ink-700 px-3.5 py-1.5 text-xs font-semibold text-ink-50 shadow-lg ring-1 ring-white/10 transition-colors duration-200 hover:bg-ink-600"
        >
          Back to current line
        </button>
      )}
    </div>
  );
}

interface TranscriptLineProps {
  line: PlayerLine;
  active: boolean;
  targetLang: string;
  sourceLang: string;
  onSelect: (segmentId: string) => void;
}

const TranscriptLine = memo(function TranscriptLine({ line, active, targetLang, sourceLang, onSelect }: TranscriptLineProps) {
  return (
    <li data-segment-id={line.id}>
      <button
        type="button"
        onClick={() => onSelect(line.id)}
        aria-current={active ? "true" : undefined}
        className={cx(
          "group/line relative grid w-full grid-cols-[3rem_1fr] gap-x-2 rounded-xl px-3 py-2.5 text-left transition-colors duration-200 ease-soft",
          active ? "bg-white/[0.06]" : "hover:bg-white/[0.035]",
        )}
      >
        <span
          aria-hidden
          className={cx(
            "absolute top-3 bottom-3 left-0 w-0.5 rounded-full transition-colors duration-200",
            active ? "bg-accent" : "bg-transparent",
          )}
        />
        <span
          className={cx(
            "tabular pt-0.5 text-xs font-medium transition-colors duration-200",
            active ? "text-accent" : "text-ink-500 group-hover/line:text-ink-400",
          )}
        >
          {formatTime(line.start)}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          {line.target && (
            <span
              lang={targetLang}
              className={cx(
                "text-[15px] leading-snug font-medium transition-colors duration-200",
                active ? "text-ink-50" : "text-ink-200",
              )}
            >
              {line.target}
            </span>
          )}
          <span
            lang={sourceLang}
            className={cx(
              "leading-snug transition-colors duration-200",
              line.target ? "text-[13px]" : "text-[15px]",
              active ? "text-ink-300" : "text-ink-500",
            )}
          >
            {line.source}
          </span>
        </span>
      </button>
    </li>
  );
});

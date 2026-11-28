import { memo, useCallback } from "react";
import { usePlayerState } from "./context";
import type { PlayerState } from "./PlayerController";
import { selectSourceSubs, selectTargetSubs } from "./selectors";
import type { TimelineIndex } from "./timeline";
import { cx } from "../lib/cx";

interface SubtitleLine {
  id: string;
  start: number;
  end: number;
  text: string;
}

interface SubtitleOverlayProps {
  target: TimelineIndex<SubtitleLine>;
  source: TimelineIndex<SubtitleLine>;
  targetLang: string;
  sourceLang: string;
  /** Lift the lines above the control bar while it's visible. */
  raised: boolean;
  /** Make room for the tutor bubble under the subtitles. */
  lifted?: boolean;
}

/** Stacked subtitles: target language on top, original beneath. */
export const SubtitleOverlay = memo(function SubtitleOverlay({ target, source, targetLang, sourceLang, raised, lifted = false }: SubtitleOverlayProps) {
  const showTarget = usePlayerState(selectTargetSubs);
  const showSource = usePlayerState(selectSourceSubs);

  // Only the active line's id is selected, so this re-renders on line changes, not every frame.
  const selectTargetId = useCallback((s: PlayerState) => target.activeAt(s.currentTime)?.id ?? null, [target]);
  const selectSourceId = useCallback((s: PlayerState) => source.activeAt(s.currentTime)?.id ?? null, [source]);
  const targetId = usePlayerState(selectTargetId);
  const sourceId = usePlayerState(selectSourceId);

  const targetLine = showTarget && targetId ? target.get(targetId) : null;
  const sourceLine = showSource && sourceId ? source.get(sourceId) : null;

  return (
    <div
      className={cx(
        "pointer-events-none absolute inset-x-0 z-10 flex flex-col items-center gap-1 px-4 text-center transition-[bottom] duration-300 ease-soft sm:gap-1.5 sm:px-10",
        raised
          ? lifted
            ? "bottom-[8.5rem] sm:bottom-[9.5rem]"
            : "bottom-[5.25rem] sm:bottom-24"
          : lifted
            ? "bottom-[4.25rem] sm:bottom-[5.5rem]"
            : "bottom-4 sm:bottom-8",
      )}
      aria-live="off"
    >
      {targetLine && (
        <p
          key={`target-${targetLine.id}`}
          lang={targetLang}
          className="subtitle-line max-w-[min(92%,38ch)] rounded-md text-balance bg-black/45 px-2.5 py-0.5 text-[clamp(0.82rem,2.6vw,1.65rem)] leading-snug font-semibold text-ink-50 backdrop-blur-[2px] sm:px-3 sm:py-1"
        >
          {targetLine.text}
        </p>
      )}
      {sourceLine && (
        <p
          key={`source-${sourceLine.id}`}
          lang={sourceLang}
          className="subtitle-line line-clamp-2 max-w-[min(90%,48ch)] rounded-md text-balance bg-black/35 px-2 py-0.5 text-[clamp(0.68rem,1.8vw,1.1rem)] leading-snug font-medium text-ink-200/90"
        >
          {sourceLine.text}
        </p>
      )}
    </div>
  );
});

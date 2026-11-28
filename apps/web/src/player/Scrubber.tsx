import { memo, useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { usePlayer, usePlayerState } from "./context";
import { selectBuffered, selectDuration, selectTime } from "./selectors";
import type { PlayerLine, TimelineIndex } from "./timeline";
import { formatTime, formatTimeLong } from "../lib/format";
import { cx } from "../lib/cx";

interface ScrubberProps {
  lines: TimelineIndex<PlayerLine>;
}

/**
 * Seek bar with buffered ranges, dialogue markers and a hover preview.
 * Keyboard seeking is handled by the global shortcuts (←/→, J/L).
 */
export const Scrubber = memo(function Scrubber({ lines }: ScrubberProps) {
  const controller = usePlayer();
  const time = usePlayerState(selectTime);
  const duration = usePlayerState(selectDuration);
  const buffered = usePlayerState(selectBuffered);
  const trackRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; time: number; text: string | null } | null>(null);
  const [dragTime, setDragTime] = useState<number | null>(null);

  const timeAt = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || duration <= 0) return { time: 0, x: 0 };
      const x = Math.min(Math.max(clientX - rect.left, 0), rect.width);
      return { time: (x / rect.width) * duration, x };
    },
    [duration],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || duration <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragTime(timeAt(event.clientX).time);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { time: t, x } = timeAt(event.clientX);
    if (event.pointerType === "mouse" || dragTime !== null) {
      const line = lines.activeAt(t);
      setHover({ x, time: t, text: line?.target ?? line?.source ?? null });
    }
    if (dragTime !== null) setDragTime(t);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragTime === null) return;
    const t = timeAt(event.clientX).time;
    setDragTime(null);
    if (event.pointerType !== "mouse") setHover(null);
    controller.dispatch({ type: "seek", time: t });
  };

  const shown = dragTime ?? time;
  const pct = duration > 0 ? Math.min((shown / duration) * 100, 100) : 0;
  const rectWidth = trackRef.current?.clientWidth ?? 0;

  return (
    <div className="group/scrub relative w-full touch-none select-none">
      {hover && (
        <div
          className="pointer-events-none absolute bottom-full mb-3 flex -translate-x-1/2 flex-col items-center"
          style={{ left: `clamp(4.5rem, ${hover.x}px, ${Math.max(rectWidth, 0)}px - 4.5rem)` }}
        >
          {hover.text && (
            <span className="mb-1 line-clamp-2 w-max max-w-[16rem] rounded-md bg-ink-900/95 px-2.5 py-1.5 text-center text-xs leading-snug text-ink-100 shadow-lg ring-1 ring-white/10">
              {hover.text}
            </span>
          )}
          <span className="tabular rounded bg-ink-900/95 px-1.5 py-0.5 text-[11px] font-semibold text-ink-50 ring-1 ring-white/10">
            {formatTime(hover.time)}
          </span>
        </div>
      )}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shown)}
        aria-valuetext={`${formatTimeLong(shown)} of ${formatTimeLong(duration)}`}
        className="relative flex h-5 cursor-pointer items-center rounded-full focus-visible:outline-offset-4"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          setDragTime(null);
          setHover(null);
        }}
        onPointerLeave={() => {
          if (dragTime === null) setHover(null);
        }}
      >
        <div
          className={cx(
            "relative h-1 w-full overflow-hidden rounded-full bg-white/20 transition-[height] duration-200 ease-soft",
            "group-hover/scrub:h-1.5",
            dragTime !== null && "h-1.5",
          )}
        >
          {duration > 0 &&
            buffered.map(([start, end]) => (
              <div
                key={`${start}-${end}`}
                className="absolute inset-y-0 bg-white/25"
                style={{ left: `${(start / duration) * 100}%`, width: `${((end - start) / duration) * 100}%` }}
              />
            ))}
          <SegmentMarkers lines={lines} duration={duration} />
          <div className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} />
        </div>
        <div
          aria-hidden
          className={cx(
            "absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent-bright shadow-[0_0_0_4px_rgb(0_0_0/0.25)] transition-transform duration-200 ease-soft",
            dragTime !== null ? "scale-100" : "scale-0 group-hover/scrub:scale-100 group-focus-within/scrub:scale-100",
          )}
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
});

/** Faint marks where dialogue happens. Memoised: it only changes with duration. */
const SegmentMarkers = memo(function SegmentMarkers({ lines, duration }: { lines: TimelineIndex<PlayerLine>; duration: number }) {
  if (duration <= 0) return null;
  return (
    <>
      {lines.items.map((line) => (
        <div
          key={line.id}
          aria-hidden
          className="absolute inset-y-0 bg-accent/30"
          style={{
            left: `${(line.start / duration) * 100}%`,
            width: `max(2px, ${((line.end - line.start) / duration) * 100}%)`,
          }}
        />
      ))}
    </>
  );
});

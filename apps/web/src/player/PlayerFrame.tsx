import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { ListChecks, LoaderCircle, Play, RotateCcw } from "lucide-react";
import type { PlaybackManifest } from "@leveldub/shared";
import { Controls, type LanguageLabels } from "./Controls";
import { PlayerProvider, usePlayerState } from "./context";
import { ActionToast } from "./ActionToast";
import type { PlayerController } from "./PlayerController";
import { selectBuffering, selectEnded, selectError, selectFullscreen, selectNotice, selectPlaying, selectStarted } from "./selectors";
import { SubtitleOverlay } from "./SubtitleOverlay";
import type { Timelines } from "./timeline";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";
import { cx } from "../lib/cx";

const HIDE_AFTER_MS = 2600;

export interface PlayerElementRefs {
  container: RefObject<HTMLDivElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  audio: RefObject<HTMLAudioElement | null>;
}

interface PlayerFrameProps {
  manifest: PlaybackManifest;
  timelines: Timelines;
  labels: LanguageLabels;
  refs: PlayerElementRefs;
  controller: PlayerController | null;
  /** Extra layers inside the player (they stay visible in fullscreen), e.g. the tutor card. */
  overlay?: ReactNode;
  /** Offered on the end screen; null hides the quiz option. */
  onQuiz?: (() => void) | null;
  /** Hide subtitles while paused (e.g. a tutor card already shows the line). */
  quietSubtitles?: boolean;
  /** The tutor bubble is showing: subtitles move up to make room. */
  liftSubtitles?: boolean;
}

/**
 * The video surface: media elements, subtitle overlay and control bar. The
 * container is what goes fullscreen, so overlays stay visible there.
 */
export function PlayerFrame({ manifest, timelines, labels, refs, controller, overlay, onQuiz = null, quietSubtitles = false, liftSubtitles = false }: PlayerFrameProps) {
  const { video } = manifest;
  return (
    <div
      ref={refs.container}
      className="group/player relative isolate aspect-video max-h-[calc(100dvh-9rem)] w-full overflow-hidden bg-black sm:rounded-panel [&:fullscreen]:max-h-none [&:fullscreen]:rounded-none"
    >
      <video
        ref={refs.video}
        src={video.videoUrl ?? undefined}
        poster={video.posterUrl ?? undefined}
        preload="auto"
        playsInline
        muted
        className="absolute inset-0 size-full object-contain"
        aria-label={`Video: ${video.title}`}
      />
      {/* The controller sets the dub source, so another level can be swapped in without a remount. */}
      <audio ref={refs.audio} preload="auto" />
      {controller ? (
        <PlayerProvider controller={controller}>
          <PlayerChrome
            manifest={manifest}
            timelines={timelines}
            labels={labels}
            controller={controller}
            overlay={overlay}
            onQuiz={onQuiz}
            quietSubtitles={quietSubtitles}
            liftSubtitles={liftSubtitles}
          />
        </PlayerProvider>
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <LoaderCircle className="animate-spin-slow size-8 text-ink-300" aria-label="Loading player" />
        </div>
      )}
    </div>
  );
}

function PlayerChrome({
  manifest,
  timelines,
  labels,
  controller,
  overlay,
  onQuiz,
  quietSubtitles,
  liftSubtitles,
}: Omit<PlayerFrameProps, "refs" | "controller"> & { controller: PlayerController }) {
  const playing = usePlayerState(selectPlaying);
  const started = usePlayerState(selectStarted);
  const ended = usePlayerState(selectEnded);
  const buffering = usePlayerState(selectBuffering);
  const fullscreen = usePlayerState(selectFullscreen);
  const error = usePlayerState(selectError);
  const notice = usePlayerState(selectNotice);

  const [active, setActive] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const overControls = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!overControls.current) setActive(false);
    }, HIDE_AFTER_MS);
  }, []);

  /** Any activity shows the controls and restarts the idle timer. */
  const poke = useCallback(() => {
    setActive(true);
    scheduleHide();
  }, [scheduleHide]);

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  useEffect(() => {
    if (playing) scheduleHide();
  }, [playing, scheduleHide]);

  useKeyboardShortcuts(controller, poke);

  const visible = !playing || active || menuOpen || !!error;

  const lastPointerType = useRef<string>("mouse");
  const onSurfaceClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (lastPointerType.current !== "mouse") {
      // Touch: first tap reveals controls, a tap on visible controls hides them.
      if (visible && playing) {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        setActive(false);
      } else {
        poke();
      }
      return;
    }
    controller.dispatch({ type: "togglePlay" });
    poke();
  };

  return (
    <div
      // Overlays (the tutor bubble) follow the control bar through this attribute.
      data-controls={visible ? "shown" : "hidden"}
      className={cx("group/chrome absolute inset-0", !visible && "cursor-none")}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") poke();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && playing) {
          if (hideTimer.current) clearTimeout(hideTimer.current);
          hideTimer.current = setTimeout(() => setActive(false), 600);
        }
      }}
      onFocusCapture={poke}
    >
      {/* Click surface */}
      <div
        className="absolute inset-0"
        onPointerDown={(event) => {
          lastPointerType.current = event.pointerType;
        }}
        onClick={onSurfaceClick}
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) controller.dispatch({ type: "setFullscreen", fullscreen: !fullscreen });
        }}
      />

      {!(quietSubtitles && !playing) && (
        <SubtitleOverlay
          target={timelines.target}
          source={timelines.source}
          targetLang={manifest.track.language}
          sourceLang={manifest.video.sourceLanguage}
          raised={visible}
          lifted={liftSubtitles}
        />
      )}

      <ActionToast labels={labels} />

      {/* Title bar, fullscreen only */}
      {fullscreen && (
        <div
          className={cx(
            "pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-5 pt-4 pb-10 transition-opacity duration-300 ease-soft sm:px-8 sm:pt-6",
            visible ? "opacity-100" : "opacity-0",
          )}
        >
          <p className="font-display text-lg font-semibold tracking-[-0.01em] text-ink-50 sm:text-2xl">{manifest.video.title}</p>
        </div>
      )}

      {notice && (
        <p className="animate-fade-in absolute top-3 left-3 z-20 max-w-[min(26rem,calc(100%-1.5rem))] rounded-lg bg-ink-900/90 px-3 py-2 text-xs leading-snug text-ink-200 ring-1 ring-white/10 sm:top-4 sm:left-4">
          {notice}
        </p>
      )}

      {/* Centre states */}
      {!started && !error && (
        <button
          type="button"
          onClick={() => controller.dispatch({ type: "play" })}
          className="group/big absolute top-1/2 left-1/2 z-20 flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-ink-50/95 text-ink-950 shadow-2xl transition-transform duration-300 ease-soft hover:scale-105 sm:size-20"
          aria-label="Play"
        >
          <Play className="ml-1 size-7 fill-current sm:size-8" strokeWidth={1.5} />
        </button>
      )}
      {buffering && playing && !error && (
        <div className="pointer-events-none absolute top-1/2 left-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
          <LoaderCircle className="animate-spin-slow size-10 text-ink-50/90" aria-label="Buffering" />
        </div>
      )}
      {ended && !playing && !error && (
        <div className="animate-fade-in absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/60 px-6 text-center sm:gap-4">
          <p className="font-display text-lg font-semibold tracking-[-0.01em] text-ink-50 sm:text-2xl">That's the end of the video.</p>
          {onQuiz && <p className="-mt-1 hidden text-sm text-ink-300 sm:block">See what stuck with a short quiz built from the lines you found tricky.</p>}
          <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
            {onQuiz && (
              <button
                type="button"
                onClick={onQuiz}
                className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-colors duration-200 hover:bg-accent-bright sm:px-5 sm:py-2.5"
              >
                <ListChecks className="size-4" strokeWidth={2} />
                Quiz me on this video
              </button>
            )}
            <button
              type="button"
              onClick={() => controller.dispatch({ type: "play" })}
              className={cx(
                "inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors duration-200 sm:px-5 sm:py-2.5",
                onQuiz ? "bg-white/10 text-ink-50 ring-1 ring-white/15 hover:bg-white/15" : "bg-ink-50 text-ink-950 hover:bg-white",
              )}
            >
              <RotateCcw className="size-4" strokeWidth={2} />
              Watch again
            </button>
          </div>
        </div>
      )}
      {overlay}
      {error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/80 px-6 text-center">
          <p className="font-display text-xl font-semibold tracking-[-0.01em] text-ink-50">Playback problem</p>
          <p className="max-w-md text-sm text-ink-300">{error}</p>
        </div>
      )}

      {/* Control bar */}
      <div
        className={cx(
          "absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/45 to-transparent transition-opacity duration-300 ease-soft",
          visible ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onPointerEnter={() => {
          overControls.current = true;
        }}
        onPointerLeave={() => {
          overControls.current = false;
        }}
      >
        <Controls lines={timelines.lines} labels={labels} onMenuOpenChange={setMenuOpen} />
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { LoaderCircle, Play, RotateCcw } from "lucide-react";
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
}

/**
 * The video surface: media elements, subtitle overlay and control bar. The
 * container is what goes fullscreen, so overlays stay visible there.
 */
export function PlayerFrame({ manifest, timelines, labels, refs, controller }: PlayerFrameProps) {
  const { video, track } = manifest;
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
      {track.audioUrl && <audio ref={refs.audio} src={track.audioUrl} preload="auto" />}
      {controller ? (
        <PlayerProvider controller={controller}>
          <PlayerChrome manifest={manifest} timelines={timelines} labels={labels} controller={controller} />
        </PlayerProvider>
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <LoaderCircle className="animate-spin-slow size-8 text-ink-300" aria-label="Loading player" />
        </div>
      )}
    </div>
  );
}

function PlayerChrome({ manifest, timelines, labels, controller }: Omit<PlayerFrameProps, "refs" | "controller"> & { controller: PlayerController }) {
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
      className={cx("absolute inset-0", !visible && "cursor-none")}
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

      <SubtitleOverlay
        target={timelines.target}
        source={timelines.source}
        targetLang={manifest.track.language}
        sourceLang={manifest.video.sourceLanguage}
        raised={visible}
      />

      <ActionToast labels={labels} />

      {/* Title bar, fullscreen only */}
      {fullscreen && (
        <div
          className={cx(
            "pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-5 pt-4 pb-10 transition-opacity duration-300 ease-soft sm:px-8 sm:pt-6",
            visible ? "opacity-100" : "opacity-0",
          )}
        >
          <p className="font-display text-lg text-ink-50 sm:text-2xl">{manifest.video.title}</p>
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
        <div className="animate-fade-in absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/55 px-6 text-center">
          <p className="font-display text-xl text-ink-50 sm:text-2xl">That's the end of the video.</p>
          <button
            type="button"
            onClick={() => controller.dispatch({ type: "play" })}
            className="inline-flex items-center gap-2 rounded-full bg-ink-50 px-5 py-2.5 text-sm font-semibold text-ink-950 transition-colors duration-200 hover:bg-white"
          >
            <RotateCcw className="size-4" strokeWidth={2} />
            Watch again
          </button>
        </div>
      )}
      {error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/80 px-6 text-center">
          <p className="font-display text-xl text-ink-50">Playback problem</p>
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

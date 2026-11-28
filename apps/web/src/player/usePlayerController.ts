import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PLAYBACK_RATES, type CefrLevel, type PlayerAction, type PlayerSnapshot } from "@leveldub/shared";
import { PlayerController, type TrackSource } from "./PlayerController";
import type { PlayerElementRefs } from "./PlayerFrame";
import { readPref, writePref } from "../lib/storage";

export interface WatchContext {
  sessionId: string | null;
  trackId: string;
  level: CefrLevel;
}

declare global {
  interface Window {
    /** Programmatic player access while a video is open (automation, debugging). */
    leveldub?: {
      dispatch: (action: PlayerAction) => void;
      getSnapshot: () => PlayerSnapshot;
      /** Which learning session and track this page is on. */
      getContext: () => WatchContext;
    };
  }
}

interface StoredPrefs {
  volume: number;
  muted: boolean;
  rate: number;
  subtitles: { target: boolean; source: boolean };
}

const PREFS_KEY = "player";

function isStoredPrefs(value: unknown): value is StoredPrefs {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<StoredPrefs>;
  return (
    typeof v.volume === "number" &&
    typeof v.muted === "boolean" &&
    typeof v.rate === "number" &&
    // Voice commands can set any speed in range, not only the menu's presets.
    v.rate >= Math.min(...PLAYBACK_RATES) &&
    v.rate <= Math.max(...PLAYBACK_RATES) &&
    typeof v.subtitles === "object" &&
    v.subtitles !== null &&
    typeof v.subtitles.target === "boolean" &&
    typeof v.subtitles.source === "boolean"
  );
}

/**
 * Creates the PlayerController once the media elements exist, persists
 * viewer preferences, exposes `window.leveldub`, and destroys everything on
 * unmount.
 *
 * `initialTrack` is read only when the controller is created; later track
 * switches go through `controller.loadTrack()` so the video never reloads.
 */
export function usePlayerController(
  refs: PlayerElementRefs,
  initialTrack: TrackSource,
  durationHint: number,
  getContext: () => WatchContext,
): PlayerController | null {
  const [controller, setController] = useState<PlayerController | null>(null);
  const initialRef = useRef(initialTrack);
  const contextRef = useRef(getContext);
  contextRef.current = getContext;

  useLayoutEffect(() => {
    const video = refs.video.current;
    const container = refs.container.current;
    if (!video || !container) return;
    const prefs = readPref(PREFS_KEY, isStoredPrefs);
    const instance = new PlayerController({
      video,
      audio: refs.audio.current,
      container,
      lines: initialRef.current.lines,
      audioUrl: initialRef.current.audioUrl,
      durationHint,
      initial: prefs ?? undefined,
    });
    setController(instance);
    return () => {
      instance.destroy();
      setController(null);
    };
  }, [refs, durationHint]);

  // Persist preferences when one of them changes (not on every time tick).
  useEffect(() => {
    if (!controller) return;
    let prev = controller.getState();
    return controller.subscribe((s) => {
      // A slow replay's temporary speed is not a preference.
      const rateChanged = s.rate !== prev.rate && !s.temporaryRate && !prev.temporaryRate;
      const changed = s.volume !== prev.volume || s.muted !== prev.muted || rateChanged || s.subtitles !== prev.subtitles;
      prev = s;
      if (s.temporaryRate) return;
      if (changed) {
        const prefs: StoredPrefs = { volume: s.volume, muted: s.muted, rate: s.rate, subtitles: s.subtitles };
        writePref(PREFS_KEY, prefs);
      }
    });
  }, [controller]);

  // Programmatic access for automation and future voice control.
  useEffect(() => {
    if (!controller) return;
    const bridge = {
      dispatch: (action: PlayerAction) => controller.dispatch(action),
      getSnapshot: controller.getSnapshot,
      getContext: () => contextRef.current(),
    };
    window.leveldub = bridge;
    return () => {
      if (window.leveldub === bridge) delete window.leveldub;
    };
  }, [controller]);

  return controller;
}

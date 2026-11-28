import { useEffect, useLayoutEffect, useState } from "react";
import { PLAYBACK_RATES, type PlayerAction, type PlayerSnapshot } from "@leveldub/shared";
import { PlayerController } from "./PlayerController";
import type { PlayerElementRefs } from "./PlayerFrame";
import type { PlayerLine, TimelineIndex } from "./timeline";
import { readPref, writePref } from "../lib/storage";

declare global {
  interface Window {
    /** Programmatic player access while a video is open (future voice control). */
    leveldub?: {
      dispatch: (action: PlayerAction) => void;
      getSnapshot: () => PlayerSnapshot;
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
    (PLAYBACK_RATES as readonly number[]).includes(v.rate) &&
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
 */
export function usePlayerController(
  refs: PlayerElementRefs,
  lines: TimelineIndex<PlayerLine>,
  durationHint: number,
): PlayerController | null {
  const [controller, setController] = useState<PlayerController | null>(null);

  useLayoutEffect(() => {
    const video = refs.video.current;
    const container = refs.container.current;
    if (!video || !container) return;
    const prefs = readPref(PREFS_KEY, isStoredPrefs);
    const instance = new PlayerController({
      video,
      audio: refs.audio.current,
      container,
      lines,
      durationHint,
      initial: prefs ?? undefined,
    });
    setController(instance);
    return () => {
      instance.destroy();
      setController(null);
    };
  }, [refs, lines, durationHint]);

  // Persist preferences when one of them changes (not on every time tick).
  useEffect(() => {
    if (!controller) return;
    let prev = controller.getState();
    return controller.subscribe((s) => {
      const changed =
        s.volume !== prev.volume || s.muted !== prev.muted || s.rate !== prev.rate || s.subtitles !== prev.subtitles;
      prev = s;
      if (changed) {
        const prefs: StoredPrefs = { volume: s.volume, muted: s.muted, rate: s.rate, subtitles: s.subtitles };
        writePref(PREFS_KEY, prefs);
      }
    });
  }, [controller]);

  // Programmatic access for automation and future voice control.
  useEffect(() => {
    if (!controller) return;
    const bridge = { dispatch: controller.dispatch, getSnapshot: controller.getSnapshot };
    window.leveldub = bridge;
    return () => {
      if (window.leveldub === bridge) delete window.leveldub;
    };
  }, [controller]);

  return controller;
}

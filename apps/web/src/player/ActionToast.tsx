import { useEffect, useRef, useState } from "react";
import type { PlayerAction } from "@leveldub/shared";
import type { LanguageLabels } from "./Controls";
import { usePlayer } from "./context";
import type { PlayerState } from "./PlayerController";

/**
 * Brief centred confirmation for actions that have no visible on-screen
 * change (keyboard or voice), e.g. "+5 s" or "English subtitles off".
 */
export function ActionToast({ labels }: { labels: LanguageLabels }) {
  const controller = usePlayer();
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counter = useRef(0);

  useEffect(() => {
    const unsubscribe = controller.onEvent((event) => {
      if (event.type !== "action") return;
      // Read the state after the action has been applied.
      queueMicrotask(() => {
        const text = describe(event.action, controller.getState(), labels);
        if (!text) return;
        counter.current += 1;
        setToast({ id: counter.current, text });
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setToast(null), 1100);
      });
    });
    return () => {
      unsubscribe();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [controller, labels]);

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[18%] z-20 flex justify-center" aria-live="polite">
      {toast && (
        <span
          key={toast.id}
          className="animate-rise-in rounded-full bg-ink-950/80 px-4 py-1.5 text-sm font-semibold text-ink-50 ring-1 ring-white/10 backdrop-blur-sm"
        >
          {toast.text}
        </span>
      )}
    </div>
  );
}

function describe(action: PlayerAction, state: PlayerState, labels: LanguageLabels): string | null {
  switch (action.type) {
    case "seekBy":
      return `${action.seconds > 0 ? "+" : "−"}${Math.abs(action.seconds)} s`;
    case "setRate":
      return state.rate === 1 ? "Normal speed" : `Speed ${state.rate}×`;
    case "setMuted":
      return state.muted ? "Muted" : "Sound on";
    case "setAudioMode":
      return state.audioMode === "dubbed" ? `${labels.targetName} audio` : `Original audio (${labels.sourceName})`;
    case "toggleSubtitle":
    case "setSubtitleVisible": {
      const name = action.slot === "target" ? labels.targetEnglishName : labels.sourceName;
      return `${name} subtitles ${state.subtitles[action.slot] ? "on" : "off"}`;
    }
    case "replaySegment":
      return "Replaying line";
    case "previousSegment":
      return "Previous line";
    case "nextSegment":
      return "Next line";
    default:
      return null;
  }
}

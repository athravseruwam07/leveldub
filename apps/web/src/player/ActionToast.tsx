import { useEffect, useRef, useState } from "react";
import type { PlayerAction } from "@leveldub/shared";
import type { LanguageLabels } from "./Controls";
import { usePlayer } from "./context";
import type { PlayerState } from "./PlayerController";

interface Toast {
  id: number;
  text: string;
  /** Small badge before the text, e.g. "VoiceOS". */
  mark: string | null;
}

const DEFAULT_MS = 1100;
/** Spoken commands and messages get a little longer on screen. */
const LABEL_MS = 1800;

/**
 * Brief centred confirmation for actions that have no visible on-screen
 * change (keyboard or voice), e.g. "+5 s" or "English subtitles off", and
 * for messages flashed by other features ("Now at A2 · Elementary").
 */
export function ActionToast({ labels }: { labels: LanguageLabels }) {
  const controller = usePlayer();
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counter = useRef(0);

  useEffect(() => {
    const show = (text: string, mark: string | null, ms: number) => {
      counter.current += 1;
      setToast({ id: counter.current, text, mark });
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setToast(null), ms);
    };
    const unsubscribe = controller.onEvent((event) => {
      if (event.type === "flash") {
        show(event.text, event.options.mark ?? null, event.options.durationMs ?? Math.max(LABEL_MS, event.text.length * 55));
        return;
      }
      if (event.type !== "action") return;
      const mark = event.meta?.source === "voiceos" ? "VoiceOS" : null;
      const label = event.meta?.label;
      if (label) {
        show(label, mark, LABEL_MS);
        return;
      }
      // Read the state after the action has been applied.
      queueMicrotask(() => {
        const text = describe(event.action, controller.getState(), labels);
        if (text) show(text, mark, mark ? LABEL_MS : DEFAULT_MS);
      });
    });
    return () => {
      unsubscribe();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [controller, labels]);

  return (
    <div className="pointer-events-none absolute inset-x-0 top-[18%] z-30 flex justify-center px-4" aria-live="polite">
      {toast && (
        <span
          key={toast.id}
          className="animate-rise-in inline-flex max-w-[min(34rem,100%)] items-center gap-2 rounded-[1rem] bg-ink-950/80 py-1.5 pr-4 pl-4 text-sm leading-snug font-semibold text-ink-50 ring-1 ring-white/10 backdrop-blur-sm data-[mark]:pl-1.5"
          data-mark={toast.mark ? "" : undefined}
        >
          {toast.mark && (
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold tracking-wider text-ink-200 uppercase">
              {toast.mark}
            </span>
          )}
          <span className="min-w-0 text-balance">{toast.text}</span>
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
      return action.rate !== undefined && action.rate < 1 ? "Replaying line slower" : "Replaying line";
    case "previousSegment":
      return "Previous line";
    case "nextSegment":
      return "Next line";
    default:
      return null;
  }
}

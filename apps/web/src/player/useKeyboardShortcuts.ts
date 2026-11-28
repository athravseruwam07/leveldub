import { useEffect } from "react";
import type { PlayerAction } from "@leveldub/shared";
import type { PlayerController } from "./PlayerController";

/** Shortcut table: every key maps to a PlayerAction, never to UI logic. */
function actionFor(event: KeyboardEvent, controller: PlayerController): PlayerAction | null {
  const state = controller.getState();
  const key = event.key;
  if (event.shiftKey && key === "ArrowLeft") return { type: "previousSegment" };
  if (event.shiftKey && key === "ArrowRight") return { type: "nextSegment" };
  switch (key) {
    case " ":
    case "k":
    case "K":
      return { type: "togglePlay" };
    case "ArrowLeft":
      return { type: "seekBy", seconds: -5 };
    case "ArrowRight":
      return { type: "seekBy", seconds: 5 };
    case "j":
    case "J":
      return { type: "seekBy", seconds: -10 };
    case "l":
    case "L":
      return { type: "seekBy", seconds: 10 };
    case "r":
    case "R":
      return { type: "replaySegment" };
    case "m":
    case "M":
      return { type: "setMuted", muted: !state.muted };
    case "f":
    case "F":
      return { type: "setFullscreen", fullscreen: !state.fullscreen };
    case "s":
    case "S":
      return { type: "toggleSubtitle", slot: "target" };
    case "e":
    case "E":
      return { type: "toggleSubtitle", slot: "source" };
    case "a":
    case "A":
      return state.dubAvailable ? { type: "setAudioMode", mode: state.audioMode === "dubbed" ? "original" : "dubbed" } : null;
    case "Escape":
      // Native fullscreen exits by itself; this covers the CSS fallback.
      return state.fullscreen ? { type: "setFullscreen", fullscreen: false } : null;
    default:
      return null;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return true;
  // Open menus handle their own arrow keys.
  return target.closest("[data-keyboard-local]") !== null;
}

/** Global player shortcuts while the player is mounted. */
export function useKeyboardShortcuts(controller: PlayerController | null, onActivity?: () => void): void {
  useEffect(() => {
    if (!controller) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const action = actionFor(event, controller);
      if (!action) return;
      event.preventDefault();
      if (event.repeat && action.type !== "seekBy") return;
      controller.dispatch(action);
      onActivity?.();
    };
    // Space on a focused button would also "click" it on keyup; the
    // shortcut already handled it.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " " && !isTypingTarget(event.target) && event.target instanceof HTMLButtonElement) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [controller, onActivity]);
}

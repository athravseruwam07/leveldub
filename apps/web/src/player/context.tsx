import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { PlayerController, PlayerState } from "./PlayerController";

const PlayerContext = createContext<PlayerController | null>(null);

export function PlayerProvider({ controller, children }: { controller: PlayerController; children: ReactNode }) {
  return <PlayerContext.Provider value={controller}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerController {
  const controller = useContext(PlayerContext);
  if (!controller) throw new Error("usePlayer must be used inside <PlayerProvider>");
  return controller;
}

/**
 * Subscribes to one slice of player state. Components re-render only when
 * the selected value changes, so per-frame time updates stay cheap. The
 * selector must return a primitive or a stable reference.
 */
export function usePlayerState<T>(selector: (state: PlayerState) => T): T {
  const controller = usePlayer();
  const getSnapshot = useCallback(() => selector(controller.getState()), [controller, selector]);
  return useSyncExternalStore(controller.subscribe, getSnapshot, getSnapshot);
}

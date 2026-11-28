/**
 * Live hub: the open players. Each watch page holds an SSE stream for its
 * learning session and reports its state every couple of seconds, so voice
 * commands (VoiceOS) and the tutor can act on "the video I'm watching now".
 */
import type { LiveCommand, PlayerSnapshot, PlayerStateReport } from "@leveldub/shared";
import type { ServerResponse } from "node:http";
import { nanoid } from "nanoid";
import { createLogger } from "../logger.js";

const logger = createLogger("live");

interface LivePlayer {
  sessionId: string;
  trackId: string | null;
  snapshot: PlayerSnapshot | null;
  visible: boolean;
  lastSeen: number;
  clients: Set<ServerResponse>;
}

const players = new Map<string, LivePlayer>();
const STALE_MS = 90_000;

function entry(sessionId: string): LivePlayer {
  let p = players.get(sessionId);
  if (!p) {
    p = { sessionId, trackId: null, snapshot: null, visible: true, lastSeen: 0, clients: new Set() };
    players.set(sessionId, p);
  }
  return p;
}

export const liveHub = {
  attach(sessionId: string, res: ServerResponse) {
    const p = entry(sessionId);
    p.clients.add(res);
    p.lastSeen = Date.now();
    logger.debug("Player connected", { sessionId, clients: p.clients.size });
    return () => {
      p.clients.delete(res);
      logger.debug("Player disconnected", { sessionId, clients: p.clients.size });
    };
  },

  report(sessionId: string, r: PlayerStateReport) {
    const p = entry(sessionId);
    p.trackId = r.trackId;
    p.snapshot = r.snapshot;
    p.visible = r.visible;
    p.lastSeen = Date.now();
  },

  get(sessionId: string) {
    return players.get(sessionId) ?? null;
  },

  /**
   * The player the user is most likely talking about: connected, recently
   * seen, preferring a visible tab, then a playing one, then the most recent.
   */
  current(): LivePlayer | null {
    const now = Date.now();
    const live = [...players.values()].filter((p) => p.clients.size > 0 && now - p.lastSeen < STALE_MS && p.trackId);
    live.sort(
      (a, b) =>
        Number(b.visible) - Number(a.visible) ||
        Number(!!b.snapshot?.playing) - Number(!!a.snapshot?.playing) ||
        b.lastSeen - a.lastSeen,
    );
    return live[0] ?? null;
  },

  /** Push a command to a session's open player(s); true if anyone received it. */
  send(sessionId: string, command: LiveCommand): boolean {
    const p = players.get(sessionId);
    if (!p || !p.clients.size) return false;
    const frame = `data: ${JSON.stringify(command)}\n\n`;
    for (const res of p.clients) res.write(frame);
    return true;
  },

  newId() {
    return `cmd_${nanoid(10)}`;
  },
};

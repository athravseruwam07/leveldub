/**
 * The live link between an open watch page and the server.
 *
 *  - Downstream: an SSE stream of `LiveCommand`s (voice commands from
 *    VoiceOS, tutor answer cards, difficulty changes), read with `fetch` so
 *    the server's `: ping` comments are visible: a stream that goes silent
 *    (e.g. a proxy holding a dead connection open after a server restart)
 *    is replaced. Reconnects with jittered exponential backoff and drops
 *    duplicate frames.
 *  - Upstream: `PlayerStateReport` heartbeats, every 2 s while playing,
 *    every 10 s while paused (so voice commands still find the player), and
 *    immediately after play/pause, seeks, speed or track changes and tab
 *    visibility changes.
 *
 * Failures are silent: the player keeps working without the live link.
 */
import type { LiveCommand, PlayerStateReport } from "@leveldub/shared";
import { api, routes } from "../api/client";
import type { PlayerController, PlayerState } from "../player/PlayerController";

export type LiveStatus = "connecting" | "live" | "reconnecting";

export interface LiveChannelOptions {
  sessionId: string;
  controller: PlayerController;
  /** The track currently loaded (changes after a difficulty switch). */
  getTrackId: () => string;
  onCommand: (command: LiveCommand) => void;
  onStatus?: (status: LiveStatus) => void;
}

const PLAYING_REPORT_MS = 2000;
const PAUSED_REPORT_MS = 10_000;
/** Coalesces bursts of changes (e.g. seek + play) into one report. */
const CHANGE_DEBOUNCE_MS = 120;
const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30_000;
/** The server pings every 15 s; this long without a byte means the stream is dead. */
const SILENCE_MS = 45_000;
const SEEN_LIMIT = 300;

const COMMAND_TYPES = new Set<LiveCommand["type"]>(["action", "tutor_thinking", "tutor_answer", "tutor_failed", "difficulty"]);

export function isLiveCommand(value: unknown): value is LiveCommand {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { type?: unknown; id?: unknown };
  return typeof v.type === "string" && COMMAND_TYPES.has(v.type as LiveCommand["type"]) && typeof v.id === "string";
}

export class LiveChannel {
  private readonly opts: LiveChannelOptions;
  private stream: AbortController | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  /** `type:id` of commands already handled; a tutor's thinking and answer share an id. */
  private readonly seen = new Set<string>();

  private lastReportAt = 0;
  private reportInFlight = false;
  private reportAgain = false;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly tick: ReturnType<typeof setInterval>;
  private prev: PlayerState;
  private readonly cleanups: Array<() => void> = [];
  private destroyed = false;

  constructor(opts: LiveChannelOptions) {
    this.opts = opts;
    const { controller } = opts;
    this.prev = controller.getState();

    this.cleanups.push(
      controller.subscribe((state) => {
        const prev = this.prev;
        this.prev = state;
        if (
          state.playing !== prev.playing ||
          state.rate !== prev.rate ||
          state.audioMode !== prev.audioMode ||
          state.ended !== prev.ended
        ) {
          this.reportSoon();
        }
      }),
    );
    this.cleanups.push(
      controller.onEvent((event) => {
        if (event.type === "seek" || event.type === "trackLoaded") this.reportSoon();
      }),
    );

    const onVisibility = () => {
      this.report();
      // Come back from a long backoff as soon as the viewer returns.
      if (document.visibilityState === "visible" && this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.connect();
      }
    };
    const onPageHide = () => this.reportWithBeacon();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    this.cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));
    this.cleanups.push(() => window.removeEventListener("pagehide", onPageHide));

    this.tick = setInterval(() => {
      const interval = controller.getState().playing ? PLAYING_REPORT_MS : PAUSED_REPORT_MS;
      if (Date.now() - this.lastReportAt >= interval - 250) this.report();
    }, 500);

    this.connect();
    this.report();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    clearInterval(this.tick);
    if (this.changeTimer) clearTimeout(this.changeTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.watchdog) clearTimeout(this.watchdog);
    this.stream?.abort();
    this.stream = null;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    // Leaving the page in-app: tell the server this player is going away.
    this.reportWithBeacon();
  }

  // ── Commands (server → player) ───────────────────────────────────────

  private connect(): void {
    if (this.destroyed) return;
    this.stream?.abort();
    const stream = new AbortController();
    this.stream = stream;
    this.opts.onStatus?.(this.attempt === 0 ? "connecting" : "reconnecting");
    void this.read(stream).then(() => {
      // Ended by itself, failed, or replaced by the watchdog: try again.
      // (Destroyed or superseded connections are not retried.)
      if (this.destroyed || this.stream !== stream) return;
      this.stream = null;
      if (this.watchdog) clearTimeout(this.watchdog);
      this.scheduleReconnect();
    });
  }

  /** Reads one connection until it ends, fails or is aborted. */
  private async read(stream: AbortController): Promise<void> {
    let response: Response;
    // Also covers a request that never gets a response.
    this.armWatchdog(stream);
    try {
      response = await fetch(routes.liveStream(this.opts.sessionId), {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        signal: stream.signal,
      });
    } catch {
      return;
    }
    if (!response.ok || !response.body) {
      // 404: this server has no live channel (yet); keep trying, slowly.
      if (response.status === 404) this.attempt = Math.max(this.attempt, 4);
      void response.body?.cancel().catch(() => undefined);
      return;
    }
    this.attempt = 0;
    this.opts.onStatus?.("live");
    // The server learns which track and state this stream belongs to.
    this.report();

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let data: string[] = [];
    this.armWatchdog(stream);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        this.armWatchdog(stream);
        buffer += value;
        let index: number;
        while ((index = buffer.search(/\r\n|\r|\n/)) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + (buffer.startsWith("\r\n", index) ? 2 : 1));
          if (line === "") {
            if (data.length > 0) this.onFrame(data.join("\n"));
            data = [];
          } else if (line.startsWith("data:")) {
            data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
          }
          // Comments (": ping"), event names and ids carry nothing we need.
        }
      }
    } catch {
      // Aborted or the connection dropped.
    } finally {
      reader.releaseLock();
    }
  }

  /** Replaces a stream that has gone silent for too long. */
  private armWatchdog(stream: AbortController): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (this.stream === stream) stream.abort();
    }, SILENCE_MS);
  }

  private onFrame(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return; // Malformed frame: ignore.
    }
    if (!isLiveCommand(parsed)) return;
    const key = `${parsed.type}:${parsed.id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    if (this.seen.size > SEEN_LIMIT) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    try {
      this.opts.onCommand(parsed);
    } catch {
      // A bad command must not break the stream.
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer) return;
    this.opts.onStatus?.("reconnecting");
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** this.attempt);
    const delay = base * (0.75 + Math.random() * 0.5);
    this.attempt = Math.min(this.attempt + 1, 10);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  // ── State reports (player → server) ──────────────────────────────────

  private buildReport(visible = document.visibilityState === "visible"): PlayerStateReport {
    return { trackId: this.opts.getTrackId(), snapshot: this.opts.controller.getSnapshot(), visible };
  }

  private reportSoon(): void {
    if (this.destroyed) return;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.report();
    }, CHANGE_DEBOUNCE_MS);
  }

  private report(): void {
    if (this.destroyed) return;
    if (this.reportInFlight) {
      this.reportAgain = true;
      return;
    }
    this.reportInFlight = true;
    this.lastReportAt = Date.now();
    api
      .reportPlayerState(this.opts.sessionId, this.buildReport())
      .catch(() => undefined)
      .finally(() => {
        this.reportInFlight = false;
        if (this.reportAgain) {
          this.reportAgain = false;
          this.report();
        }
      });
  }

  /** Last report as the page goes away; marks the player as not visible. */
  private reportWithBeacon(): void {
    const body = JSON.stringify(this.buildReport(false));
    let sent = false;
    try {
      sent =
        typeof navigator.sendBeacon === "function" &&
        navigator.sendBeacon(routes.liveState(this.opts.sessionId), new Blob([body], { type: "application/json" }));
    } catch {
      sent = false;
    }
    if (!sent) {
      void api.reportPlayerState(this.opts.sessionId, this.buildReport(false), { keepalive: true }).catch(() => undefined);
    }
  }
}

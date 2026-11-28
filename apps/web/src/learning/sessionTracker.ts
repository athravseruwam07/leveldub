/**
 * Records learning interactions for one viewing session.
 *
 * It observes the player controller (state changes and semantic events),
 * never UI components, so playback triggered by keyboard, buttons or voice
 * is captured identically. Events are batched and flushed every few
 * seconds and on page hide. Any failure here is swallowed: analytics must
 * never interrupt playback.
 */
import type { LearningEventType, LearningSession, RecordEventsRequest } from "@leveldub/shared";
import { api, routes } from "../api/client";
import type { PlayerController, PlayerEvent, PlayerState } from "../player/PlayerController";

type QueuedEvent = RecordEventsRequest["events"][number];

const FLUSH_INTERVAL_MS = 5000;
const MAX_QUEUE = 500;
const MAX_BATCH = 100;

export interface SessionTrackerOptions {
  trackId: string;
  controller: PlayerController;
  /** Called once the server has created the learning session. */
  onSession?: (session: LearningSession) => void;
}

export class SessionTracker {
  private readonly controller: PlayerController;
  private session: LearningSession | null = null;
  private sessionFailed = false;
  private queue: QueuedEvent[] = [];
  private inFlight = false;
  private prev: PlayerState;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly unsubscribers: Array<() => void> = [];
  private destroyed = false;

  constructor({ trackId, controller, onSession }: SessionTrackerOptions) {
    this.controller = controller;
    this.prev = controller.getState();

    this.unsubscribers.push(controller.subscribe((state) => this.onState(state)));
    this.unsubscribers.push(controller.onEvent((event) => this.onEvent(event)));

    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    const onPageHide = () => this.flushWithBeacon();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") this.flushWithBeacon();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    this.unsubscribers.push(() => window.removeEventListener("pagehide", onPageHide));
    this.unsubscribers.push(() => document.removeEventListener("visibilitychange", onVisibility));

    api
      .createSession(trackId)
      .then((session) => {
        if (this.destroyed) {
          this.session = session;
          this.flushWithBeacon();
          return;
        }
        this.session = session;
        onSession?.(session);
        void this.flush();
      })
      .catch(() => {
        // No session, no tracking. Playback carries on.
        this.sessionFailed = true;
        this.queue = [];
      });
  }

  get sessionId(): string | null {
    return this.session?.id ?? null;
  }

  /**
   * Records an event the controller can't observe (e.g. a recommendation
   * being shown). Uses the current playback position and line.
   */
  track(type: LearningEventType, payload?: Record<string, unknown>): void {
    const state = this.controller.getState();
    this.record(type, state.currentTime, payload);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    clearInterval(this.timer);
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    // In-app navigation: the page stays alive, so a keepalive fetch is fine.
    if (this.session && this.queue.length > 0) {
      const events = this.queue.splice(0, MAX_BATCH);
      void api.recordEvents(this.session.id, { events }, { keepalive: true }).catch(() => undefined);
    }
  }

  // ── Observation ──────────────────────────────────────────────────────

  private onState(state: PlayerState): void {
    const prev = this.prev;
    this.prev = state;

    if (state.playing !== prev.playing) {
      if (state.playing) this.record("play", state.currentTime);
      else if (state.ended) this.record("video_completed", state.currentTime);
      else this.record("pause", state.currentTime);
    } else if (state.ended && !prev.ended) {
      this.record("video_completed", state.currentTime);
    }
    // A slow replay's temporary speed is recorded with the replay, not as a speed change.
    if (state.rate !== prev.rate && !state.temporaryRate && !prev.temporaryRate) {
      this.record("rate_changed", state.currentTime, { rate: state.rate });
    }
    if (state.audioMode !== prev.audioMode) this.record("audio_mode_changed", state.currentTime, { mode: state.audioMode });
    for (const slot of ["target", "source"] as const) {
      if (state.subtitles[slot] !== prev.subtitles[slot]) {
        this.record("subtitles_toggled", state.currentTime, { slot, visible: state.subtitles[slot] });
      }
    }
  }

  private onEvent(event: PlayerEvent): void {
    if (event.type === "seek") {
      if (Math.abs(event.to - event.from) < 0.25) return;
      this.record("seek", event.to, { from: round(event.from), to: round(event.to) }, event.segmentId);
    } else if (event.type === "segmentReplayed") {
      const payload = event.rate !== undefined ? { rate: event.rate } : {};
      this.record("segment_replayed", this.controller.getState().currentTime, payload, event.segmentId);
    }
  }

  private record(
    type: LearningEventType,
    videoTimeSec: number,
    payload?: Record<string, unknown>,
    segmentId: string | null = this.controller.getState().activeSegmentId,
  ): void {
    if (this.destroyed || this.sessionFailed) return;
    this.queue.push({
      type,
      videoTimeSec: round(videoTimeSec),
      segmentId,
      ...(payload && Object.keys(payload).length > 0 ? { payload } : {}),
      at: new Date().toISOString(),
    });
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
  }

  // ── Delivery ─────────────────────────────────────────────────────────

  private async flush(): Promise<void> {
    const session = this.session;
    if (!session || this.inFlight || this.queue.length === 0) return;
    const events = this.queue.splice(0, MAX_BATCH);
    this.inFlight = true;
    try {
      await api.recordEvents(session.id, { events });
    } catch {
      // Put them back for the next attempt (bounded by MAX_QUEUE).
      this.queue = [...events, ...this.queue].slice(-MAX_QUEUE);
    } finally {
      this.inFlight = false;
    }
  }

  private flushWithBeacon(): void {
    const session = this.session;
    if (!session || this.queue.length === 0) return;
    const events = this.queue.splice(0, MAX_BATCH);
    const body: RecordEventsRequest = { events };
    const blob = new Blob([JSON.stringify(body)], { type: "application/json" });
    let sent = false;
    try {
      sent = typeof navigator.sendBeacon === "function" && navigator.sendBeacon(routes.sessionEvents(session.id), blob);
    } catch {
      sent = false;
    }
    if (!sent) {
      void api.recordEvents(session.id, body, { keepalive: true }).catch(() => undefined);
    }
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

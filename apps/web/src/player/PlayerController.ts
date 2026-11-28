/**
 * Framework-agnostic player. Owns the <video> and <audio> elements and is
 * driven exclusively by `PlayerAction`s, so on-screen controls, keyboard
 * shortcuts and (later) voice commands share one code path.
 *
 *   controller.dispatch({ type: "replaySegment" })
 *   controller.subscribe((snapshot) => …)
 */
import {
  PLAYBACK_RATES,
  type AudioMode,
  type CommandSource,
  type PlayerAction,
  type PlayerSnapshot,
  type SubtitleLanguageSlot,
} from "@leveldub/shared";
import { MediaSync } from "./sync";
import type { PlayerLine, TimelineIndex } from "./timeline";
import { exitFullscreen, fullscreenElement, isFullscreenSupported, onFullscreenChange, requestFullscreen } from "./fullscreen";

/** Everything the UI renders: the shared snapshot plus view-only details. */
export interface PlayerState extends PlayerSnapshot {
  /** Waiting for data on the audible pipeline. */
  buffering: boolean;
  /** Buffered ranges of the video, in seconds. */
  buffered: ReadonlyArray<readonly [number, number]>;
  /** Playback has reached the end. */
  ended: boolean;
  /** Has playback ever started. */
  started: boolean;
  /** The dubbed track exists and can be selected. */
  dubAvailable: boolean;
  /** Fatal media error, safe to display. */
  error: string | null;
  /** Non-fatal problem worth telling the viewer about. */
  notice: string | null;
  /** The rate is a temporary slow replay of one line and will be restored. */
  temporaryRate: boolean;
}

/** Where an action came from, for confirmations (e.g. a voice command's label). */
export interface ActionMeta {
  source?: CommandSource;
  /** Short confirmation to flash instead of the default description. */
  label?: string | null;
}

export interface FlashOptions {
  /** Small badge before the text, e.g. "VoiceOS". */
  mark?: string;
  durationMs?: number;
}

/** Semantic events beyond state changes, for analytics and future features. */
export type PlayerEvent =
  | { type: "action"; action: PlayerAction; meta?: ActionMeta }
  | { type: "seek"; from: number; to: number; segmentId: string | null }
  | { type: "segmentReplayed"; segmentId: string; rate?: number }
  /** A message to confirm something that happened outside the controls. */
  | { type: "flash"; text: string; options: FlashOptions }
  /** Another track of the same video was loaded. */
  | { type: "trackLoaded" };

export interface TrackSource {
  lines: TimelineIndex<PlayerLine>;
  /** Dubbed audio for the track, or null when it has none. */
  audioUrl: string | null;
}

export interface PlayerControllerOptions {
  video: HTMLVideoElement;
  audio: HTMLAudioElement | null;
  /** Element put into fullscreen, so overlays stay visible. */
  container: HTMLElement;
  lines: TimelineIndex<PlayerLine>;
  /** Dubbed audio for the initial track (played through `audio`). */
  audioUrl: string | null;
  durationHint?: number;
  initial?: Partial<Pick<PlayerSnapshot, "rate" | "volume" | "muted" | "audioMode" | "subtitles">>;
}

type Listener = (state: PlayerState) => void;
type EventListener = (event: PlayerEvent) => void;

const PSEUDO_FULLSCREEN_CLASS = "player-pseudo-fullscreen";
const MIN_RATE = Math.min(...PLAYBACK_RATES);
const MAX_RATE = Math.max(...PLAYBACK_RATES);
/** Lead-in before a line starts when jumping to it, in seconds. */
const LINE_LEAD_IN = 0.05;
/** How far into a line "previous" still means "restart this line". */
const PREVIOUS_RESTART_WINDOW = 1.5;

/** Actions that move the playhead (and so end a slow replay). */
const SEEKING_ACTIONS = new Set<PlayerAction["type"]>(["seek", "seekBy", "seekToSegment", "previousSegment", "nextSegment"]);

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export class PlayerController {
  private readonly video: HTMLVideoElement;
  private readonly container: HTMLElement;
  private lines: TimelineIndex<PlayerLine>;
  /** Active slow replay: restore `restoreRate` once the playhead passes `lineEnd`. */
  private slowReplay: { lineEnd: number; restoreRate: number } | null = null;
  private readonly sync: MediaSync;
  private state: PlayerState;
  private readonly listeners = new Set<Listener>();
  private readonly eventListeners = new Set<EventListener>();
  private readonly cleanups: Array<() => void> = [];
  private pseudoFullscreen = false;
  private destroyed = false;

  constructor(opts: PlayerControllerOptions) {
    this.video = opts.video;
    this.container = opts.container;
    this.lines = opts.lines;

    const initial = opts.initial ?? {};
    const dubAvailable = opts.audio !== null && opts.audioUrl !== null;
    const audioMode: AudioMode = dubAvailable ? (initial.audioMode ?? "dubbed") : "original";
    const rate = initial.rate !== undefined ? clamp(initial.rate, MIN_RATE, MAX_RATE) : 1;
    const volume = clamp(initial.volume ?? 1, 0, 1);
    const muted = initial.muted ?? false;

    this.state = {
      currentTime: 0,
      duration: opts.durationHint ?? 0,
      playing: false,
      rate,
      volume,
      muted,
      audioMode,
      subtitles: { target: initial.subtitles?.target ?? true, source: initial.subtitles?.source ?? true },
      fullscreen: false,
      activeSegmentId: null,
      buffering: false,
      buffered: [],
      ended: false,
      started: false,
      dubAvailable,
      error: null,
      notice: null,
      temporaryRate: false,
    };

    this.sync = new MediaSync({
      video: opts.video,
      audio: opts.audio,
      audioUrl: opts.audioUrl,
      mode: audioMode,
      onTick: (time) => this.updateTime(time),
      onIntentChange: (playing) =>
        this.set({ playing, started: this.state.started || playing, ended: playing ? false : this.video.ended }),
      onBufferingChange: (buffering) => this.set({ buffering }),
    });
    this.sync.setRate(rate);
    this.sync.setVolume(volume, muted);

    this.bindElements(opts.audio);
  }

  // ── Public API ───────────────────────────────────────────────────────

  dispatch = (action: PlayerAction, meta?: ActionMeta): void => {
    if (this.destroyed || !action || typeof action !== "object") return;
    this.emit({ type: "action", action, ...(meta ? { meta } : {}) });
    // Any other navigation ends a slow replay; choosing a speed replaces it.
    if (SEEKING_ACTIONS.has(action.type)) this.endSlowReplay();
    else if (action.type === "setRate") this.slowReplay = null;
    switch (action.type) {
      case "play":
        this.sync.play();
        break;
      case "pause":
        this.sync.pause();
        break;
      case "togglePlay":
        if (this.state.playing) this.sync.pause();
        else this.sync.play();
        break;
      case "seek":
        if (Number.isFinite(action.time)) this.seekTo(action.time);
        break;
      case "seekBy":
        if (Number.isFinite(action.seconds)) this.seekTo(this.video.currentTime + action.seconds);
        break;
      case "setRate":
        if (Number.isFinite(action.rate)) this.applyRate(clamp(action.rate, MIN_RATE, MAX_RATE));
        break;
      case "setVolume":
        if (Number.isFinite(action.volume)) {
          const volume = clamp(action.volume, 0, 1);
          const muted = volume === 0 ? this.state.muted : false;
          this.sync.setVolume(volume, muted);
          this.set({ volume, muted });
        }
        break;
      case "setMuted": {
        const muted = Boolean(action.muted);
        // Unmuting at zero volume would still be silent.
        const volume = !muted && this.state.volume === 0 ? 0.6 : this.state.volume;
        this.sync.setVolume(volume, muted);
        this.set({ muted, volume });
        break;
      }
      case "setAudioMode":
        if ((action.mode === "dubbed" || action.mode === "original") && (action.mode === "original" || this.state.dubAvailable)) {
          this.sync.setMode(action.mode);
          this.set({ audioMode: this.sync.audioMode });
        }
        break;
      case "setSubtitleVisible":
        this.setSubtitle(action.slot, Boolean(action.visible));
        break;
      case "toggleSubtitle":
        if (action.slot in this.state.subtitles) this.setSubtitle(action.slot, !this.state.subtitles[action.slot]);
        break;
      case "replaySegment":
        this.replaySegment(action.segmentId, action.rate);
        break;
      case "seekToSegment": {
        const line = this.lines.get(action.segmentId);
        if (line) this.seekTo(line.start - LINE_LEAD_IN, line);
        break;
      }
      case "previousSegment":
        this.previousSegment();
        break;
      case "nextSegment":
        this.nextSegment();
        break;
      case "setFullscreen":
        void this.setFullscreen(Boolean(action.fullscreen));
        break;
      default:
        // Unknown actions (e.g. from an outdated voice client) are ignored.
        break;
    }
  };

  getState = (): PlayerState => this.state;

  /** Shows a short confirmation over the video (difficulty changes, voice commands…). */
  flash(text: string, options: FlashOptions = {}): void {
    if (this.destroyed || !text) return;
    this.emit({ type: "flash", text, options });
  }

  /**
   * Loads another track of the same video: new dialogue lines and dubbed
   * audio on the same timeline. The video element, position and play state
   * are kept.
   */
  loadTrack(source: TrackSource): void {
    if (this.destroyed) return;
    this.endSlowReplay();
    this.lines = source.lines;
    this.sync.setAudioSource(source.audioUrl);
    const time = this.video.currentTime;
    this.set({
      dubAvailable: source.audioUrl !== null,
      audioMode: this.sync.audioMode,
      notice: null,
      activeSegmentId: this.lines.activeAt(time)?.id ?? null,
    });
    this.emit({ type: "trackLoaded" });
  }

  /** The contract-level snapshot (no view-only fields). */
  getSnapshot = (): PlayerSnapshot => {
    const s = this.state;
    return {
      currentTime: s.currentTime,
      duration: s.duration,
      playing: s.playing,
      rate: s.rate,
      volume: s.volume,
      muted: s.muted,
      audioMode: s.audioMode,
      subtitles: { ...s.subtitles },
      fullscreen: s.fullscreen,
      activeSegmentId: s.activeSegmentId,
    };
  };

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Semantic events (actions taken, seeks, replays). */
  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Dialogue line active at a time (start <= t < end), for analytics. */
  segmentIdAt(time: number): string | null {
    return this.lines.activeAt(time)?.id ?? null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.pseudoFullscreen) this.container.classList.remove(PSEUDO_FULLSCREEN_CLASS);
    if (fullscreenElement() === this.container) void exitFullscreen().catch(() => undefined);
    this.sync.destroy();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.listeners.clear();
    this.eventListeners.clear();
  }

  // ── Internals ────────────────────────────────────────────────────────

  private set(patch: Partial<PlayerState>): void {
    if (this.destroyed) return;
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof PlayerState>) {
      if (!Object.is(patch[key], this.state[key])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private emit(event: PlayerEvent): void {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch {
        // Listeners (analytics) must never break playback.
      }
    }
  }

  private updateTime(time: number): void {
    if (this.slowReplay && time >= this.slowReplay.lineEnd) this.endSlowReplay();
    const activeSegmentId = this.lines.activeAt(time)?.id ?? null;
    this.set({ currentTime: time, activeSegmentId });
  }

  /** Seeks the timeline. `line` names the dialogue line being jumped to, if any. */
  private seekTo(time: number, line?: PlayerLine): void {
    const from = this.video.currentTime;
    const max = this.state.duration > 0 ? this.state.duration : Infinity;
    const to = clamp(time, 0, max);
    this.sync.seek(to);
    if (this.state.ended && to < max - 0.1) this.set({ ended: false });
    this.emit({ type: "seek", from, to, segmentId: line?.id ?? this.segmentIdAt(to) });
  }

  private setSubtitle(slot: SubtitleLanguageSlot, visible: boolean): void {
    if (slot !== "target" && slot !== "source") return;
    if (this.state.subtitles[slot] === visible) return;
    this.set({ subtitles: { ...this.state.subtitles, [slot]: visible } });
  }

  /** Line under the playhead, or the one just heard when between lines. */
  private currentLine(): PlayerLine | null {
    const i = this.lines.lastStartedIndex(this.video.currentTime + 0.01);
    return i >= 0 ? (this.lines.items[i] ?? null) : null;
  }

  private applyRate(rate: number, temporary = false): void {
    this.sync.setRate(rate);
    this.set({ rate, temporaryRate: temporary });
  }

  /** Restores the speed from before a slow replay. */
  private endSlowReplay(): void {
    const replay = this.slowReplay;
    if (!replay) return;
    this.slowReplay = null;
    this.applyRate(replay.restoreRate);
  }

  /** Replays a line from its start; `rate` plays it at that speed, then restores the previous one. */
  private replaySegment(segmentId?: string, rate?: number): void {
    const line = segmentId ? this.lines.get(segmentId) : this.currentLine();
    if (!line) return;
    // Replaying during a slow replay restores to the original speed, not the slow one.
    const baseRate = this.slowReplay?.restoreRate ?? this.state.rate;
    this.slowReplay = null;
    const slow = typeof rate === "number" && Number.isFinite(rate) ? clamp(rate, MIN_RATE, MAX_RATE) : null;
    this.seekTo(line.start - LINE_LEAD_IN, line);
    if (slow !== null && slow !== baseRate) {
      this.applyRate(slow, true);
      this.slowReplay = { lineEnd: line.end, restoreRate: baseRate };
    } else if (baseRate !== this.state.rate) {
      this.applyRate(baseRate);
    }
    this.emit({ type: "segmentReplayed", segmentId: line.id, ...(slow !== null ? { rate: slow } : {}) });
    if (!this.state.playing) this.sync.play();
  }

  private previousSegment(): void {
    const t = this.video.currentTime;
    const i = this.lines.lastStartedIndex(t + 0.01);
    if (i < 0) {
      this.seekTo(0);
      return;
    }
    const current = this.lines.items[i];
    if (!current) return;
    const inside = t < current.end;
    // Between lines, or early in a line: go to the previous one.
    // Well into a line: restart it (like a music player's "previous").
    let target: PlayerLine | undefined;
    if (!inside) target = current;
    else if (t - current.start > PREVIOUS_RESTART_WINDOW) target = current;
    else target = this.lines.items[i - 1] ?? current;
    this.seekTo(target.start - LINE_LEAD_IN, target);
  }

  private nextSegment(): void {
    const i = this.lines.nextIndexAfter(this.video.currentTime + LINE_LEAD_IN + 0.01);
    const line = i >= 0 ? this.lines.items[i] : undefined;
    if (line) this.seekTo(line.start - LINE_LEAD_IN, line);
  }

  private async setFullscreen(fullscreen: boolean): Promise<void> {
    if (fullscreen === this.state.fullscreen) return;
    // Leaving the CSS fallback: the browser was never in native fullscreen,
    // so exitFullscreen() would be a no-op and leave the player stuck.
    if (!fullscreen && this.pseudoFullscreen) {
      this.pseudoFullscreen = false;
      this.container.classList.remove(PSEUDO_FULLSCREEN_CLASS);
      this.set({ fullscreen: false });
      return;
    }
    if (isFullscreenSupported()) {
      try {
        if (fullscreen) await requestFullscreen(this.container);
        else await exitFullscreen();
        return;
      } catch {
        // Fall through to the CSS fallback.
      }
    }
    this.pseudoFullscreen = fullscreen;
    this.container.classList.toggle(PSEUDO_FULLSCREEN_CLASS, fullscreen);
    this.set({ fullscreen });
  }

  private bindElements(audio: HTMLAudioElement | null): void {
    const video = this.video;
    const listen = <K extends keyof HTMLMediaElementEventMap>(
      el: HTMLMediaElement,
      type: K,
      handler: (event: HTMLMediaElementEventMap[K]) => void,
    ) => {
      el.addEventListener(type, handler);
      this.cleanups.push(() => el.removeEventListener(type, handler));
    };

    const updateDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) this.set({ duration: video.duration });
    };
    listen(video, "loadedmetadata", updateDuration);
    listen(video, "durationchange", updateDuration);

    const updateBuffered = () => {
      const ranges: Array<readonly [number, number]> = [];
      for (let i = 0; i < video.buffered.length; i++) ranges.push([video.buffered.start(i), video.buffered.end(i)]);
      const prev = this.state.buffered;
      const same =
        prev.length === ranges.length &&
        prev.every((r, i) => Math.abs(r[0] - (ranges[i]?.[0] ?? -1)) < 0.25 && Math.abs(r[1] - (ranges[i]?.[1] ?? -1)) < 0.25);
      if (!same) this.set({ buffered: ranges });
    };
    listen(video, "progress", updateBuffered);
    listen(video, "loadeddata", updateBuffered);
    listen(video, "seeked", updateBuffered);

    listen(video, "ended", () => this.set({ ended: true, playing: false }));
    listen(video, "error", () => {
      this.set({ error: "The video couldn't be loaded. It may have been moved or the server is unavailable.", playing: false });
    });
    if (audio) {
      listen(audio, "error", () => {
        if (this.state.audioMode !== "dubbed") return;
        // Keep watching with the original sound rather than failing outright.
        this.sync.setMode("original");
        this.set({
          audioMode: "original",
          dubAvailable: false,
          notice: "The dubbed audio couldn't be loaded, so you're hearing the original soundtrack.",
        });
      });
    }

    this.cleanups.push(
      onFullscreenChange(() => {
        if (this.pseudoFullscreen) return;
        this.set({ fullscreen: fullscreenElement() === this.container });
      }),
    );
  }
}

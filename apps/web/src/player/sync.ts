/**
 * Keeps a separate dubbed audio element locked to a video element.
 *
 * The video is the master clock. The audio element mirrors its
 * play/pause/seek/rate, a per-frame loop hard-resyncs it when it drifts,
 * and if either element stalls the other is held until both can play.
 *
 * In "original" mode the audio element is paused and the video's own sound
 * is used, so the two dialogue tracks never play together.
 */
import type { AudioMode } from "@leveldub/shared";

/** Maximum tolerated |audio − video| before a hard resync, in seconds. */
export const DRIFT_TOLERANCE_SEC = 0.15;
/** Minimum time between hard resyncs, so a slow seek isn't fought. */
const RESYNC_COOLDOWN_MS = 750;
/** Upper bound for the learned seek-latency compensation, in seconds. */
const MAX_SEEK_LEAD_SEC = 0.6;
const HAVE_FUTURE_DATA = 3;

type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export interface MediaSyncOptions {
  video: HTMLVideoElement;
  /** Null when the track has no dubbed audio. */
  audio: HTMLAudioElement | null;
  mode: AudioMode;
  /** Fired every rendered frame while playing (and on time updates otherwise). */
  onTick: (time: number) => void;
  /** The user-facing "wants to play" state changed. */
  onIntentChange: (playing: boolean) => void;
  /** Buffering state of the audible pipeline changed. */
  onBufferingChange: (buffering: boolean) => void;
}

export class MediaSync {
  private readonly video: FrameCallbackVideo;
  private readonly audio: HTMLAudioElement | null;
  private readonly opts: MediaSyncOptions;
  private mode: AudioMode;
  private volume = 1;
  private muted = false;

  /** What the user asked for, independent of stalls. */
  private intent = false;
  /** The video is paused by us because the audio is stalled. */
  private holdingForAudio = false;
  private buffering = false;
  private lastResyncAt = 0;
  /**
   * Seeking an audio element takes time, during which the video keeps
   * moving. When resyncing during playback we aim this far ahead of the
   * video. Learned from the residual drift after each resync.
   */
  private seekLead = 0;
  /** The next drift check should update `seekLead`. */
  private measureLead = false;
  private frameHandle: number | null = null;
  private frameIsVideoCallback = false;
  private readonly cleanups: Array<() => void> = [];
  private destroyed = false;

  constructor(opts: MediaSyncOptions) {
    this.opts = opts;
    this.video = opts.video;
    this.audio = opts.audio;
    this.mode = opts.audio ? opts.mode : "original";

    setPreservesPitch(this.video);
    if (this.audio) setPreservesPitch(this.audio);

    this.bindVideo();
    this.bindAudio();
    this.applyAudibility();
  }

  get playing(): boolean {
    return this.intent;
  }

  get audioMode(): AudioMode {
    return this.mode;
  }

  get dubAvailable(): boolean {
    return this.audio !== null;
  }

  // ── Commands ─────────────────────────────────────────────────────────

  /** Starts playback. Call from the user gesture so both elements unlock. */
  play(): void {
    if (this.destroyed) return;
    if (this.video.ended) this.video.currentTime = 0;
    this.setIntent(true);
    this.holdingForAudio = false;
    const dubbed = this.isDubbed();
    if (dubbed && this.audio) this.alignAudio(true);
    this.playElement(this.video, true);
    if (dubbed && this.audio) this.playElement(this.audio, false);
  }

  pause(): void {
    this.setIntent(false);
    this.holdingForAudio = false;
    this.video.pause();
    this.audio?.pause();
    this.setBuffering(false);
  }

  seek(time: number): void {
    const duration = Number.isFinite(this.video.duration) ? this.video.duration : Infinity;
    const t = Math.min(Math.max(time, 0), Math.max(duration - 0.05, 0));
    this.video.currentTime = t;
    if (this.audio && this.isDubbed()) this.setAudioTime(t);
    this.opts.onTick(t);
  }

  setRate(rate: number): void {
    this.video.playbackRate = rate;
    if (this.audio) this.audio.playbackRate = rate;
  }

  setVolume(volume: number, muted: boolean): void {
    this.volume = volume;
    this.muted = muted;
    this.applyAudibility();
  }

  setMode(mode: AudioMode): void {
    if (!this.audio && mode === "dubbed") return;
    if (mode === this.mode) return;
    this.mode = mode;
    this.applyAudibility();
    if (mode === "dubbed" && this.audio) {
      const playing = this.intent && !this.video.paused;
      this.setAudioTime(this.video.currentTime, playing);
      if (playing && this.audioCanFollow()) this.playElement(this.audio, false);
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stopFrameLoop();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.video.pause();
    this.audio?.pause();
  }

  // ── Internals ────────────────────────────────────────────────────────

  private isDubbed(): boolean {
    return this.mode === "dubbed" && this.audio !== null;
  }

  /** Exactly one element is audible; the other is muted or paused. */
  private applyAudibility(): void {
    if (this.isDubbed() && this.audio) {
      this.video.muted = true;
      this.audio.volume = this.volume;
      this.audio.muted = this.muted;
    } else {
      this.audio?.pause();
      this.video.volume = this.volume;
      this.video.muted = this.muted;
    }
  }

  private setIntent(playing: boolean): void {
    if (this.intent === playing) return;
    this.intent = playing;
    this.opts.onIntentChange(playing);
  }

  private setBuffering(buffering: boolean): void {
    if (this.buffering === buffering) return;
    this.buffering = buffering;
    this.opts.onBufferingChange(buffering);
  }

  private playElement(el: HTMLMediaElement, isMaster: boolean): void {
    const result = el.play();
    result.catch((error: unknown) => {
      if (this.destroyed) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      // Autoplay policy or decode failure: fall back to paused.
      if (isMaster) {
        this.setIntent(false);
        this.audio?.pause();
      }
    });
  }

  /**
   * Moves the audio playhead. `whilePlaying` adds the learned seek lead so the
   * audio lands in sync once its seek completes.
   */
  private setAudioTime(time: number, whilePlaying = false): void {
    const audio = this.audio;
    if (!audio) return;
    const t = whilePlaying ? time + this.seekLead * this.video.playbackRate : time;
    const max = Number.isFinite(audio.duration) ? audio.duration : Infinity;
    if (t >= max) {
      // The dub can be slightly shorter than the video; park it at the end.
      audio.pause();
      return;
    }
    audio.currentTime = t;
    this.lastResyncAt = performance.now();
    this.measureLead = whilePlaying;
  }

  /** Snap the audio to the video if it's out of tolerance (or always, if forced). */
  private alignAudio(force: boolean): void {
    if (!this.audio) return;
    const diff = Math.abs(this.audio.currentTime - this.video.currentTime);
    if (force ? diff > 0.02 : diff > DRIFT_TOLERANCE_SEC) {
      this.setAudioTime(this.video.currentTime, !this.video.paused && !this.audio.paused);
    }
  }

  private audioCanFollow(): boolean {
    const audio = this.audio;
    if (!audio) return false;
    const max = Number.isFinite(audio.duration) ? audio.duration - 0.1 : Infinity;
    return this.video.currentTime < max;
  }

  private on<K extends keyof HTMLMediaElementEventMap>(
    el: HTMLMediaElement,
    type: K,
    handler: (event: HTMLMediaElementEventMap[K]) => void,
  ): void {
    el.addEventListener(type, handler);
    this.cleanups.push(() => el.removeEventListener(type, handler));
  }

  private bindVideo(): void {
    const video = this.video;

    this.on(video, "play", () => {
      if (!this.intent) this.setIntent(true);
      if (this.isDubbed() && this.audio && this.audioCanFollow()) {
        this.alignAudio(false);
        this.playElement(this.audio, false);
      }
      this.startFrameLoop();
    });

    this.on(video, "playing", () => {
      this.setBuffering(false);
      if (this.isDubbed() && this.audio && this.intent && this.audioCanFollow()) {
        this.alignAudio(false);
        if (this.audio.paused) this.playElement(this.audio, false);
      }
      this.startFrameLoop();
    });

    this.on(video, "pause", () => {
      if (this.holdingForAudio) return; // our own hold, not a user pause
      this.audio?.pause();
      this.stopFrameLoop();
      if (this.intent) this.setIntent(false);
      this.opts.onTick(video.currentTime);
    });

    this.on(video, "waiting", () => {
      // Video stalled: hold the audio until the video can continue.
      if (!this.intent) return;
      this.setBuffering(true);
      this.audio?.pause();
    });

    this.on(video, "seeking", () => {
      if (this.isDubbed() && this.audio) {
        this.audio.pause();
        this.setAudioTime(video.currentTime);
      }
      this.opts.onTick(video.currentTime);
    });

    this.on(video, "seeked", () => {
      if (this.isDubbed() && this.audio) {
        this.setAudioTime(video.currentTime, this.intent && !video.paused);
        if (this.intent && !video.paused && this.audioCanFollow()) this.playElement(this.audio, false);
      }
      this.opts.onTick(video.currentTime);
    });

    this.on(video, "ratechange", () => {
      if (this.audio) this.audio.playbackRate = video.playbackRate;
    });

    this.on(video, "timeupdate", () => {
      // Backup tick for when frame callbacks are throttled (background tab).
      this.checkDrift();
      this.opts.onTick(video.currentTime);
    });

    this.on(video, "ended", () => {
      this.audio?.pause();
      this.stopFrameLoop();
      this.holdingForAudio = false;
      this.setIntent(false);
      this.setBuffering(false);
      this.opts.onTick(video.currentTime);
    });
  }

  private bindAudio(): void {
    const audio = this.audio;
    if (!audio) return;

    this.on(audio, "waiting", () => {
      if (!this.isDubbed() || !this.intent || this.video.seeking) return;
      // A brief wait caused by our own resync seek isn't a stall worth holding for.
      if (audio.seeking || performance.now() - this.lastResyncAt < RESYNC_COOLDOWN_MS) return;
      // Audio stalled: hold the video so speech doesn't fall behind.
      this.holdingForAudio = true;
      this.setBuffering(true);
      this.video.pause();
    });

    const resumeIfHeld = () => {
      if (!this.holdingForAudio) return;
      if (audio.readyState < HAVE_FUTURE_DATA) return;
      this.holdingForAudio = false;
      if (this.intent && this.isDubbed()) {
        // Both are paused here, so an exact (lead-free) alignment is right.
        this.alignAudio(false);
        this.playElement(this.video, true);
        if (audio.paused) this.playElement(audio, false);
      }
      this.setBuffering(false);
    };
    this.on(audio, "playing", resumeIfHeld);
    this.on(audio, "canplay", resumeIfHeld);
    this.on(audio, "canplaythrough", resumeIfHeld);

    this.on(audio, "ratechange", () => {
      if (audio.playbackRate !== this.video.playbackRate) audio.playbackRate = this.video.playbackRate;
    });
  }

  /** Hard resync when the audio drifts past tolerance; never during seeks. */
  private checkDrift(): void {
    const audio = this.audio;
    const video = this.video;
    if (!audio || !this.isDubbed() || !this.intent || this.holdingForAudio) return;
    if (video.paused || video.seeking || audio.seeking) return;
    if (video.readyState < HAVE_FUTURE_DATA) return;
    if (!this.audioCanFollow()) return;

    if (audio.paused) {
      // Self-heal: e.g. the dub ended and the user seeked back.
      this.setAudioTime(video.currentTime, true);
      this.playElement(audio, false);
      return;
    }
    const now = performance.now();
    if (now - this.lastResyncAt < RESYNC_COOLDOWN_MS) return;
    const drift = audio.currentTime - video.currentTime;
    if (this.measureLead) {
      // The residual drift just after a resync is mostly seek latency: learn it.
      this.measureLead = false;
      if (Math.abs(drift) < 1) {
        this.seekLead = Math.min(Math.max(this.seekLead - drift / video.playbackRate, 0), MAX_SEEK_LEAD_SEC);
      }
    }
    if (Math.abs(drift) > DRIFT_TOLERANCE_SEC) this.setAudioTime(video.currentTime, true);
  }

  private startFrameLoop(): void {
    if (this.frameHandle !== null || this.destroyed) return;
    const video = this.video;
    if (typeof video.requestVideoFrameCallback === "function") {
      this.frameIsVideoCallback = true;
      const step = (_now: number, metadata: { mediaTime: number }) => {
        this.frameHandle = null;
        if (this.destroyed) return;
        this.checkDrift();
        this.opts.onTick(Number.isFinite(metadata.mediaTime) ? metadata.mediaTime : video.currentTime);
        if (!video.paused && !video.ended) this.frameHandle = video.requestVideoFrameCallback?.(step) ?? null;
      };
      this.frameHandle = video.requestVideoFrameCallback(step);
    } else {
      this.frameIsVideoCallback = false;
      const step = () => {
        this.frameHandle = null;
        if (this.destroyed) return;
        this.checkDrift();
        this.opts.onTick(video.currentTime);
        if (!video.paused && !video.ended) this.frameHandle = requestAnimationFrame(step);
      };
      this.frameHandle = requestAnimationFrame(step);
    }
  }

  private stopFrameLoop(): void {
    if (this.frameHandle === null) return;
    if (this.frameIsVideoCallback) this.video.cancelVideoFrameCallback?.(this.frameHandle);
    else cancelAnimationFrame(this.frameHandle);
    this.frameHandle = null;
  }
}

function setPreservesPitch(el: HTMLMediaElement): void {
  const media = el as HTMLMediaElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
  media.preservesPitch = true;
  media.webkitPreservesPitch = true;
  media.mozPreservesPitch = true;
}

/**
 * Player actions as plain data. The UI, keyboard shortcuts and (later)
 * VoiceOS voice commands all dispatch the same actions to one controller,
 * so no behaviour lives only inside a button handler.
 */

export type AudioMode = "original" | "dubbed";
export type SubtitleLanguageSlot = "target" | "source";

export type PlayerAction =
  | { type: "play" }
  | { type: "pause" }
  | { type: "togglePlay" }
  | { type: "seek"; time: number }
  | { type: "seekBy"; seconds: number }
  | { type: "setRate"; rate: number }
  | { type: "setVolume"; volume: number }
  | { type: "setMuted"; muted: boolean }
  | { type: "setAudioMode"; mode: AudioMode }
  | { type: "setSubtitleVisible"; slot: SubtitleLanguageSlot; visible: boolean }
  | { type: "toggleSubtitle"; slot: SubtitleLanguageSlot }
  /** Replay a line (default: the active one); `rate` < 1 plays it slower, then restores the previous speed. */
  | { type: "replaySegment"; segmentId?: string; rate?: number }
  | { type: "seekToSegment"; segmentId: string }
  | { type: "previousSegment" }
  | { type: "nextSegment" }
  | { type: "setFullscreen"; fullscreen: boolean };

export type PlayerActionType = PlayerAction["type"];

export const PLAYBACK_RATES = [0.5, 0.75, 0.9, 1, 1.25, 1.5] as const;

export interface PlayerSnapshot {
  currentTime: number;
  duration: number;
  playing: boolean;
  rate: number;
  volume: number;
  muted: boolean;
  audioMode: AudioMode;
  subtitles: Record<SubtitleLanguageSlot, boolean>;
  fullscreen: boolean;
  activeSegmentId: string | null;
}

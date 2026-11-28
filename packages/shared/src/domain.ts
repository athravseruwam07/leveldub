/**
 * Core domain model. The canonical timeline is the original video; every
 * derived artefact (transcripts, adapted tracks, subtitles, learning events)
 * points back at it through stable segment IDs.
 */
import type { CefrLevel } from "./cefr.js";
import type { LanguageCode } from "./languages.js";
import type { JobStage } from "./pipeline.js";

export type VideoSourceType = "youtube" | "upload";

export interface Video {
  id: string;
  sourceType: VideoSourceType;
  /** YouTube URL, or the original upload file name. */
  sourceRef: string;
  /** Dedup key: YouTube video ID or SHA-256 of the uploaded file. */
  sourceKey: string;
  title: string;
  durationSec: number;
  width: number | null;
  height: number | null;
  sourceLanguage: LanguageCode;
  /** Browser-playable MP4 URL (original visuals and audio). */
  videoUrl: string | null;
  posterUrl: string | null;
  createdAt: string;
}

export type JobStatus = "queued" | "running" | "succeeded" | "failed";
export type JobKind = "ingest_and_dub" | "dub";

export interface Job {
  id: string;
  videoId: string | null;
  kind: JobKind;
  targetLanguage: LanguageCode;
  level: CefrLevel;
  status: JobStatus;
  stage: JobStage;
  /** 0–1 across the whole job. */
  progress: number;
  /** Human-readable detail for the current stage, e.g. "12 of 40 lines". */
  detail: string | null;
  error: JobError | null;
  /** Resulting dubbed track once finished. */
  trackId: string | null;
  attempt: number;
  createdAt: string;
  updatedAt: string;
}

export interface JobError {
  /** Stable machine-readable code, e.g. "VIDEO_TOO_LONG". */
  code: string;
  /** Message safe to show to the user. */
  message: string;
  /** Whether retrying the same job may succeed. */
  retryable: boolean;
}

export interface Word {
  text: string;
  start: number;
  end: number;
}

/**
 * One line of dialogue on the canonical timeline. IDs are stable for the
 * video ("seg_0001"…) and shared by every adapted track, subtitle cue and
 * learning event that refers to the line.
 */
export interface DialogueSegment {
  id: string;
  videoId: string;
  index: number;
  start: number;
  end: number;
  speaker: string;
  /** Original-language text. */
  text: string;
  words: Word[];
}

export type TrackStatus = "pending" | "ready" | "failed";

/** A dubbed audio track for one (language, level) of a video. */
export interface AudioTrack {
  id: string;
  videoId: string;
  language: LanguageCode;
  level: CefrLevel;
  status: TrackStatus;
  /** Full-length mixed dub (background + speech), independent of the video. */
  audioUrl: string | null;
  /** How English voices were removed under the dub. */
  backgroundMode: "separated" | "ducked" | null;
  voices: Record<string, VoiceAssignment>;
  createdAt: string;
}

export interface VoiceAssignment {
  speaker: string;
  voiceId: string;
  voiceName: string;
  gender: "female" | "male" | "unknown";
  /** True when the voice is a clone of the original speaker. */
  cloned?: boolean;
}

/** One adapted line inside a track. */
export interface AdaptedSegment {
  trackId: string;
  segmentId: string;
  text: string;
  /** Spoken clip for this line alone (for replay, quizzes, tutor answers). */
  clipUrl: string | null;
  /**
   * Window on the canonical timeline: starts exactly when the clip starts
   * playing and ends when it finishes (held briefly so short lines can be
   * read). Used for subtitles and "active line" lookups.
   */
  start: number;
  end: number;
  /** Time-stretch applied to fit the slot (1 = none). */
  tempo: number;
}

export type SubtitleKind = "original" | "adapted";

export interface SubtitleTrack {
  id: string;
  videoId: string;
  trackId: string | null;
  language: LanguageCode;
  kind: SubtitleKind;
  level: CefrLevel | null;
  vttUrl: string;
}

export interface LearningSession {
  id: string;
  videoId: string;
  trackId: string | null;
  language: LanguageCode;
  level: CefrLevel;
  startedAt: string;
  lastActiveAt: string;
  lastPositionSec: number;
}

/**
 * Extensible learning-interaction events. Phase 1 records playback events;
 * later phases add tutor questions, quiz answers, difficulty changes, etc.
 * by extending this union.
 */
export type LearningEventType =
  | "session_started"
  | "play"
  | "pause"
  | "seek"
  | "rate_changed"
  | "audio_mode_changed"
  | "subtitles_toggled"
  | "segment_replayed"
  | "video_completed"
  // Phase 2
  | "tutor_question"
  | "difficulty_changed"
  | "recommendation_shown"
  | "quiz_answered";

export interface LearningEvent<T extends LearningEventType = LearningEventType> {
  id: string;
  sessionId: string;
  type: T;
  /** Position on the canonical timeline when the event happened. */
  videoTimeSec: number;
  /** Dialogue line active at that moment, if any. */
  segmentId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

/**
 * HTTP API contract between the server and the web app.
 *
 * Routes (all JSON unless noted, prefix /api):
 *   GET  /config                          -> AppConfig
 *   POST /jobs                            -> CreateJobResponse   (JSON body CreateJobFromUrl)
 *   POST /jobs/upload                     -> CreateJobResponse   (multipart: file, targetLanguage, level)
 *   GET  /jobs/:jobId                     -> Job
 *   GET  /jobs/:jobId/events              -> text/event-stream of JobEvent (sends current state first)
 *   POST /jobs/:jobId/retry               -> Job
 *   GET  /videos                          -> VideoSummary[]      (recent library)
 *   GET  /videos/:videoId                 -> VideoSummary
 *   POST /videos/:videoId/tracks          -> CreateJobResponse   (JSON body CreateTrackRequest; reuses cached work)
 *   GET  /tracks/:trackId/playback        -> PlaybackManifest
 *   POST /sessions                        -> LearningSession     (JSON body CreateSessionRequest)
 *   POST /sessions/:sessionId/events      -> { accepted: number } (JSON body RecordEventsRequest)
 *   GET  /tracks/:trackId/context?t=12.5  -> TutorContext        (programmatic context for the future tutor)
 * Media is served from /media/... with HTTP range support.
 */
import type { CefrLevel } from "./cefr.js";
import type { LanguageCode } from "./languages.js";
import type {
  AdaptedSegment,
  AudioTrack,
  DialogueSegment,
  Job,
  LearningEventType,
  LearningSession,
  SubtitleTrack,
  Video,
} from "./domain.js";

export interface AppConfig {
  maxVideoSeconds: number;
  maxUploadMb: number;
  targetLanguages: { code: LanguageCode; name: string; nativeName: string }[];
  /** Missing server configuration the UI should surface (e.g. API keys). */
  configWarnings: string[];
}

export interface CreateJobFromUrl {
  url: string;
  targetLanguage: LanguageCode;
  level: CefrLevel;
}

export interface CreateTrackRequest {
  targetLanguage: LanguageCode;
  level: CefrLevel;
}

export interface CreateJobResponse {
  job: Job;
  /** True when a finished track already existed and no work was needed. */
  reused: boolean;
}

export type JobEvent = { type: "job"; job: Job };

export interface ApiError {
  error: { code: string; message: string };
}

export interface VideoSummary {
  video: Video;
  tracks: Pick<AudioTrack, "id" | "language" | "level" | "status" | "createdAt">[];
  latestJob: Job | null;
}

/** Everything the player needs for one dubbed track. */
export interface PlaybackManifest {
  video: Video;
  track: AudioTrack;
  /** Canonical dialogue lines with original text and timing. */
  segments: DialogueSegment[];
  /** Adapted lines keyed to the same segment IDs, in order. */
  adaptedSegments: AdaptedSegment[];
  subtitles: SubtitleTrack[];
  /** Other levels already generated for this video and language. */
  siblingTracks: Pick<AudioTrack, "id" | "level" | "status">[];
}

export interface CreateSessionRequest {
  trackId: string;
}

export interface RecordEventsRequest {
  events: {
    type: LearningEventType;
    videoTimeSec: number;
    segmentId: string | null;
    payload?: Record<string, unknown>;
    /** Client timestamp (ISO). */
    at?: string;
  }[];
}

/** Context bundle for the future VoiceOS tutor at a moment in the video. */
export interface TutorContext {
  videoId: string;
  trackId: string;
  language: LanguageCode;
  level: CefrLevel;
  timeSec: number;
  current: ContextLine | null;
  recent: ContextLine[];
  session: LearningSession | null;
}

export interface ContextLine {
  segmentId: string;
  start: number;
  end: number;
  speaker: string;
  original: string;
  adapted: string | null;
}

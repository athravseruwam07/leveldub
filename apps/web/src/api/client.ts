/**
 * Typed client for the LevelDub HTTP API. Every route in
 * `@leveldub/shared/api.ts` has one function here; components never call
 * `fetch` directly.
 */
import type {
  ApiError,
  AppConfig,
  AskTutorRequest,
  AskTutorResponse,
  CefrLevel,
  CreateJobFromUrl,
  CreateJobResponse,
  DifficultyChange,
  DifficultyRequest,
  Job,
  LanguageCode,
  LearningInsights,
  LearningSession,
  PlaybackManifest,
  PlayerStateReport,
  Quiz,
  QuizResult,
  RecordEventsRequest,
  SubmitQuizRequest,
  VideoSummary,
} from "@leveldub/shared";

export const API_BASE = "/api";

export type RequestErrorKind = "network" | "http" | "aborted";

/** Every failure the client can produce, normalised for the UI. */
export class RequestError extends Error {
  readonly kind: RequestErrorKind;
  /** HTTP status, or 0 when the request never got a response. */
  readonly status: number;
  /** Machine-readable code from the server, or a client-side code. */
  readonly code: string;

  constructor(kind: RequestErrorKind, status: number, code: string, message: string) {
    super(message);
    this.name = "RequestError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }

  /** The server could not be reached (offline, down, or proxy failure). */
  get unreachable(): boolean {
    return this.kind === "network";
  }

  get notFound(): boolean {
    return this.status === 404;
  }
}

const UNREACHABLE_MESSAGE = "Can't reach the LevelDub server. Check that it's running, then try again.";

export function toRequestError(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new RequestError("aborted", 0, "ABORTED", "The request was cancelled.");
  }
  return new RequestError("network", 0, "NETWORK", UNREACHABLE_MESSAGE);
}

function isApiErrorBody(value: unknown): value is ApiError {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const inner = (value as { error: unknown }).error;
  return (
    typeof inner === "object" &&
    inner !== null &&
    typeof (inner as { message?: unknown }).message === "string"
  );
}

/** Builds a RequestError from a non-2xx response body. */
function errorFromResponse(status: number, bodyText: string): RequestError {
  let parsed: unknown = null;
  try {
    parsed = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    parsed = null;
  }
  if (isApiErrorBody(parsed)) {
    return new RequestError("http", status, parsed.error.code || `HTTP_${status}`, parsed.error.message);
  }
  // A 5xx without our JSON error shape comes from a proxy or gateway, which
  // means the API itself isn't answering.
  if (status >= 500 || status === 0) {
    return new RequestError("network", status, "SERVER_UNAVAILABLE", UNREACHABLE_MESSAGE);
  }
  if (status === 404) {
    return new RequestError("http", status, "NOT_FOUND", "We couldn't find that.");
  }
  return new RequestError("http", status, `HTTP_${status}`, `The server responded with an error (${status}).`);
}

async function request<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...rest,
      headers: {
        Accept: "application/json",
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch (error) {
    throw toRequestError(error);
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) throw errorFromResponse(response.status, text);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new RequestError("http", response.status, "BAD_RESPONSE", "The server sent a response we couldn't read.");
  }
}

const enc = encodeURIComponent;

export const api = {
  getConfig: (signal?: AbortSignal) => request<AppConfig>("/config", { signal }),

  createJobFromUrl: (body: CreateJobFromUrl) =>
    request<CreateJobResponse>("/jobs", { method: "POST", json: body }),

  getJob: (jobId: string, signal?: AbortSignal) => request<Job>(`/jobs/${enc(jobId)}`, { signal }),

  retryJob: (jobId: string) => request<Job>(`/jobs/${enc(jobId)}/retry`, { method: "POST" }),

  listVideos: (signal?: AbortSignal) => request<VideoSummary[]>("/videos", { signal }),

  getVideo: (videoId: string, signal?: AbortSignal) =>
    request<VideoSummary>(`/videos/${enc(videoId)}`, { signal }),

  getPlayback: (trackId: string, signal?: AbortSignal) =>
    request<PlaybackManifest>(`/tracks/${enc(trackId)}/playback`, { signal }),

  createSession: (trackId: string) =>
    request<LearningSession>("/sessions", { method: "POST", json: { trackId } }),

  recordEvents: (sessionId: string, body: RecordEventsRequest, options: { keepalive?: boolean } = {}) =>
    request<{ accepted: number }>(`/sessions/${enc(sessionId)}/events`, {
      method: "POST",
      json: body,
      keepalive: options.keepalive,
    }),

  // ── Phase 2: live control, tutor, difficulty, insights, quizzes ──

  reportPlayerState: (sessionId: string, body: PlayerStateReport, options: { keepalive?: boolean } = {}) =>
    request<{ ok: true }>(`/live/${enc(sessionId)}/state`, { method: "POST", json: body, keepalive: options.keepalive }),

  askTutor: (body: AskTutorRequest) => request<AskTutorResponse>("/tutor/ask", { method: "POST", json: body }),

  /** Push-to-talk: the recorded question is transcribed and answered by the server. */
  askTutorAudio: (audio: Blob, opts: { sessionId: string | null; timeSec: number }) => {
    const form = new FormData();
    if (opts.sessionId) form.set("sessionId", opts.sessionId);
    form.set("timeSec", String(opts.timeSec));
    form.set("audio", audio, audio.type.includes("mp4") ? "question.m4a" : "question.webm");
    return request<AskTutorResponse>("/tutor/ask-audio", { method: "POST", body: form });
  },

  changeDifficulty: (sessionId: string, body: DifficultyRequest) =>
    request<DifficultyChange>(`/sessions/${enc(sessionId)}/difficulty`, { method: "POST", json: body }),

  getInsights: (sessionId: string, signal?: AbortSignal) =>
    request<LearningInsights>(`/sessions/${enc(sessionId)}/insights`, { signal }),

  createQuiz: (sessionId: string, signal?: AbortSignal) =>
    request<Quiz>(`/sessions/${enc(sessionId)}/quiz`, { method: "POST", signal }),

  getQuiz: (quizId: string, signal?: AbortSignal) => request<Quiz>(`/quizzes/${enc(quizId)}`, { signal }),

  submitQuiz: (quizId: string, body: SubmitQuizRequest) =>
    request<QuizResult>(`/quizzes/${enc(quizId)}/answers`, { method: "POST", json: body }),
};

export const routes = {
  jobEvents: (jobId: string) => `${API_BASE}/jobs/${enc(jobId)}/events`,
  sessionEvents: (sessionId: string) => `${API_BASE}/sessions/${enc(sessionId)}/events`,
  liveStream: (sessionId: string) => `${API_BASE}/live/${enc(sessionId)}/stream`,
  liveState: (sessionId: string) => `${API_BASE}/live/${enc(sessionId)}/state`,
};

export interface UploadOptions {
  file: File;
  targetLanguage: LanguageCode;
  level: CefrLevel;
  /** Called with 0–1 as the file uploads. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Multipart upload via XMLHttpRequest, which (unlike fetch) reports upload
 * progress.
 */
export function uploadVideo({ file, targetLanguage, level, onProgress, signal }: UploadOptions): Promise<CreateJobResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("targetLanguage", targetLanguage);
    form.append("level", level);
    form.append("file", file, file.name);

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => signal?.removeEventListener("abort", onAbort);

    xhr.open("POST", `${API_BASE}/jobs/upload`);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as CreateJobResponse);
        } catch {
          reject(new RequestError("http", xhr.status, "BAD_RESPONSE", "The server sent a response we couldn't read."));
        }
      } else {
        reject(errorFromResponse(xhr.status, xhr.responseText));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new RequestError("network", 0, "NETWORK", UNREACHABLE_MESSAGE));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new RequestError("aborted", 0, "ABORTED", "Upload cancelled."));
    };
    if (signal?.aborted) {
      xhr.abort();
      return;
    }
    xhr.send(form);
  });
}

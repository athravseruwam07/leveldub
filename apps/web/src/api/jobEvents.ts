/**
 * Live job updates: Server-Sent Events first, polling as a fallback.
 */
import type { Job, JobEvent } from "@leveldub/shared";
import { api, routes, toRequestError, type RequestError } from "./client";

export type JobFeedStatus = "connecting" | "live" | "polling" | "reconnecting";

export interface JobFeedHandlers {
  onJob: (job: Job) => void;
  /** Connection quality changes, for a quiet status indicator. */
  onStatus?: (status: JobFeedStatus) => void;
  /** The job does not exist (404). The feed stops. */
  onNotFound?: () => void;
  /** Non-fatal error while polling (the feed keeps retrying). */
  onError?: (error: RequestError) => void;
}

const POLL_MS = 2000;

function isJobEvent(value: unknown): value is JobEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "job" &&
    typeof (value as { job?: unknown }).job === "object"
  );
}

export function isTerminal(job: Job): boolean {
  return job.status === "succeeded" || job.status === "failed";
}

/**
 * Subscribes to a job. Stops by itself once the job reaches a terminal
 * state. Returns an unsubscribe function.
 */
export function subscribeToJob(jobId: string, handlers: JobFeedHandlers): () => void {
  let stopped = false;
  let source: EventSource | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollController: AbortController | null = null;

  const stop = () => {
    stopped = true;
    source?.close();
    source = null;
    if (pollTimer) clearTimeout(pollTimer);
    pollController?.abort();
  };

  const deliver = (job: Job) => {
    if (stopped) return;
    handlers.onJob(job);
    if (isTerminal(job)) stop();
  };

  const poll = async () => {
    if (stopped) return;
    pollController = new AbortController();
    try {
      const job = await api.getJob(jobId, pollController.signal);
      handlers.onStatus?.("polling");
      deliver(job);
    } catch (raw) {
      const error = toRequestError(raw);
      if (error.kind === "aborted") return;
      if (error.notFound) {
        stop();
        handlers.onNotFound?.();
        return;
      }
      handlers.onStatus?.("reconnecting");
      handlers.onError?.(error);
    }
    if (!stopped) pollTimer = setTimeout(poll, POLL_MS);
  };

  const startPolling = () => {
    source?.close();
    source = null;
    if (stopped || pollTimer) return;
    handlers.onStatus?.("polling");
    void poll();
  };

  handlers.onStatus?.("connecting");
  if (typeof EventSource === "undefined") {
    startPolling();
  } else {
    source = new EventSource(routes.jobEvents(jobId));
    source.onopen = () => handlers.onStatus?.("live");
    source.onmessage = (message: MessageEvent<string>) => {
      try {
        const parsed: unknown = JSON.parse(message.data);
        if (isJobEvent(parsed)) deliver(parsed.job);
      } catch {
        // Ignore malformed frames; the next event carries the full state.
      }
    };
    source.onerror = () => {
      if (stopped) return;
      startPolling();
    };
  }

  return stop;
}

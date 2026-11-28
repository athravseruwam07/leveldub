import { setTimeout as sleep } from "node:timers/promises";
import { createLogger } from "../logger.js";

const logger = createLogger("http");

/** Simple concurrency limiter for rate-limited providers. */
export function limiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    label: string,
  ) {
    super(`${label} failed with HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

/**
 * fetch with retries on 429/5xx/network errors, exponential backoff with
 * jitter, honouring Retry-After. Non-retryable statuses throw HttpError.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: { label: string; retries?: number; timeoutMs?: number },
): Promise<Response> {
  const retries = opts.retries ?? 4;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000) });
      if (res.ok) return res;
      const body = await res.text();
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= retries) throw new HttpError(res.status, body, opts.label);
      const retryAfter = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt);
      logger.warn(`${opts.label} returned ${res.status}, retrying`, { attempt: attempt + 1, waitMs: wait });
      await sleep(wait);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (attempt >= retries) throw err;
      const wait = backoff(attempt);
      logger.warn(`${opts.label} network error, retrying`, { attempt: attempt + 1, error: String(err) });
      await sleep(wait);
    }
  }
}

function backoff(attempt: number) {
  return Math.min(20_000, 800 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
}

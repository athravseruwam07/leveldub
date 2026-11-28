import type { JobError } from "@leveldub/shared";

/**
 * An error whose message is safe to show to users. Anything else that
 * escapes a job is logged in full and shown as a generic failure.
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;

  constructor(code: string, message: string, opts: { status?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = "AppError";
    this.code = code;
    this.status = opts.status ?? 400;
    this.retryable = opts.retryable ?? false;
  }
}

export function toJobError(err: unknown): JobError {
  if (err instanceof AppError) return { code: err.code, message: err.message, retryable: err.retryable };
  return {
    code: "INTERNAL",
    message: "Something went wrong while processing this video. Retrying usually helps.",
    retryable: true,
  };
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const c = err.cause;
    const cause =
      c instanceof Error ? ` (cause: ${c.message})` : typeof c === "string" && c ? ` (cause: ${c.trim().slice(-600)})` : "";
    return `${err.name}: ${err.message}${cause}`;
  }
  return String(err);
}

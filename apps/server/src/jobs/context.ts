import type { JobStage } from "@leveldub/shared";
import { jobs, type JobRecord } from "../db/jobs.js";
import type { Logger } from "../logger.js";

/** Handed to every pipeline step so it can report real progress. */
export class JobContext {
  private lastWrite = 0;
  private pending: { fraction: number; detail?: string | null } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    public job: JobRecord,
    readonly log: Logger,
    readonly tmpDir: string,
  ) {}

  get id() {
    return this.job.id;
  }

  /** Enter a stage (progress within it resets to 0). */
  stage(stage: JobStage, detail: string | null = null) {
    this.flushPending();
    this.job = jobs.update(this.job.id, { stage, stageProgress: 0, detail });
    this.log.info(`Stage: ${stage}${detail ? ` (${detail})` : ""}`);
  }

  /** Report 0–1 progress within the current stage; writes are throttled. */
  progress(fraction: number, detail?: string | null) {
    this.pending = { fraction: Math.max(0, Math.min(1, fraction)), detail };
    const since = Date.now() - this.lastWrite;
    if (since >= 400) this.flushPending();
    else if (!this.timer) this.timer = setTimeout(() => this.flushPending(), 400 - since);
  }

  skip(stages: JobStage[]) {
    this.job = jobs.update(this.job.id, { skippedStages: [...new Set([...this.job.skippedStages, ...stages])] });
  }

  setVideo(videoId: string) {
    this.job = jobs.update(this.job.id, { videoId });
  }

  flushPending() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending) return;
    const { fraction, detail } = this.pending;
    this.pending = null;
    this.lastWrite = Date.now();
    this.job = jobs.update(this.job.id, {
      stageProgress: fraction,
      ...(detail !== undefined ? { detail } : {}),
    });
  }
}

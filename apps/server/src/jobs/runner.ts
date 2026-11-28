/**
 * In-process job queue. Jobs are persisted in SQLite, so anything queued or
 * running when the server stops is resumed on the next start; every step's
 * output is cached, so resuming doesn't repeat paid AI calls.
 */
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { jobs, type JobRecord } from "../db/jobs.js";
import { tracks } from "../db/tracks.js";
import { describeError, toJobError } from "../errors.js";
import { createLogger } from "../logger.js";
import { ensureDir, paths } from "../storage/paths.js";
import { JobContext } from "./context.js";
import { dub } from "./dub.js";
import { ingest } from "./ingest.js";

const logger = createLogger("jobs");

class JobRunner {
  private queue: string[] = [];
  private active = new Set<string>();

  start() {
    for (const job of jobs.listUnfinished()) {
      logger.info("Resuming unfinished job", { jobId: job.id, stage: job.stage });
      jobs.update(job.id, { status: "queued", stage: "queued", stageProgress: 0, detail: "Resuming", attempt: job.attempt });
      this.enqueue(job.id);
    }
    void cleanupStaleUploads();
  }

  enqueue(jobId: string) {
    if (!this.queue.includes(jobId) && !this.active.has(jobId)) this.queue.push(jobId);
    this.pump();
  }

  /** Re-run a failed job from the start (cached steps are skipped). */
  retry(job: JobRecord): JobRecord {
    const updated = jobs.update(job.id, {
      status: "queued",
      stage: "queued",
      stageProgress: 0,
      detail: null,
      error: null,
      attempt: job.attempt + 1,
    });
    this.enqueue(job.id);
    return updated;
  }

  private pump() {
    while (this.active.size < config.jobConcurrency && this.queue.length) {
      const id = this.queue.shift()!;
      this.active.add(id);
      void this.execute(id).finally(() => {
        this.active.delete(id);
        this.pump();
      });
    }
  }

  private async execute(jobId: string) {
    const job = jobs.get(jobId);
    if (!job || job.status === "succeeded") return;
    const log = logger.child(jobId);
    const tmpDir = ensureDir(paths.tmpDir(jobId));
    const ctx = new JobContext(jobs.update(jobId, { status: "running" }), log, tmpDir);
    const started = Date.now();
    log.info("Job started", { kind: job.kind, level: job.level, language: job.targetLanguage, attempt: job.attempt });
    try {
      const video = await ingest(ctx);
      const track = await dub(ctx, video, job.targetLanguage, job.level);
      ctx.flushPending();
      jobs.update(jobId, { status: "succeeded", stage: "done", stageProgress: 1, trackId: track.id, detail: null, error: null });
      log.info("Job succeeded", { trackId: track.id, seconds: Math.round((Date.now() - started) / 1000) });
      if (job.input.source === "upload") await rm(job.input.filePath, { force: true });
    } catch (err) {
      ctx.flushPending();
      const error = toJobError(err);
      log.error("Job failed", { code: error.code, error: describeError(err) });
      const current = jobs.get(jobId);
      jobs.update(jobId, { status: "failed", error, detail: null });
      if (current?.videoId) {
        const t = tracks.find(current.videoId, job.targetLanguage, job.level);
        if (t && t.status !== "ready") tracks.update(t.id, { status: "failed" });
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }
}

/** Uploads are kept after a failure so the job can be retried; expire them after a day. */
async function cleanupStaleUploads() {
  const dir = paths.uploadsDir();
  const cutoff = Date.now() - 24 * 3600_000;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, name);
    const s = await stat(file).catch(() => null);
    if (s && s.mtimeMs < cutoff) await rm(file, { force: true });
  }
}

export const runner = new JobRunner();

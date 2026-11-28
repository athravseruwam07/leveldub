import { EventEmitter } from "node:events";
import {
  overallProgress,
  type CefrLevel,
  type Job,
  type JobError,
  type JobKind,
  type JobStage,
  type JobStatus,
  type LanguageCode,
} from "@leveldub/shared";
import { nanoid } from "nanoid";
import { getDb, now } from "./database.js";

/** What a job was asked to process. */
export type JobInput =
  | { source: "youtube"; url: string; youtubeId: string }
  | { source: "upload"; filePath: string; originalName: string; sha256: string }
  | { source: "existing"; videoId: string };

export interface JobRecord extends Job {
  input: JobInput;
  stageProgress: number;
  skippedStages: JobStage[];
}

interface Row {
  id: string;
  video_id: string | null;
  kind: string;
  input_json: string;
  target_language: string;
  level: string;
  status: string;
  stage: string;
  stage_progress: number;
  progress: number;
  skipped_stages_json: string;
  detail: string | null;
  error_json: string | null;
  track_id: string | null;
  attempt: number;
  created_at: string;
  updated_at: string;
}

function fromRow(r: Row): JobRecord {
  return {
    id: r.id,
    videoId: r.video_id,
    kind: r.kind as JobKind,
    input: JSON.parse(r.input_json) as JobInput,
    targetLanguage: r.target_language as LanguageCode,
    level: r.level as CefrLevel,
    status: r.status as JobStatus,
    stage: r.stage as JobStage,
    stageProgress: r.stage_progress,
    progress: r.progress,
    skippedStages: JSON.parse(r.skipped_stages_json) as JobStage[],
    detail: r.detail,
    error: r.error_json ? (JSON.parse(r.error_json) as JobError) : null,
    trackId: r.track_id,
    attempt: r.attempt,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toJobDto(j: JobRecord): Job {
  const { input: _input, stageProgress: _sp, skippedStages: _sk, ...dto } = j;
  return dto;
}

/** Emits "job" with the updated JobRecord whenever a job changes. */
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(0);

export const jobs = {
  get(id: string): JobRecord | null {
    const r = getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
    return r ? fromRow(r) : null;
  },

  latestForVideo(videoId: string): JobRecord | null {
    const r = getDb()
      .prepare("SELECT * FROM jobs WHERE video_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(videoId) as Row | undefined;
    return r ? fromRow(r) : null;
  },

  /** An unfinished job doing the same work, so duplicate submissions share it. */
  findActive(opts: { videoId?: string; youtubeId?: string; sha256?: string; language: string; level: string }) {
    const rows = getDb()
      .prepare(
        "SELECT * FROM jobs WHERE status IN ('queued','running') AND target_language = ? AND level = ? ORDER BY created_at DESC",
      )
      .all(opts.language, opts.level) as unknown as Row[];
    return (
      rows.map(fromRow).find((j) => {
        if (opts.videoId && j.videoId === opts.videoId) return true;
        if (opts.youtubeId && j.input.source === "youtube" && j.input.youtubeId === opts.youtubeId) return true;
        if (opts.sha256 && j.input.source === "upload" && j.input.sha256 === opts.sha256) return true;
        return false;
      }) ?? null
    );
  },

  listUnfinished(): JobRecord[] {
    return (
      getDb()
        .prepare("SELECT * FROM jobs WHERE status IN ('queued','running') ORDER BY created_at")
        .all() as unknown as Row[]
    ).map(fromRow);
  },

  create(opts: {
    kind: JobKind;
    input: JobInput;
    videoId: string | null;
    targetLanguage: LanguageCode;
    level: CefrLevel;
    skippedStages?: JobStage[];
  }): JobRecord {
    const id = `job_${nanoid(12)}`;
    const t = now();
    getDb()
      .prepare(
        `INSERT INTO jobs (id, video_id, kind, input_json, target_language, level, status, stage, skipped_stages_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', 'queued', ?, ?, ?)`,
      )
      .run(
        id,
        opts.videoId,
        opts.kind,
        JSON.stringify(opts.input),
        opts.targetLanguage,
        opts.level,
        JSON.stringify(opts.skippedStages ?? []),
        t,
        t,
      );
    const job = this.get(id)!;
    jobEvents.emit("job", job);
    return job;
  },

  update(
    id: string,
    patch: Partial<{
      videoId: string | null;
      status: JobStatus;
      stage: JobStage;
      stageProgress: number;
      detail: string | null;
      error: JobError | null;
      trackId: string | null;
      attempt: number;
      skippedStages: JobStage[];
    }>,
  ): JobRecord {
    const current = this.get(id);
    if (!current) throw new Error(`Job ${id} not found`);
    const next = { ...current, ...patch };
    const progress =
      next.status === "succeeded" ? 1 : overallProgress(next.stage, next.stageProgress, next.skippedStages);
    getDb()
      .prepare(
        `UPDATE jobs SET video_id = ?, status = ?, stage = ?, stage_progress = ?, progress = ?, skipped_stages_json = ?,
           detail = ?, error_json = ?, track_id = ?, attempt = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        next.videoId,
        next.status,
        next.stage,
        next.stageProgress,
        // Progress never moves backwards within an attempt.
        patch.attempt !== undefined || next.status === "queued" ? progress : Math.max(progress, current.progress),
        JSON.stringify(next.skippedStages),
        next.detail,
        next.error ? JSON.stringify(next.error) : null,
        next.trackId,
        next.attempt,
        now(),
        id,
      );
    const job = this.get(id)!;
    jobEvents.emit("job", job);
    return job;
  },
};

/**
 * Processing stages, in order, with the share of total progress each one
 * accounts for. The server reports progress within a stage; the overall
 * figure is derived from these weights so the bar moves honestly.
 */
import { LANGUAGES, type LanguageCode } from "./languages.js";

export const JOB_STAGES = [
  "queued",
  "loading_video",
  "extracting_audio",
  "transcribing",
  "adapting",
  "generating_speech",
  "synchronizing",
  "preparing_playback",
  "done",
] as const;

export type JobStage = (typeof JOB_STAGES)[number];

export interface StageInfo {
  stage: JobStage;
  label: string;
  /** Relative weight of the stage in overall progress. */
  weight: number;
}

export const STAGES: Record<JobStage, StageInfo> = {
  queued: { stage: "queued", label: "Waiting to start", weight: 0 },
  loading_video: { stage: "loading_video", label: "Loading video", weight: 12 },
  extracting_audio: { stage: "extracting_audio", label: "Extracting audio", weight: 10 },
  transcribing: { stage: "transcribing", label: "Transcribing dialogue", weight: 15 },
  adapting: { stage: "adapting", label: "Adapting language difficulty", weight: 15 },
  generating_speech: { stage: "generating_speech", label: "Generating Spanish audio", weight: 28 },
  synchronizing: { stage: "synchronizing", label: "Synchronizing audio and subtitles", weight: 14 },
  preparing_playback: { stage: "preparing_playback", label: "Preparing playback", weight: 6 },
  done: { stage: "done", label: "Ready", weight: 0 },
};

/** A stage's label for a job dubbing into `language` ("Generating French audio"). */
export function stageLabel(stage: JobStage, language: LanguageCode): string {
  const label = STAGES[stage].label;
  return stage === "generating_speech" ? label.replace("Spanish", LANGUAGES[language].name) : label;
}

/** Stages shown to the user as a checklist (excludes queued/done). */
export const VISIBLE_STAGES: JobStage[] = JOB_STAGES.filter((s) => s !== "queued" && s !== "done");

/** Overall 0–1 progress given the current stage and progress within it. */
export function overallProgress(stage: JobStage, stageProgress: number, skipped: JobStage[] = []): number {
  if (stage === "done") return 1;
  if (stage === "queued") return 0;
  const active = VISIBLE_STAGES.filter((s) => !skipped.includes(s));
  const total = active.reduce((sum, s) => sum + STAGES[s].weight, 0);
  let before = 0;
  for (const s of active) {
    if (s === stage) break;
    before += STAGES[s].weight;
  }
  const current = active.includes(stage) ? STAGES[stage].weight * Math.min(Math.max(stageProgress, 0), 1) : 0;
  return total === 0 ? 0 : (before + current) / total;
}

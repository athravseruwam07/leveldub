/**
 * Turning a request into work. Reuses everything already done: a finished
 * track is returned immediately, an identical running job is shared, and a
 * known video skips straight to generating the requested level.
 */
import type { CefrLevel, CreateJobResponse, JobStage, LanguageCode } from "@leveldub/shared";
import { jobs, toJobDto, type JobInput } from "../db/jobs.js";
import { segments } from "../db/segments.js";
import { tracks } from "../db/tracks.js";
import { videos, type VideoRecord } from "../db/videos.js";
import { runner } from "../jobs/runner.js";

const INGEST_STAGES: JobStage[] = ["loading_video", "extracting_audio", "transcribing"];

function ingested(video: VideoRecord | null): video is VideoRecord {
  return !!video && video.ingestStatus === "ready" && segments.listForVideo(video.id).length > 0;
}

/** A job record for work that was already finished, so clients get one shape. */
function completedJob(video: VideoRecord, trackId: string, language: LanguageCode, level: CefrLevel) {
  const job = jobs.create({ kind: "dub", input: { source: "existing", videoId: video.id }, videoId: video.id, targetLanguage: language, level });
  return jobs.update(job.id, { status: "succeeded", stage: "done", stageProgress: 1, trackId, skippedStages: INGEST_STAGES });
}

export function submit(opts: {
  input: JobInput;
  sourceKey: string | null;
  language: LanguageCode;
  level: CefrLevel;
}): CreateJobResponse {
  const { language, level } = opts;
  const video =
    opts.input.source === "existing" ? videos.get(opts.input.videoId) : opts.sourceKey ? videos.findBySourceKey(opts.sourceKey) : null;

  if (video) {
    const track = tracks.find(video.id, language, level);
    if (track?.status === "ready") return { job: toJobDto(completedJob(video, track.id, language, level)), reused: true };
  }

  const active = jobs.findActive({
    videoId: video?.id,
    youtubeId: opts.input.source === "youtube" ? opts.input.youtubeId : undefined,
    sha256: opts.input.source === "upload" ? opts.input.sha256 : undefined,
    language,
    level,
  });
  if (active) return { job: toJobDto(active), reused: false };

  const known = ingested(video);
  const job = jobs.create({
    kind: known ? "dub" : "ingest_and_dub",
    input: known ? { source: "existing", videoId: video.id } : opts.input,
    videoId: video?.id ?? null,
    targetLanguage: language,
    level,
    skippedStages: known ? INGEST_STAGES : [],
  });
  runner.enqueue(job.id);
  return { job: toJobDto(job), reused: false };
}

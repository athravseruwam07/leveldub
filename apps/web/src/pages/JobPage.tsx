import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Check, Film, LoaderCircle, RefreshCw, SearchX, X } from "lucide-react";
import { STAGES, VISIBLE_STAGES, stageLabel, type Job, type JobStage, type LanguageCode, type VideoSummary } from "@leveldub/shared";
import { api, toRequestError } from "../api/client";
import { subscribeToJob, type JobFeedStatus } from "../api/jobEvents";
import { AppHeader } from "../components/AppHeader";
import { Button, ButtonLink } from "../components/Button";
import { Notice } from "../components/Notice";
import { ProgressBar } from "../components/ProgressBar";
import { StatusView } from "../components/StatusView";
import { cx } from "../lib/cx";
import { formatPercent, formatTime } from "../lib/format";
import { trackLabel } from "../lib/language";

const SUCCESS_PAUSE_MS = 900;

// The loading flight (three.js) only downloads when a job page needs it.
const FlightLoader = lazy(() => import("../components/loading/FlightLoader").then((m) => ({ default: m.FlightLoader })));

/** The flight needs WebGL and motion; without either, the step-by-step view is shown. */
function canShowFlight(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

export function JobPage() {
  const { jobId = "" } = useParams();
  const navigate = useNavigate();
  const [job, setJob] = useState<Job | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [feed, setFeed] = useState<JobFeedStatus>("connecting");
  const [subscription, setSubscription] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [video, setVideo] = useState<VideoSummary | null>(null);
  const fetchedVideoId = useRef<string | null>(null);
  const [flightAvailable, setFlightAvailable] = useState(canShowFlight);
  // The flight plays for every job that hasn't failed; a dub that already exists simply lands sooner.
  const flying = !!job && flightAvailable && job.status !== "failed";

  // Live updates (SSE, falling back to polling).
  useEffect(() => {
    if (!jobId) return;
    setNotFound(false);
    return subscribeToJob(jobId, {
      onJob: setJob,
      onStatus: setFeed,
      onNotFound: () => setNotFound(true),
    });
  }, [jobId, subscription]);

  // Video details once the job knows which video it is. Refreshed as stages
  // advance, since the title and poster arrive while the video loads.
  const videoId = job?.videoId ?? null;
  const stage = job?.stage ?? null;
  useEffect(() => {
    if (!videoId) return;
    const key = `${videoId}:${stage}`;
    if (fetchedVideoId.current === key) return;
    fetchedVideoId.current = key;
    const controller = new AbortController();
    let settled = false;
    api.getVideo(videoId, controller.signal).then(
      (summary) => {
        settled = true;
        setVideo(summary);
      },
      () => {
        settled = true;
        if (!controller.signal.aborted) fetchedVideoId.current = null; // try again on the next update
      },
    );
    return () => {
      if (!settled) fetchedVideoId.current = null;
      controller.abort();
    };
  }, [videoId, stage]);

  // Hand off to the player once the dub is ready. The flight lands first and
  // offers "Start watching"; the plain view goes straight on.
  const succeededTrack = job?.status === "succeeded" ? job.trackId : null;
  useEffect(() => {
    if (!succeededTrack || flying) return;
    const timer = setTimeout(() => navigate(`/watch/${succeededTrack}`, { replace: true }), SUCCESS_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [succeededTrack, flying, navigate]);

  const retry = async () => {
    if (!job) return;
    setRetrying(true);
    setRetryError(null);
    try {
      const updated = await api.retryJob(job.id);
      setJob(updated);
      setSubscription((n) => n + 1);
    } catch (raw) {
      setRetryError(toRequestError(raw).message);
    } finally {
      setRetrying(false);
    }
  };

  if (notFound) {
    return (
      <Shell>
        <StatusView
          icon={<SearchX className="size-5" strokeWidth={1.75} />}
          title="We couldn't find that job"
          actions={<ButtonLink to="/">Start a new video</ButtonLink>}
        >
          It may have been removed, or the link is incomplete.
        </StatusView>
      </Shell>
    );
  }

  if (!job) {
    return (
      <Shell>
        <div className="mx-auto max-w-xl px-4 py-16 sm:px-6">
          {feed === "reconnecting" ? (
            <StatusView
              icon={<LoaderCircle className="animate-spin-slow size-5" strokeWidth={1.75} />}
              title="Can't reach the server"
              actions={
                <ButtonLink to="/" variant="secondary">
                  Back to home
                </ButtonLink>
              }
            >
              We'll keep trying to reconnect. Make sure the LevelDub backend is running.
            </StatusView>
          ) : (
            <JobSkeleton />
          )}
        </div>
      </Shell>
    );
  }

  if (flying) {
    return (
      <Suspense fallback={<div className="fixed inset-0 bg-black" aria-busy="true" />}>
        <FlightLoader
          job={job}
          video={video}
          reconnecting={feed === "reconnecting"}
          onWatch={() => job.trackId && navigate(`/watch/${job.trackId}`, { replace: true })}
          onUnavailable={() => setFlightAvailable(false)}
        />
      </Suspense>
    );
  }

  const failed = job.status === "failed";
  const succeeded = job.status === "succeeded";
  const title = video?.video.title || "Your video";
  const poster = video?.video.posterUrl ?? null;
  const duration = video?.video.durationSec ?? 0;

  return (
    <Shell>
      <main className="mx-auto w-full max-w-xl px-4 pt-6 pb-20 sm:px-6 sm:pt-14">
        <div className="animate-rise-in flex items-start gap-4">
          <div className="relative hidden aspect-video w-32 shrink-0 overflow-hidden rounded-xl bg-ink-850 ring-1 ring-white/[0.06] min-[420px]:block">
            {poster ? (
              <img src={poster} alt="" className="size-full object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center text-ink-500">
                <Film className="size-5" strokeWidth={1.5} aria-hidden />
              </div>
            )}
          </div>
          <div className="min-w-0">
            <p className="mb-1.5 font-mono text-[11px] tracking-[0.06em] text-ink-400 uppercase">
              {trackLabel(job.targetLanguage, job.level)}
            </p>
            <h1 className="font-display text-[1.65rem] leading-tight font-bold tracking-[-0.02em] text-balance text-ink-50 sm:text-3xl">{title}</h1>
            {duration > 0 && <p className="tabular mt-1 text-sm text-ink-400">{formatTime(duration)}</p>}
          </div>
        </div>

        <section
          className="animate-rise-in mt-8 rounded-[1.5rem] bg-white/[0.03] p-5 ring-1 ring-white/10 [animation-delay:60ms] sm:p-7"
          aria-labelledby="progress-heading"
        >
          <div className="mb-3 flex items-baseline justify-between gap-4">
            <h2 id="progress-heading" className="text-[15px] font-semibold text-ink-50" aria-live="polite">
              {succeeded ? "Ready. Opening the player…" : failed ? "Something went wrong" : headline(job)}
            </h2>
            <span className={cx("tabular text-sm font-semibold", failed ? "text-danger" : succeeded ? "text-success" : "text-ink-200")}>
              {formatPercent(succeeded ? 1 : job.progress)}
            </span>
          </div>
          <ProgressBar
            value={succeeded ? 1 : job.progress}
            label="Overall progress"
            tone={failed ? "danger" : succeeded ? "success" : "accent"}
          />

          <ol className="mt-7 flex flex-col">
            {VISIBLE_STAGES.map((stage, i) => (
              <StageRow
                language={job.targetLanguage}
                key={stage}
                stage={stage}
                state={stageState(job, stage)}
                detail={job.stage === stage && !succeeded ? job.detail : null}
                last={i === VISIBLE_STAGES.length - 1}
              />
            ))}
          </ol>

          {feed === "reconnecting" && !failed && !succeeded && (
            <p className="mt-5 flex items-center gap-2 text-xs text-ink-400">
              <LoaderCircle className="animate-spin-slow size-3.5" aria-hidden />
              Connection lost. Reconnecting…
            </p>
          )}
        </section>

        {failed && (
          <div className="animate-rise-in mt-5 flex flex-col gap-4">
            <Notice tone="danger" title="We couldn't finish this dub">
              {job.error?.message ?? "The job failed for an unknown reason."}
            </Notice>
            {retryError && <Notice tone="danger">{retryError}</Notice>}
            <div className="flex flex-wrap gap-3">
              {job.error?.retryable && (
                <Button onClick={retry} disabled={retrying}>
                  <RefreshCw className={cx("size-4", retrying && "animate-spin")} strokeWidth={2} aria-hidden />
                  {retrying ? "Retrying…" : "Try again"}
                </Button>
              )}
              <ButtonLink to="/" variant={job.error?.retryable ? "secondary" : "primary"}>
                Try a different video
              </ButtonLink>
            </div>
          </div>
        )}

        {!failed && !succeeded && (
          <p className="mt-6 text-center text-[13px] leading-relaxed text-ink-500">
            You can leave this page. Processing continues, and the video will appear under Recent on the{" "}
            <Link to="/" className="text-ink-300 underline-offset-4 hover:underline">
              home page
            </Link>
            .
          </p>
        )}
      </main>
    </Shell>
  );
}

type StageState = "done" | "active" | "upcoming" | "failed";

function stageState(job: Job, stage: JobStage): StageState {
  if (job.status === "succeeded" || job.stage === "done") return "done";
  const current = VISIBLE_STAGES.indexOf(job.stage);
  const index = VISIBLE_STAGES.indexOf(stage);
  if (current < 0) return "upcoming"; // queued
  if (index < current) return "done";
  if (index === current) return job.status === "failed" ? "failed" : "active";
  return "upcoming";
}

function headline(job: Job): string {
  if (job.status === "queued" || job.stage === "queued") return STAGES.queued.label;
  return `${stageLabel(job.stage, job.targetLanguage)}…`;
}

function StageRow({
  stage,
  state,
  detail,
  last,
  language,
}: {
  stage: JobStage;
  state: StageState;
  detail: string | null;
  last: boolean;
  language: LanguageCode;
}) {
  return (
    <li className="relative flex gap-3.5 pb-4 last:pb-0">
      {!last && (
        <span
          aria-hidden
          className={cx(
            "absolute top-6 bottom-0 left-[11px] w-px transition-colors duration-300",
            state === "done" ? "bg-accent/40" : "bg-white/[0.08]",
          )}
        />
      )}
      <span
        className={cx(
          "relative z-10 flex size-[23px] shrink-0 items-center justify-center rounded-full transition-colors duration-300",
          state === "done" && "bg-accent text-accent-ink",
          state === "active" && "bg-accent/15 text-accent ring-1 ring-accent/50",
          state === "upcoming" && "bg-ink-900 ring-1 ring-white/15",
          state === "failed" && "bg-danger/15 text-danger ring-1 ring-danger/50",
        )}
        aria-hidden
      >
        {state === "done" && <Check className="size-3.5" strokeWidth={3} />}
        {state === "active" && <LoaderCircle className="animate-spin-slow size-3.5" strokeWidth={2.5} />}
        {state === "failed" && <X className="size-3.5" strokeWidth={3} />}
      </span>
      <div className="min-w-0 pt-px">
        <p
          className={cx(
            "text-sm transition-colors duration-300",
            state === "active" && "font-semibold text-ink-50",
            state === "done" && "text-ink-300",
            state === "upcoming" && "text-ink-500",
            state === "failed" && "font-semibold text-danger",
          )}
        >
          {stageLabel(stage, language)}
          <span className="sr-only">
            {state === "done" ? " (done)" : state === "active" ? " (in progress)" : state === "failed" ? " (failed)" : ""}
          </span>
        </p>
        {detail && state === "active" && <p className="tabular animate-fade-in text-[13px] text-ink-400">{detail}</p>}
      </div>
    </li>
  );
}

function JobSkeleton() {
  return (
    <div className="animate-fade-in" aria-busy="true" aria-label="Loading job">
      <div className="h-3 w-40 rounded bg-white/[0.06]" />
      <div className="mt-3 h-8 w-3/4 rounded bg-white/[0.06]" />
      <div className="mt-8 h-72 rounded-[1.5rem] bg-ink-900 ring-1 ring-white/[0.06]" />
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <AppHeader />
      {children}
    </div>
  );
}

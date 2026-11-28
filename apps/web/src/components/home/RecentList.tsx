import { Link } from "react-router";
import { Film } from "lucide-react";
import type { VideoSummary } from "@leveldub/shared";
import { cx } from "../../lib/cx";
import { formatPercent, formatRelative, formatTime } from "../../lib/format";
import { nativeName } from "../../lib/language";

/** Compact list of recently processed videos and their ready levels. */
export function RecentList({ videos }: { videos: VideoSummary[] }) {
  if (videos.length === 0) return null;
  return (
    <section aria-labelledby="recent-heading" className="animate-fade-in">
      <h2 id="recent-heading" className="mb-3 text-xs font-semibold tracking-[0.14em] text-ink-400 uppercase">
        Recent
      </h2>
      <ul className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
        {videos.map((summary) => (
          <RecentRow key={summary.video.id} summary={summary} />
        ))}
      </ul>
    </section>
  );
}

function RecentRow({ summary }: { summary: VideoSummary }) {
  const { video, tracks, latestJob } = summary;
  const ready = tracks
    .filter((t) => t.status === "ready")
    .sort((a, b) => a.language.localeCompare(b.language) || a.level.localeCompare(b.level));
  const jobActive = latestJob && (latestJob.status === "queued" || latestJob.status === "running");
  const jobFailed = latestJob?.status === "failed";
  const primaryHref = ready[0] ? `/watch/${ready[0].id}` : latestJob ? `/jobs/${latestJob.id}` : null;
  const source = video.sourceType === "youtube" ? "YouTube" : "Upload";

  return (
    <li className="group relative flex items-center gap-3 py-3 sm:gap-4">
      <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-ink-800 ring-1 ring-white/[0.06] sm:w-28">
        {video.posterUrl ? (
          <img src={video.posterUrl} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-ink-500">
            <Film className="size-5" strokeWidth={1.5} aria-hidden />
          </div>
        )}
        {video.durationSec > 0 && (
          <span className="tabular absolute right-1 bottom-1 rounded bg-black/75 px-1 text-[10px] font-semibold text-ink-50">
            {formatTime(video.durationSec)}
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          {primaryHref ? (
            <Link to={primaryHref} className="line-clamp-2 text-sm font-semibold text-ink-100 transition-colors hover:text-ink-50 sm:line-clamp-1">
              {video.title || video.sourceRef}
            </Link>
          ) : (
            <p className="line-clamp-2 text-sm font-semibold text-ink-100 sm:line-clamp-1">{video.title || video.sourceRef}</p>
          )}
          <p className="text-xs text-ink-500">
            {source} · {formatRelative(video.createdAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {ready.map((track) => (
            <Link
              key={track.id}
              to={`/watch/${track.id}`}
              aria-label={`Watch in ${nativeName(track.language)} at ${track.level}`}
              className="group/chip tabular inline-flex h-7 items-center gap-1 rounded-full bg-white/[0.06] px-2.5 text-xs font-semibold text-ink-100 ring-1 ring-white/[0.08] transition-colors duration-200 hover:bg-accent hover:text-accent-ink hover:ring-accent"
            >
              <span className="text-ink-400 transition-colors group-hover/chip:text-inherit">{track.language.toUpperCase()}</span>
              {track.level}
            </Link>
          ))}
          {jobActive && latestJob && (
            <Link
              to={`/jobs/${latestJob.id}`}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-accent ring-1 ring-accent/30 transition-colors hover:bg-accent/10"
            >
              <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
              {latestJob.level} · {latestJob.status === "queued" ? "Queued" : formatPercent(latestJob.progress)}
            </Link>
          )}
          {jobFailed && latestJob && (
            <Link
              to={`/jobs/${latestJob.id}`}
              className={cx(
                "inline-flex h-7 items-center rounded-full px-2.5 text-xs font-semibold text-danger ring-1 ring-danger/30 transition-colors hover:bg-danger/10",
              )}
            >
              {latestJob.level} · Failed
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}

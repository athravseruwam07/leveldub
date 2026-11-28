import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, Clock, SearchX, CircleExclamationPoint, WifiOff } from "lucide-react";
import type { PlaybackManifest } from "@leveldub/shared";
import { api } from "../api/client";
import { Brand } from "../components/Brand";
import { Button, ButtonLink } from "../components/Button";
import { StatusView } from "../components/StatusView";
import { useResource } from "../hooks/useResource";
import { SessionTracker } from "../learning/sessionTracker";
import type { LanguageLabels } from "../player/Controls";
import { PlayerProvider } from "../player/context";
import { PlayerFrame, type PlayerElementRefs } from "../player/PlayerFrame";
import { buildTimelines } from "../player/timeline";
import { usePlayerController } from "../player/usePlayerController";
import { cx } from "../lib/cx";
import { englishName, nativeName, trackLabel } from "../lib/language";
import { readPref, writePref } from "../lib/storage";
import { SidePanel } from "../watch/SidePanel";
import { TranscriptPanel } from "../watch/TranscriptPanel";

export function WatchPage() {
  const { trackId = "" } = useParams();
  const manifest = useResource((signal) => api.getPlayback(trackId, signal), [trackId]);

  if (manifest.status === "loading") return <WatchSkeleton />;

  if (manifest.status === "error") {
    const { error } = manifest;
    return (
      <WatchShell>
        {error.notFound ? (
          <StatusView
            icon={<SearchX className="size-5" strokeWidth={1.75} />}
            title="This dub doesn't exist"
            actions={<ButtonLink to="/">Dub a video</ButtonLink>}
          >
            The link may be incomplete, or the video was removed.
          </StatusView>
        ) : error.unreachable ? (
          <StatusView
            icon={<WifiOff className="size-5" strokeWidth={1.75} />}
            title="Can't reach the server"
            actions={
              <>
                <Button onClick={manifest.reload}>Try again</Button>
                <ButtonLink to="/" variant="secondary">
                  Home
                </ButtonLink>
              </>
            }
          >
            Make sure the LevelDub backend is running, then try again.
          </StatusView>
        ) : (
          <StatusView
            tone="danger"
            icon={<CircleExclamationPoint className="size-5" strokeWidth={1.75} />}
            title="This video can't be played"
            actions={
              <>
                <Button onClick={manifest.reload}>Try again</Button>
                <ButtonLink to="/" variant="secondary">
                  Home
                </ButtonLink>
              </>
            }
          >
            {error.message}
          </StatusView>
        )}
      </WatchShell>
    );
  }

  const { data } = manifest;
  const notReady = data.track.status !== "ready" || !data.video.videoUrl;
  if (notReady) {
    const failed = data.track.status === "failed";
    return (
      <WatchShell>
        <StatusView
          tone={failed ? "danger" : "neutral"}
          icon={failed ? <CircleExclamationPoint className="size-5" strokeWidth={1.75} /> : <Clock className="size-5" strokeWidth={1.75} />}
          title={failed ? "This dub couldn't be created" : "This dub isn't ready yet"}
          actions={
            failed ? (
              <ButtonLink to="/">Try a different video</ButtonLink>
            ) : (
              <>
                <Button onClick={manifest.reload}>Check again</Button>
                <ButtonLink to="/" variant="secondary">
                  Home
                </ButtonLink>
              </>
            )
          }
        >
          <span className="font-medium text-ink-100">{data.video.title}</span>
          <br />
          {failed
            ? "Processing failed for this level. You can start it again from the home page."
            : "It's still being processed. You can follow its progress from Recent on the home page."}
        </StatusView>
      </WatchShell>
    );
  }

  return <WatchView key={data.track.id} manifest={data} />;
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function WatchView({ manifest }: { manifest: PlaybackManifest }) {
  const { video, track } = manifest;
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const refs = useMemo<PlayerElementRefs>(() => ({ container: containerRef, video: videoRef, audio: audioRef }), []);
  const timelines = useMemo(() => buildTimelines(manifest.segments, manifest.adaptedSegments), [manifest]);
  const labels = useMemo<LanguageLabels>(
    () => ({
      targetCode: track.language,
      targetName: nativeName(track.language),
      targetEnglishName: englishName(track.language),
      sourceCode: video.sourceLanguage,
      sourceName: englishName(video.sourceLanguage),
    }),
    [track.language, video.sourceLanguage],
  );

  const controller = usePlayerController(refs, timelines.lines, video.durationSec);
  const [panelCollapsed, setPanelCollapsed] = useState(() => readPref("panelCollapsed", isBool) ?? false);
  useEffect(() => writePref("panelCollapsed", panelCollapsed), [panelCollapsed]);

  // Learning analytics, observing the controller rather than the UI.
  useEffect(() => {
    if (!controller) return;
    const tracker = new SessionTracker({ trackId: track.id, controller });
    return () => tracker.destroy();
  }, [controller, track.id]);

  useEffect(() => {
    const previous = document.title;
    document.title = `${video.title} · LevelDub`;
    return () => {
      document.title = previous;
    };
  }, [video.title]);

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-[var(--header-h)] w-full max-w-[100rem] items-center gap-3 px-4 sm:gap-4 sm:px-6">
        <Link
          to="/"
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-ink-300 transition-colors hover:bg-white/5 hover:text-ink-50"
          aria-label="Back to home"
        >
          <ArrowLeft className="size-5" strokeWidth={1.75} />
        </Link>
        <div className="hidden sm:block">
          <Brand compact />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          <h1 className="truncate font-display text-base leading-tight font-normal text-ink-50 sm:text-xl">{video.title}</h1>
          <span className="w-fit shrink-0 rounded-full bg-accent/10 px-2.5 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-accent/25 sm:text-xs">
            {trackLabel(track.language, track.level)}
          </span>
        </div>
      </header>

      <main
        className={cx(
          "mx-auto grid w-full max-w-[100rem] gap-4 pb-10 sm:px-6 lg:gap-5",
          panelCollapsed ? "lg:grid-cols-[minmax(0,1fr)_3.5rem]" : "lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]",
        )}
      >
        <div className="min-w-0">
          <PlayerFrame manifest={manifest} timelines={timelines} labels={labels} refs={refs} controller={controller} />
          <ShortcutHints />
        </div>

        <div
          className={cx(
            "min-h-0 px-4 sm:px-0 lg:sticky lg:top-4 lg:self-start",
            panelCollapsed ? "h-auto lg:h-[calc(100dvh-var(--header-h)-1.5rem)]" : "h-[26rem] lg:h-[calc(100dvh-var(--header-h)-1.5rem)]",
          )}
        >
          {controller ? (
            <PlayerProvider controller={controller}>
              <SidePanel
                collapsed={panelCollapsed}
                onCollapsedChange={setPanelCollapsed}
                views={[
                  {
                    id: "transcript",
                    label: "Transcript",
                    meta: `${timelines.lines.length} lines`,
                    content: (
                      <TranscriptPanel lines={timelines.lines} targetLang={track.language} sourceLang={video.sourceLanguage} />
                    ),
                  },
                ]}
              />
            </PlayerProvider>
          ) : (
            <div className="h-full rounded-panel bg-ink-900 ring-1 ring-white/[0.06]" />
          )}
        </div>
      </main>
    </div>
  );
}

const HINTS: Array<[string, string]> = [
  ["Space", "Play"],
  ["← →", "5 s"],
  ["⇧ ← →", "Line"],
  ["R", "Replay"],
  ["S / E", "Subtitles"],
  ["A", "Audio"],
  ["F", "Full screen"],
];

/** Static reminder of the keyboard shortcuts (hidden on touch screens). */
function ShortcutHints() {
  return (
    <p className="mt-3 hidden flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-xs text-ink-500 [@media(hover:hover)]:flex">
      {HINTS.map(([key, label]) => (
        <span key={key} className="inline-flex items-center gap-1.5">
          <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-sans text-[11px] font-semibold text-ink-300 ring-1 ring-white/[0.06]">
            {key}
          </kbd>
          {label}
        </span>
      ))}
    </p>
  );
}

function WatchShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-[var(--header-h)] w-full max-w-6xl items-center px-4 sm:px-6">
        <Brand />
      </header>
      {children}
    </div>
  );
}

function WatchSkeleton() {
  return (
    <div className="min-h-dvh" aria-busy="true" aria-label="Loading video">
      <header className="mx-auto flex h-[var(--header-h)] w-full max-w-[100rem] items-center gap-4 px-4 sm:px-6">
        <div className="size-9 rounded-full bg-white/[0.05]" />
        <div className="h-5 w-56 max-w-[50%] rounded bg-white/[0.06]" />
      </header>
      <div className="mx-auto grid w-full max-w-[100rem] gap-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)] lg:gap-5">
        <div className="animate-fade-in aspect-video w-full bg-ink-900 sm:rounded-panel" />
        <div className="mx-4 h-[26rem] rounded-panel bg-ink-900 sm:mx-0 lg:h-[calc(100dvh-var(--header-h)-1.5rem)]" />
      </div>
    </div>
  );
}

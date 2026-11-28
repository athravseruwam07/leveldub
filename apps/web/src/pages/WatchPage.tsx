import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ArrowLeft, Clock, SearchX, CircleExclamationPoint, WifiOff } from "lucide-react";
import type { LiveCommand, PlaybackManifest } from "@leveldub/shared";
import { api } from "../api/client";
import { Brand } from "../components/Brand";
import { Button, ButtonLink } from "../components/Button";
import { StatusView } from "../components/StatusView";
import { useResource } from "../hooks/useResource";
import { SessionTracker } from "../learning/sessionTracker";
import type { LanguageLabels } from "../player/Controls";
import { PlayerProvider } from "../player/context";
import { PlayerFrame, type PlayerElementRefs } from "../player/PlayerFrame";
import type { PlayerState } from "../player/PlayerController";
import { buildTimelines, type Timelines } from "../player/timeline";
import { usePlayerController } from "../player/usePlayerController";
import { LevelMenu } from "../difficulty/LevelMenu";
import { useDifficulty } from "../difficulty/useDifficulty";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { RecommendationBar } from "../insights/RecommendationBar";
import { useRecommendation } from "../insights/useRecommendation";
import { LiveChannel } from "../live/liveChannel";
import { cx } from "../lib/cx";
import { englishName, nativeName } from "../lib/language";
import { readPref, writePref } from "../lib/storage";
import { AnswerCard } from "../tutor/AnswerCard";
import { TutorPanel } from "../tutor/TutorPanel";
import { useTutor } from "../tutor/useTutor";
import { PushToTalkContext, usePushToTalk } from "../tutor/pushToTalk";
import { SidePanel } from "../watch/SidePanel";
import { TranscriptPanel } from "../watch/TranscriptPanel";
import { QUIZ_ENABLED } from "../lib/features";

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
const noopSubscribe = () => () => undefined;

interface TrackView {
  manifest: PlaybackManifest;
  timelines: Timelines;
}

function WatchView({ manifest: initialManifest }: { manifest: PlaybackManifest }) {
  // The track can change mid-video (difficulty switch) without remounting the player.
  const [view, setView] = useState<TrackView>(() => ({
    manifest: initialManifest,
    timelines: buildTimelines(initialManifest.segments, initialManifest.adaptedSegments, initialManifest.track.language),
  }));
  const { manifest, timelines } = view;
  const { video, track } = manifest;
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const refs = useMemo<PlayerElementRefs>(() => ({ container: containerRef, video: videoRef, audio: audioRef }), []);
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

  const [sessionId, setSessionId] = useState<string | null>(null);
  const contextRef = useRef({ sessionId, trackId: track.id, level: track.level });
  contextRef.current = { sessionId, trackId: track.id, level: track.level };
  const getContext = useCallback(() => contextRef.current, []);

  const controller = usePlayerController(refs, { lines: timelines.lines, audioUrl: track.audioUrl }, video.durationSec, getContext);
  const [panelCollapsed, setPanelCollapsed] = useState(() => readPref("panelCollapsed", isBool) ?? false);
  useEffect(() => writePref("panelCollapsed", panelCollapsed), [panelCollapsed]);

  // Learning analytics, observing the controller rather than the UI. One
  // session per page: it carries on across level switches.
  const trackerRef = useRef<SessionTracker | null>(null);
  const initialTrackId = useRef(track.id);
  useEffect(() => {
    if (!controller) return;
    const tracker = new SessionTracker({ trackId: initialTrackId.current, controller, onSession: (s) => setSessionId(s.id) });
    trackerRef.current = tracker;
    return () => {
      tracker.destroy();
      if (trackerRef.current === tracker) trackerRef.current = null;
    };
  }, [controller]);

  // Honour ?t=<seconds> (e.g. "Rewatch tricky lines" from a quiz).
  useEffect(() => {
    const el = videoRef.current;
    if (!controller || !el) return;
    const t = Number(new URLSearchParams(window.location.search).get("t"));
    if (!Number.isFinite(t) || t <= 0) return;
    const seek = () => controller.dispatch({ type: "seek", time: t });
    if (el.readyState >= 1) {
      seek();
      return;
    }
    el.addEventListener("loadedmetadata", seek, { once: true });
    return () => el.removeEventListener("loadedmetadata", seek);
  }, [controller]);

  /** Swaps in another level of this video at the same moment and play state. */
  const switchTrack = useCallback(
    (next: PlaybackManifest) => {
      const nextTimelines = buildTimelines(next.segments, next.adaptedSegments, next.track.language);
      controller?.loadTrack({ lines: nextTimelines.lines, audioUrl: next.track.audioUrl });
      setView({ manifest: next, timelines: nextTimelines });
      // Bypass the router on purpose: a route change would reload the page's data.
      window.history.replaceState(window.history.state, "", `/watch/${encodeURIComponent(next.track.id)}`);
    },
    [controller],
  );

  const difficulty = useDifficulty({ controller, sessionId, manifest, onSwitch: switchTrack });

  const refreshInsights = useRef<() => void>(() => undefined);
  const tutor = useTutor(controller, sessionId, () => refreshInsights.current());
  // Hold T (or the mic in the player bar) to ask the tutor about this moment.
  const pushToTalk = usePushToTalk(!!controller, {
    onStart: tutor.listen,
    onRecorded: tutor.askAudio,
    onAbort: tutor.stopListening,
  });
  const recommendation = useRecommendation(sessionId, track.level, (rec) =>
    trackerRef.current?.track("recommendation_shown", { level: rec.level, direction: rec.direction, reason: rec.reason, from: contextRef.current.level }),
  );
  refreshInsights.current = recommendation.refresh;

  // Live channel: voice commands, tutor cards and level changes pushed by the server.
  const trackIdRef = useRef(track.id);
  trackIdRef.current = track.id;
  const onCommand = useRef<(command: LiveCommand) => void>(() => undefined);
  onCommand.current = (command) => {
    switch (command.type) {
      case "action":
        controller?.dispatch(command.action, {
          source: command.source,
          label: command.source === "voiceos" ? command.label : null,
        });
        break;
      case "tutor_thinking":
      case "tutor_answer":
      case "tutor_failed":
        tutor.handleCommand(command);
        break;
      case "difficulty":
        difficulty.apply(command.change, command.source);
        break;
    }
  };
  useEffect(() => {
    if (!controller || !sessionId) return;
    const channel = new LiveChannel({
      sessionId,
      controller,
      getTrackId: () => trackIdRef.current,
      onCommand: (command) => onCommand.current(command),
    });
    return () => channel.destroy();
  }, [controller, sessionId]);

  // The quiz is offered at the end, and from the Tutor tab once half the video has been watched.
  const [halfWatched, setHalfWatched] = useState(false);
  useEffect(() => {
    if (!controller) return;
    let unsubscribe: (() => void) | null = null;
    const check = (s: PlayerState) => {
      if (s.duration > 0 && s.currentTime / s.duration >= 0.5) {
        setHalfWatched(true);
        unsubscribe?.();
        unsubscribe = null;
        return true;
      }
      return false;
    };
    if (!check(controller.getState())) unsubscribe = controller.subscribe(check);
    return () => unsubscribe?.();
  }, [controller]);
  const startQuiz = useMemo(
    () => (QUIZ_ENABLED && sessionId ? () => navigate(`/quiz/new?session=${encodeURIComponent(sessionId)}`) : null),
    [sessionId, navigate],
  );

  // The tutor bubble is always over the video; the full answer opens over it
  // when there's room (or in fullscreen), below it on phones.
  const wide = useMediaQuery("(min-width: 640px)");
  const fullscreen = useSyncExternalStore(
    controller ? controller.subscribe : noopSubscribe,
    () => controller?.getState().fullscreen ?? false,
  );
  const cardInside = wide || fullscreen;
  // Below the video on phones: the tutor's details open here.
  const [inlineSlot, setInlineSlot] = useState<HTMLDivElement | null>(null);
  const card =
    tutor.card && controller ? (
      <AnswerCard
        key={tutor.card.thread}
        card={tutor.card}
        controller={controller}
        detailsOpen={tutor.detailsOpen}
        onOpenDetails={tutor.openDetails}
        onCloseDetails={tutor.closeDetails}
        onClose={tutor.close}
        onResume={tutor.resume}
        inlineSlot={cardInside ? null : inlineSlot}
        targetLang={track.language}
        sourceLang={video.sourceLanguage}
      />
    ) : null;

  useEffect(() => {
    const previous = document.title;
    document.title = `${video.title} · LevelDub`;
    return () => {
      document.title = previous;
    };
  }, [video.title]);

  return (
    <PushToTalkContext.Provider value={pushToTalk}>
    <div className="animate-page-in min-h-dvh">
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
          <h1 className="truncate font-display text-base leading-tight font-semibold tracking-[-0.01em] text-ink-50 sm:text-xl">{video.title}</h1>
          <LevelMenu
            language={track.language}
            level={track.level}
            siblings={manifest.siblingTracks}
            difficulty={difficulty}
            canGenerate={sessionId !== null}
          />
        </div>
      </header>

      <main
        className={cx(
          "mx-auto grid w-full max-w-[100rem] gap-4 pb-10 sm:px-6 lg:gap-5",
          panelCollapsed ? "lg:grid-cols-[minmax(0,1fr)_3.5rem]" : "lg:grid-cols-[minmax(0,1fr)_minmax(20rem,24rem)]",
        )}
      >
        <div className="min-w-0">
          <PlayerFrame
            manifest={manifest}
            timelines={timelines}
            labels={labels}
            refs={refs}
            controller={controller}
            overlay={card}
            onQuiz={startQuiz}
            liftSubtitles={!!tutor.card && !(tutor.detailsOpen && tutor.card.phase === "answer" && cardInside)}
            quietSubtitles={cardInside && tutor.detailsOpen && tutor.card?.phase === "answer" && tutor.card.answer.line !== null}
          />
          {!cardInside && <div ref={setInlineSlot} />}
          {recommendation.recommendation && (
            <RecommendationBar
              recommendation={recommendation.recommendation}
              onDismiss={recommendation.dismiss}
              onSwitch={() => {
                if (!recommendation.recommendation) return;
                difficulty.request({ level: recommendation.recommendation.level });
                recommendation.dismiss();
              }}
            />
          )}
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
                  {
                    id: "tutor",
                    label: "Tutor",
                    meta: tutor.history.length > 0 ? `${tutor.history.length}` : undefined,
                    content: (
                      <TutorPanel
                        tutor={tutor}
                        lines={timelines.lines}
                        targetLang={track.language}
                        sourceLang={video.sourceLanguage}
                        onQuiz={halfWatched ? startQuiz : null}
                      />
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
    </PushToTalkContext.Provider>
  );
}

const HINTS: Array<[string, string]> = [
  ["Hold T", "Ask"],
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
    <div className="animate-page-in min-h-dvh">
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

/**
 * The loading screen while a dub is made: a short boarding-and-takeoff
 * intro, then a night globe where the jet flies home → the destination at
 * the pace of the real job, and lands when the dub is ready.
 *
 * Loaded lazily (three.js is large). If WebGL isn't available the page falls
 * back to the step-by-step progress view.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, Volume2, VolumeX } from "lucide-react";
import { CEFR, stageLabel, type Job, type JobStage, type VideoSummary } from "@leveldub/shared";
import { Brand } from "../Brand";
import { cx } from "../../lib/cx";
import { formatPercent, formatTime } from "../../lib/format";
import { destinationFor } from "./destinations";
import { FlightScene, type FlightLabels, type FlightUi } from "./FlightScene";

interface FlightLoaderProps {
  job: Job;
  video: VideoSummary | null;
  /** The live job feed dropped and is reconnecting. */
  reconnecting: boolean;
  onWatch: () => void;
  /** The 3D scene couldn't start; show the plain progress view instead. */
  onUnavailable: () => void;
}

const TEXTURES = { lights: "/loading/earth-lights.png", day: "/loading/earth-day.jpg", spec: "/loading/earth-spec.jpg" };
const FLIGHT = "LD-204";
const SEAT = "12A";
const INTRO_PHASES: FlightUi["phase"][] = ["walk", "arm", "ticket", "pullout", "roll", "climb"];

/** Fade to black before the player takes over. */
const LEAVE_MS = 650;

/** The three things the in-flight panel tracks, mapped from the pipeline's stages. */
const STEPS = ["Transcribing", "Simplifying", "Voicing"] as const;
function stepIndex(job: Job): number {
  if (job.status === "succeeded") return STEPS.length;
  const order: Partial<Record<JobStage, number>> = {
    queued: 0,
    loading_video: 0,
    extracting_audio: 0,
    transcribing: 0,
    adapting: 1,
    generating_speech: 2,
    synchronizing: 2,
    preparing_playback: 2,
  };
  return order[job.stage] ?? 0;
}

export function FlightLoader({ job, video, reconnecting, onWatch, onUnavailable }: FlightLoaderProps) {
  const dest = destinationFor(job.targetLanguage);
  const level = CEFR[job.level];
  const title = video?.video.title || "Your video";
  const duration = video?.video.durationSec ?? 0;
  const done = job.status === "succeeded";

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const whiteRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<FlightScene | null>(null);
  const [ui, setUi] = useState<FlightUi | null>(null);
  const [labels, setLabels] = useState<FlightLabels | null>(null);
  const [size, setSize] = useState({ w: 1440, h: 900 });
  const [sound, setSound] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;

  // Start the scene once; it lives as long as the page.
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const scene = new FlightScene(canvas, {
      destination: dest,
      textures: TEXTURES,
      onUi: setUi,
      onLabels: setLabels,
      onError: () => unavailable.current(),
    });
    scene.setWhiteout(whiteRef.current);
    const measure = () => {
      const r = root.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
      scene.resize(r.width, r.height);
    };
    measure();
    if (!scene.start()) return;
    sceneRef.current = scene;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => {
      observer.disconnect();
      scene.dispose();
      sceneRef.current = null;
    };
    // The destination is fixed for a job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    sceneRef.current?.setProgress(job.progress, done);
  }, [job.progress, done]);

  const startWatching = () => {
    if (leaving) return;
    setLeaving(true);
    sceneRef.current?.setSound(false);
    setTimeout(onWatch, LEAVE_MS);
  };

  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    sceneRef.current?.setSound(next);
  };

  const intro = !ui || INTRO_PHASES.includes(ui.phase);
  const step = stepIndex(job);
  // The pass is designed at 780×310; scale it down to fit small screens.
  const ticketScale = Math.min(1, (size.w - 32) / 780, (size.h * 0.55) / 310);

  return (
    <div ref={rootRef} className="fixed inset-0 z-40 overflow-hidden bg-black text-ink-50" role="region" aria-label="Preparing your video">
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 block size-full" />
      {/* White flash bridging the takeoff and the globe (opacity driven per frame). */}
      <div
        ref={whiteRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-0"
        style={{ background: "radial-gradient(circle at 40% 45%, #FFFFFF, #EEF2F7 45%, #C9CED6 85%)" }}
      />

      <p className="sr-only" aria-live="polite">
        {done ? "Your video is ready." : `${stageLabel(job.stage, job.targetLanguage)}. ${formatPercent(job.progress)}.`}
      </p>

      {/* Boarding pass */}
      {ui?.tk && (
        <>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 animate-[fade-in_.85s_ease_both] backdrop-blur-[3px]"
            style={{ background: "radial-gradient(circle at 50% 50%, rgba(5,5,10,.15), rgba(5,5,10,.65) 75%)" }}
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div style={{ transform: `scale(${ticketScale})` }}>
              <BoardingPass dest={dest} levelCode={job.level} levelLabel={level.label} title={title} duration={duration} stamped={!!ui.st} />
            </div>
          </div>
        </>
      )}

      {/* Boarding announcement */}
      {ui?.sub && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[70px] animate-rise-in px-4 text-center">
          <p className="inline-flex items-center gap-3 text-[clamp(18px,2.2vw,26px)] font-semibold text-balance [text-shadow:0_2px_14px_rgba(0,0,0,.9)]">
            <Volume2 className="size-5 shrink-0" strokeWidth={2} aria-hidden />
            {dest.announce.text}
          </p>
          <p className="mt-1.5 text-[clamp(14px,1.4vw,17px)] text-ink-200 [text-shadow:0_2px_10px_rgba(0,0,0,.9)]">{dest.announce.en}</p>
        </div>
      )}

      {/* Top bar */}
      {intro && (
        <div className="absolute top-5 left-4 flex items-center gap-2.5 rounded-full border border-white/10 bg-black/60 px-3.5 py-2 font-mono text-[11px] tracking-[0.08em] text-ink-200 uppercase backdrop-blur-md sm:top-7 sm:left-10">
          <span className="size-2 rounded-full bg-ink-50 shadow-[0_0_12px_rgba(255,255,255,.8)]" aria-hidden />
          {FLIGHT} · {dest.upper} · {level.label} {job.level}
        </div>
      )}
      <div className="absolute top-5 right-4 flex gap-2 sm:top-7 sm:right-10">
        <OverlayButton onClick={toggleSound} label={sound ? "Turn sound off" : "Turn sound on"}>
          {sound ? <Volume2 className="size-4" strokeWidth={2} aria-hidden /> : <VolumeX className="size-4" strokeWidth={2} aria-hidden />}
          <span className="hidden sm:inline">{sound ? "Sound on" : "Sound off"}</span>
        </OverlayButton>
        {intro && (
          <OverlayButton onClick={() => sceneRef.current?.skipIntro()} label="Skip intro">
            Skip
          </OverlayButton>
        )}
      </div>

      {/* Globe: route, labels, in-flight panel */}
      {ui?.gu && (
        <>
          <div className="pointer-events-none absolute top-6 left-4 animate-rise-in sm:top-9 sm:left-12">
            <div className="pointer-events-auto">
              <Brand />
            </div>
            <h1 className="mt-5 font-display text-[clamp(28px,3.4vw,46px)] leading-[1.05] font-bold tracking-[-0.02em] text-ink-50 sm:mt-6">
              HOME → {dest.upper}
            </h1>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Pill strong>
                {level.label} · {job.level}
              </Pill>
            </div>
          </div>
          {labels && (
            <>
              <RouteLabel x={labels.home.x} y={labels.home.y} offset={14}>
                HOME
              </RouteLabel>
              <RouteLabel x={labels.dest.x} y={labels.dest.y} offset={16}>
                {dest.upper}
              </RouteLabel>
            </>
          )}
          <div className="absolute right-4 bottom-4 flex w-[min(340px,calc(100%-2rem))] animate-rise-in flex-col gap-3 rounded-2xl border border-white/10 bg-ink-900/85 p-5 backdrop-blur-md sm:right-12 sm:bottom-12">
            <div className="flex justify-between text-[13px] text-ink-400">
              <span>{reconnecting ? "Reconnecting…" : "In flight"}</span>
              <span className="tabular">{formatPercent(done ? 1 : job.progress)}</span>
            </div>
            <ol className="flex flex-col gap-2.5">
              {STEPS.map((name, i) => {
                const state = i < step ? "done" : i === step ? "active" : "upcoming";
                return (
                  <li key={name} className={cx("flex items-center gap-2.5 text-[15px]", state === "upcoming" ? "text-ink-500" : "text-ink-50")}>
                    <span
                      aria-hidden
                      className={cx(
                        "size-2.5 rounded-full",
                        state === "done" && "bg-ink-50 shadow-[0_0_10px_rgba(255,255,255,.9)]",
                        state === "active" && "animate-pulse bg-ink-200 shadow-[0_0_10px_rgba(255,255,255,.6)]",
                        state === "upcoming" && "bg-ink-700",
                      )}
                    />
                    {name}
                    <span className="sr-only">{state === "done" ? " (done)" : state === "active" ? " (in progress)" : ""}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        </>
      )}

      {/* Fade to black on the way to the player (drawn above everything). */}
      <div
        aria-hidden
        className={cx(
          "pointer-events-none absolute inset-0 z-50 bg-ink-950 transition-opacity ease-in-out",
          leaving ? "opacity-100" : "opacity-0",
        )}
        style={{ transitionDuration: `${LEAVE_MS}ms` }}
      />

      {/* Arrival */}
      {ui?.ar && (
        <>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 animate-rise-in"
            style={{ background: "radial-gradient(ellipse 760px 320px at 50% 47%, rgba(0,0,0,.82), rgba(0,0,0,.55) 55%, rgba(0,0,0,0) 100%)" }}
          />
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 animate-rise-in px-4 text-center">
            <p lang={job.targetLanguage} className="font-display text-[clamp(36px,5.6vw,68px)] leading-[1.05] font-bold tracking-[-0.02em] text-balance">
              {dest.welcome}
            </p>
            <p className="mt-2 text-[clamp(16px,1.6vw,20px)] text-ink-200 [text-shadow:0_2px_12px_#000]">{dest.welcomeEn} Your video is ready.</p>
            <button
              type="button"
              autoFocus
              disabled={leaving}
              onClick={startWatching}
              className="mt-7 inline-flex h-[50px] items-center gap-2 rounded-full bg-ink-50 px-6 text-base font-bold text-ink-950 shadow-[0_0_0_1px_#fff,0_0_18px_rgba(255,255,255,.75),0_0_48px_rgba(255,255,255,.35)] transition-transform duration-150 hover:scale-[1.03]"
            >
              Start watching
              <ArrowRight className="size-4" strokeWidth={2.4} aria-hidden />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function OverlayButton({ onClick, label, children }: { onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex h-10 items-center gap-2 rounded-full border border-white/10 bg-black/60 px-4 text-sm font-semibold text-ink-50 backdrop-blur-md transition-colors duration-150 hover:bg-white/10"
    >
      {children}
    </button>
  );
}

function Pill({ strong = false, children }: { strong?: boolean; children: ReactNode }) {
  return (
    <span
      className={cx(
        "rounded-full border bg-black/50 px-3 py-1.5 text-[13px]",
        strong ? "border-ink-50/80 font-semibold text-ink-50" : "border-white/15 text-ink-200",
      )}
    >
      {children}
    </span>
  );
}

function RouteLabel({ x, y, offset, children }: { x: number; y: number; offset: number; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute font-mono text-xs font-medium tracking-[0.14em] text-ink-50 [text-shadow:0_2px_8px_#000]"
      style={{ left: x, top: y, transform: `translate(-50%, ${offset}px)` }}
    >
      {children}
    </span>
  );
}

// ── Boarding pass ──────────────────────────────────────────────────────

const PASS_STYLE: CSSProperties = {
  background:
    "repeating-linear-gradient(90deg, rgba(255,255,255,.07) 0 1px, rgba(0,0,0,.035) 1px 3px), linear-gradient(125deg, #F4F4F4 0%, #BDBDBD 26%, #EDEDED 46%, #A4A4A4 68%, #E2E2E2 86%, #B8B8B8 100%)",
  boxShadow: "0 50px 110px rgba(0,0,0,.9), 0 0 0 1px rgba(255,255,255,.55), 0 0 60px rgba(255,255,255,.18)",
  animation: "ticket-in .85s cubic-bezier(.3,.7,.2,1) both",
};

interface BoardingPassProps {
  dest: ReturnType<typeof destinationFor>;
  levelCode: string;
  levelLabel: string;
  title: string;
  duration: number;
  stamped: boolean;
}

function BoardingPass({ dest, levelCode, levelLabel, title, duration, stamped }: BoardingPassProps) {
  return (
    <div className="relative flex h-[310px] w-[780px] rounded-[18px] text-[#0A0A0A]" style={PASS_STYLE}>
      <div className="flex min-w-0 flex-1 flex-col justify-between px-8 py-[26px]">
        <div className="flex items-center justify-between font-display">
          <span className="text-lg font-bold">LevelDub Air</span>
          <span className="text-xs tracking-[0.2em] text-[#3C3C3C]">BOARDING PASS · {FLIGHT}</span>
        </div>
        <div className="flex items-center gap-[26px] font-display">
          <div>
            <p className="text-[11px] tracking-[0.16em] text-[#3C3C3C]">FROM</p>
            <p className="text-[54px] leading-none font-bold">HOME</p>
          </div>
          <div className="relative h-0.5 flex-1" style={{ background: "repeating-linear-gradient(90deg, #0B0B12 0 6px, transparent 6px 12px)" }}>
            <svg className="absolute top-[-17px] left-1/2 -ml-[17px]" width="34" height="34" viewBox="0 0 24 24" aria-hidden>
              <path
                fill="#0A0A0A"
                transform="rotate(90 12 12)"
                d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z"
              />
            </svg>
          </div>
          <div>
            <p className="text-[11px] tracking-[0.16em] text-[#3C3C3C]">TO</p>
            <p className="text-[54px] leading-none font-bold">{dest.upper}</p>
          </div>
        </div>
        <div className="grid grid-cols-4 gap-4 text-[11px] tracking-[0.12em] text-[#3C3C3C]">
          <PassField label="PASSENGER" value="You" />
          <PassField label="FLIGHT" value={FLIGHT} />
          <PassField label="SEAT" value={SEAT} />
          <div className="relative">
            <PassField label="CLASS" value={levelLabel} />
            {stamped && (
              <div
                className="absolute -top-12 -left-[26px] flex h-[92px] w-32 flex-col items-center justify-center rounded-[10px] border-4 border-[#0A0A0A] bg-black/5 font-display text-[#0A0A0A] mix-blend-multiply"
                style={{ animation: "stamp-in .22s cubic-bezier(.3,1.4,.5,1) both" }}
              >
                <span className="text-[44px] leading-none font-bold">{levelCode}</span>
                <span className="text-[10px] font-bold tracking-[0.2em] uppercase">{levelLabel}</span>
              </div>
            )}
          </div>
        </div>
        <p className="truncate text-[13px] text-[#3C3C3C]">
          Now showing: <span className="font-semibold text-[#0B0B12]">{title}</span>
          {duration > 0 && <span className="tabular"> · {formatTime(duration)}</span>}
        </p>
      </div>
      <div className="relative flex w-[196px] flex-col justify-between border-l-2 border-dashed border-[#C4C4D2] px-[22px] py-[26px] font-display">
        <span aria-hidden className="absolute inset-y-0 right-0 w-2 rounded-r-[18px] bg-white/80 shadow-[0_0_14px_rgba(255,255,255,.7)]" />
        <div className="text-[11px] tracking-[0.16em] text-[#3C3C3C]">
          DESTINATION
          <p className="text-[30px] font-bold tracking-normal text-[#0B0B12]">{dest.code}</p>
        </div>
        <p className={cx("font-bold", dest.upper.length > 6 ? "text-[27px]" : "text-[34px]")}>{dest.upper}</p>
        <div
          aria-hidden
          className="h-[52px]"
          style={{ background: "repeating-linear-gradient(90deg, #0B0B12 0 2px, transparent 2px 5px, #0B0B12 5px 9px, transparent 9px 11px)" }}
        />
      </div>
    </div>
  );
}

function PassField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      {label}
      <p className="mt-1 text-base font-semibold tracking-normal text-[#0B0B12]">{value}</p>
    </div>
  );
}

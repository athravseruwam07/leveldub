import { memo, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AudioLines, Maximize, Mic, Minimize, Pause, Play, RotateCcw, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { PLAYBACK_RATES } from "@leveldub/shared";
import { ControlButton } from "./ControlButton";
import { usePlayer, usePlayerState } from "./context";
import { Scrubber } from "./Scrubber";
import {
  selectAudioMode,
  selectDubAvailable,
  selectDuration,
  selectFullscreen,
  selectMuted,
  selectPlaying,
  selectRate,
  selectSourceSubs,
  selectTargetSubs,
  selectTime,
  selectVolume,
} from "./selectors";
import type { PlayerLine, TimelineIndex } from "./timeline";
import { cx } from "../lib/cx";
import { formatTime } from "../lib/format";
import { PUSH_TO_TALK_LABEL, usePushToTalkContext } from "../tutor/pushToTalk";

export interface LanguageLabels {
  /** "es" */
  targetCode: string;
  /** "Español" */
  targetName: string;
  /** "Spanish" */
  targetEnglishName: string;
  /** "en" */
  sourceCode: string;
  /** "English" */
  sourceName: string;
}

interface ControlsProps {
  lines: TimelineIndex<PlayerLine>;
  labels: LanguageLabels;
  onMenuOpenChange: (open: boolean) => void;
}

export const Controls = memo(function Controls({ lines, labels, onMenuOpenChange }: ControlsProps) {
  return (
    <div className="flex flex-col gap-1 px-2 pt-8 pb-1.5 sm:gap-1.5 sm:px-5 sm:pb-3">
      <div className="flex items-center gap-3">
        <Scrubber lines={lines} />
        <CompactTime />
      </div>
      <div className="flex items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
          <PlayButton />
          <LineButtons hasLines={lines.length > 0} />
          <VolumeControl />
          <TimeReadout />
        </div>
        <div className="flex items-center gap-0.5 sm:gap-1">
          <AudioModeSwitch labels={labels} />
          <AskButton />
          <SubtitleToggles labels={labels} />
          <SpeedMenu onOpenChange={onMenuOpenChange} />
          <FullscreenButton />
        </div>
      </div>
    </div>
  );
});

function PlayButton() {
  const { dispatch } = usePlayer();
  const playing = usePlayerState(selectPlaying);
  return (
    <ControlButton label={playing ? "Pause" : "Play"} shortcut="K" tipAlign="start" onClick={() => dispatch({ type: "togglePlay" })}>
      {playing ? <Pause className="size-5 fill-current" strokeWidth={1.5} /> : <Play className="size-5 fill-current" strokeWidth={1.5} />}
    </ControlButton>
  );
}

function LineButtons({ hasLines }: { hasLines: boolean }) {
  const { dispatch } = usePlayer();
  return (
    <>
      <ControlButton label="Previous line" shortcut="⇧←" disabled={!hasLines} onClick={() => dispatch({ type: "previousSegment" })}>
        <SkipBack className="size-[18px]" strokeWidth={1.75} />
      </ControlButton>
      <ControlButton label="Replay line" shortcut="R" disabled={!hasLines} onClick={() => dispatch({ type: "replaySegment" })}>
        <RotateCcw className="size-[18px]" strokeWidth={1.75} />
      </ControlButton>
      <ControlButton label="Next line" shortcut="⇧→" disabled={!hasLines} onClick={() => dispatch({ type: "nextSegment" })}>
        <SkipForward className="size-[18px]" strokeWidth={1.75} />
      </ControlButton>
    </>
  );
}

function VolumeControl() {
  const { dispatch } = usePlayer();
  const volume = usePlayerState(selectVolume);
  const muted = usePlayerState(selectMuted);
  const effective = muted ? 0 : volume;
  const Icon = effective === 0 ? VolumeX : effective < 0.5 ? Volume1 : Volume2;
  return (
    <div className="group/vol hidden items-center sm:flex">
      <ControlButton label={muted ? "Unmute" : "Mute"} shortcut="M" onClick={() => dispatch({ type: "setMuted", muted: !muted })}>
        <Icon className="size-5" strokeWidth={1.75} />
      </ControlButton>
      <div className="w-0 overflow-hidden opacity-0 transition-all duration-300 ease-soft group-focus-within/vol:w-20 group-focus-within/vol:opacity-100 group-hover/vol:w-20 group-hover/vol:opacity-100">
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={effective}
          aria-label="Volume"
          aria-valuetext={`${Math.round(effective * 100)}%`}
          onChange={(event) => dispatch({ type: "setVolume", volume: Number(event.currentTarget.value) })}
          className="range mx-2 w-16 align-middle"
          style={{ ["--fill" as string]: `${effective * 100}%` }}
        />
      </div>
    </div>
  );
}

function TimeReadout() {
  const time = usePlayerState(selectTime);
  const duration = usePlayerState(selectDuration);
  return (
    <span className="tabular ml-1 hidden text-[13px] font-medium whitespace-nowrap text-ink-200 min-[420px]:inline sm:ml-2">
      {formatTime(time)}
      <span className="text-ink-400"> / {formatTime(duration)}</span>
    </span>
  );
}

/** Narrow screens show the time beside the scrubber instead of in the button row. */
function CompactTime() {
  const time = usePlayerState(selectTime);
  const duration = usePlayerState(selectDuration);
  return (
    <span className="tabular shrink-0 text-[11px] font-medium text-ink-200 min-[420px]:hidden">
      {formatTime(time)}
      <span className="text-ink-400">/{formatTime(duration)}</span>
    </span>
  );
}

function AudioModeSwitch({ labels }: { labels: LanguageLabels }) {
  const { dispatch } = usePlayer();
  const mode = usePlayerState(selectAudioMode);
  const dubAvailable = usePlayerState(selectDubAvailable);
  const options = [
    { mode: "dubbed" as const, text: labels.targetName, label: `${labels.targetEnglishName} audio`, disabled: !dubAvailable },
    { mode: "original" as const, text: "Original", label: `Original ${labels.sourceName} audio`, disabled: false },
  ];
  const dubbed = mode === "dubbed";
  return (
    <>
      {/* Narrow screens: one toggle showing the language you're hearing. */}
      <ControlButton
        label={dubbed ? `Hearing ${labels.targetEnglishName}. Switch to original audio` : `Hearing original audio. Switch to ${labels.targetEnglishName}`}
        shortcut="A"
        disabled={!dubAvailable}
        onClick={() => dispatch({ type: "setAudioMode", mode: dubbed ? "original" : "dubbed" })}
        className="w-auto gap-1 px-1.5 md:hidden"
      >
        <AudioLines className="size-4" strokeWidth={2} aria-hidden />
        <span className="text-[11px] font-bold tracking-wide">
          {(dubbed ? labels.targetCode : labels.sourceCode).toUpperCase()}
        </span>
      </ControlButton>
      <div
        role="radiogroup"
        aria-label="Audio language"
        className="mr-1 hidden items-center rounded-full bg-white/10 p-0.5 text-xs font-semibold md:flex"
        title="Audio language (A)"
      >
        {options.map((option) => {
          const active = mode === option.mode;
          return (
            <button
              key={option.mode}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={option.label}
              disabled={option.disabled}
              onClick={() => dispatch({ type: "setAudioMode", mode: option.mode })}
              className={cx(
                "rounded-full px-3 py-1 transition-colors duration-200 ease-soft",
                active ? "bg-ink-50 text-ink-950" : "text-ink-200 hover:text-ink-50",
                option.disabled && "opacity-40",
              )}
            >
              {option.text}
            </button>
          );
        })}
      </div>
    </>
  );
}

function SubtitleToggles({ labels }: { labels: LanguageLabels }) {
  const { dispatch } = usePlayer();
  const target = usePlayerState(selectTargetSubs);
  const source = usePlayerState(selectSourceSubs);
  const toggles = [
    { slot: "target" as const, on: target, code: labels.targetCode, name: labels.targetEnglishName, key: "S" },
    { slot: "source" as const, on: source, code: labels.sourceCode, name: labels.sourceName, key: "E" },
  ];
  return (
    <>
      {toggles.map((t) => (
        <ControlButton
          key={t.slot}
          label={`${t.name} subtitles ${t.on ? "on" : "off"}`}
          shortcut={t.key}
          aria-pressed={t.on}
          onClick={() => dispatch({ type: "toggleSubtitle", slot: t.slot })}
        >
          <span
            className={cx(
              "relative rounded-[5px] px-1 py-px text-[11px] leading-4 font-bold tracking-wide transition-colors duration-200",
              t.on ? "bg-ink-50 text-ink-950" : "text-ink-300 ring-1 ring-ink-400 ring-inset",
            )}
          >
            {t.code.toUpperCase()}
            {!t.on && <span aria-hidden className="absolute top-1/2 left-0 h-px w-full -rotate-[24deg] bg-ink-300" />}
          </span>
        </ControlButton>
      ))}
    </>
  );
}

function SpeedMenu({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { dispatch } = usePlayer();
  const rate = usePlayerState(selectRate);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    onOpenChange(open);
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    // Focus the selected rate when the menu opens.
    const selected = rootRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    selected?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open, onOpenChange]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(index + delta + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className="relative" data-keyboard-local={open ? "" : undefined}>
      <ControlButton
        ref={buttonRef}
        label="Playback speed"
        hideTip={open}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        className="w-auto min-w-8 px-1.5 sm:min-w-9"
      >
        <span className="tabular text-[13px] font-semibold">{formatRate(rate)}</span>
      </ControlButton>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Playback speed"
          onKeyDown={onMenuKeyDown}
          className="animate-rise-in absolute right-0 bottom-full z-30 mb-2 w-36 rounded-xl bg-ink-850/95 p-1 shadow-2xl ring-1 ring-white/10 backdrop-blur-md"
        >
          <p className="px-3 pt-1.5 pb-1 text-[11px] font-semibold tracking-wider text-ink-400 uppercase">Speed</p>
          {[...PLAYBACK_RATES].reverse().map((r) => (
            <button
              key={r}
              type="button"
              role="menuitemradio"
              aria-checked={r === rate}
              onClick={() => {
                dispatch({ type: "setRate", rate: r });
                close(true);
              }}
              className={cx(
                "tabular flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm transition-colors duration-150",
                r === rate ? "bg-white/10 text-ink-50" : "text-ink-200 hover:bg-white/5 focus-visible:bg-white/5",
              )}
            >
              {r === 1 ? "Normal" : formatRate(r)}
              {r === rate && <span className="size-1.5 rounded-full bg-accent" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Press and hold to ask the tutor; the same as holding the push-to-talk key. */
function AskButton() {
  const ptt = usePushToTalkContext();
  if (!ptt?.supported) return null;
  const active = ptt.state === "starting" || ptt.state === "listening";
  return (
    <ControlButton
      label={active ? "Listening. Let go to ask" : "Hold to ask the tutor"}
      shortcut={`Hold ${PUSH_TO_TALK_LABEL}`}
      aria-pressed={active}
      disabled={ptt.state === "sending"}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        ptt.start();
      }}
      onPointerUp={ptt.stop}
      onPointerCancel={ptt.cancel}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if ((event.key === " " || event.key === "Enter") && !event.repeat) {
          event.preventDefault();
          ptt.start();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          ptt.stop();
        }
      }}
      className={cx("touch-none select-none", active && "bg-accent text-accent-ink hover:bg-accent hover:text-accent-ink")}
    >
      <Mic className="size-[18px]" strokeWidth={2} aria-hidden />
    </ControlButton>
  );
}

function FullscreenButton() {
  const { dispatch } = usePlayer();
  const fullscreen = usePlayerState(selectFullscreen);
  return (
    <ControlButton
      label={fullscreen ? "Exit full screen" : "Full screen"}
      shortcut="F"
      tipAlign="end"
      onClick={() => dispatch({ type: "setFullscreen", fullscreen: !fullscreen })}
    >
      {fullscreen ? <Minimize className="size-[18px]" strokeWidth={1.75} /> : <Maximize className="size-[18px]" strokeWidth={1.75} />}
    </ControlButton>
  );
}

function formatRate(rate: number): string {
  return `${Number.isInteger(rate) ? rate.toFixed(0) : String(rate)}×`;
}

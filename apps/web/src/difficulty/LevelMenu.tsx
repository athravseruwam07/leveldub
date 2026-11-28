import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { CEFR, CEFR_LEVELS, type CefrLevel, type LanguageCode, type PlaybackManifest } from "@leveldub/shared";
import { cx } from "../lib/cx";
import { formatPercent } from "../lib/format";
import { nativeName } from "../lib/language";
import type { Difficulty } from "./useDifficulty";

interface LevelMenuProps {
  language: LanguageCode;
  level: CefrLevel;
  siblings: PlaybackManifest["siblingTracks"];
  difficulty: Difficulty;
  /** New levels can be generated (a learning session exists). */
  canGenerate: boolean;
}

type LevelStatus = "current" | "ready" | "preparing" | "switching" | "making" | "none";

/**
 * The header's level badge, as a menu of every CEFR level: switch to a
 * ready level instantly, or have a missing one made while you keep watching.
 */
export function LevelMenu({ language, level, siblings, difficulty, canGenerate }: LevelMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { pending, switching } = difficulty;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    rootRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const statusOf = (l: CefrLevel): LevelStatus => {
    if (l === level) return "current";
    if (switching === l) return "switching";
    if (pending?.level === l) return "preparing";
    const sibling = siblings.find((t) => t.level === l);
    if (sibling?.status === "ready") return "ready";
    if (sibling?.status === "pending") return "making";
    return "none";
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled)'));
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
    <div className="flex min-w-0 items-center gap-2.5">
      <div ref={rootRef} className="relative shrink-0" data-keyboard-local={open ? "" : undefined}>
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          aria-label={`Level: ${level} ${CEFR[level].label}. Change level`}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex w-fit items-center gap-1 rounded-full bg-accent/10 py-0.5 pr-1.5 pl-2.5 text-[11px] font-semibold text-accent ring-1 ring-accent/25 transition-colors duration-200 hover:bg-accent/15 sm:text-xs"
        >
          {nativeName(language)} · {level} {CEFR[level].label}
          <ChevronDown className={cx("size-3.5 transition-transform duration-200", open && "rotate-180")} strokeWidth={2.25} aria-hidden />
        </button>

        {open && (
          <div
            id={menuId}
            role="menu"
            aria-label="Level"
            onKeyDown={onMenuKeyDown}
            className="animate-rise-in fixed inset-x-4 top-[calc(var(--header-h)-0.25rem)] z-40 rounded-xl sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:mt-2 sm:w-[19rem] bg-ink-850/95 p-1 shadow-2xl ring-1 ring-white/10 backdrop-blur-md"
          >
            <p className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-ink-400 uppercase">Level</p>
            {CEFR_LEVELS.map((l) => {
              const status = statusOf(l);
              const disabled = status === "switching" || status === "preparing" || ((status === "none" || status === "making") && !canGenerate);
              return (
                <button
                  key={l}
                  type="button"
                  role="menuitemradio"
                  aria-checked={status === "current"}
                  disabled={disabled}
                  onClick={() => {
                    close(true);
                    if (status !== "current") difficulty.request({ level: l });
                  }}
                  className={cx(
                    "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-150 disabled:cursor-default",
                    status === "current" ? "bg-white/10" : "hover:bg-white/5 focus-visible:bg-white/5 disabled:hover:bg-transparent",
                  )}
                >
                  <span className={cx("w-6 text-sm font-semibold", status === "current" ? "text-accent" : "text-ink-50")}>{l}</span>
                  <span className={cx("min-w-0 flex-1 truncate text-sm", status === "current" ? "text-ink-50" : "text-ink-200")}>
                    {CEFR[l].label}
                  </span>
                  <StatusTag status={status} progress={pending?.level === l ? pending.progress : 0} />
                </button>
              );
            })}
            <p className="px-3 pt-1.5 pb-2 text-xs leading-relaxed text-ink-500">
              {canGenerate
                ? "Levels not made yet take a few minutes. Keep watching; it switches when ready."
                : "Only levels that are already made can be switched to right now."}
            </p>
          </div>
        )}
      </div>

      {pending && (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-400 sm:text-xs" role="status">
          <LoaderCircle className="animate-spin-slow size-3.5 shrink-0" strokeWidth={2} aria-hidden />
          <span className="truncate">
            <span className="hidden min-[420px]:inline">Preparing </span>
            {pending.level}… <span className="tabular">{formatPercent(pending.progress)}</span>
          </span>
        </span>
      )}
    </div>
  );
}

function StatusTag({ status, progress }: { status: LevelStatus; progress: number }) {
  const base = "shrink-0 text-xs";
  switch (status) {
    case "current":
      return <span className={cx(base, "font-semibold text-accent")}>Watching</span>;
    case "ready":
      return <span className={cx(base, "text-success")}>Ready</span>;
    case "switching":
      return <LoaderCircle className="animate-spin-slow size-3.5 shrink-0 text-ink-300" strokeWidth={2} aria-label="Switching" />;
    case "preparing":
      return <span className={cx(base, "tabular text-ink-300")}>Preparing {formatPercent(progress)}</span>;
    case "making":
      return <span className={cx(base, "text-ink-400")}>Being made</span>;
    default:
      return <span className={cx(base, "text-ink-500")}>Not made yet</span>;
  }
}

import { useId, type KeyboardEvent } from "react";
import { CEFR, CEFR_LEVELS, type CefrLevel } from "@leveldub/shared";
import { cx } from "../../lib/cx";

interface LevelPickerProps {
  value: CefrLevel;
  onChange: (level: CefrLevel) => void;
  disabled?: boolean;
}

/**
 * All six CEFR levels as a radio group, each with its plain-language
 * description so learners who don't know CEFR can still choose.
 */
export function LevelPicker({ value, onChange, disabled }: LevelPickerProps) {
  const labelId = useId();

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const index = CEFR_LEVELS.indexOf(value);
    const next = CEFR_LEVELS[Math.min(Math.max(index + delta, 0), CEFR_LEVELS.length - 1)];
    if (next && next !== value) {
      onChange(next);
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-level="${next}"]`)?.focus();
    }
  };

  return (
    <div>
      <p id={labelId} className="sr-only">
        Your level
      </p>
      <div role="radiogroup" aria-labelledby={labelId} onKeyDown={onKeyDown} className="flex flex-col gap-1">
        {CEFR_LEVELS.map((level, i) => {
          const info = CEFR[level];
          const selected = level === value;
          return (
            <button
              key={level}
              type="button"
              role="radio"
              data-level={level}
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(level)}
              className={cx(
                "group relative flex w-full items-start gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors duration-200 ease-soft",
                selected ? "bg-accent/[0.09] ring-1 ring-accent/35" : "ring-1 ring-transparent hover:bg-white/[0.035]",
              )}
            >
              <span className="flex w-9 shrink-0 flex-col items-center pt-0.5">
                <span
                  className={cx(
                    "font-display text-lg leading-none font-medium transition-colors duration-200",
                    selected ? "text-accent" : "text-ink-300 group-hover:text-ink-100",
                  )}
                >
                  {level}
                </span>
                <LevelBars filled={i + 1} active={selected} />
              </span>
              <span className="min-w-0">
                <span className={cx("block text-sm font-semibold", selected ? "text-ink-50" : "text-ink-200")}>{info.label}</span>
                <span className={cx("block text-[13px] leading-snug", selected ? "text-ink-300" : "text-ink-400")}>
                  {info.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Six tiny bars showing where a level sits on the scale. */
function LevelBars({ filled, active }: { filled: number; active: boolean }) {
  return (
    <span aria-hidden className="mt-1.5 flex items-end gap-[2px]">
      {CEFR_LEVELS.map((_, i) => (
        <span
          key={i}
          className={cx(
            "w-[3px] rounded-full transition-colors duration-200",
            i < filled ? (active ? "bg-accent" : "bg-ink-400") : "bg-ink-700",
          )}
          style={{ height: `${4 + i * 1.2}px` }}
        />
      ))}
    </span>
  );
}

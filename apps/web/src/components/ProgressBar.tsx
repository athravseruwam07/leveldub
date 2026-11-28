import { cx } from "../lib/cx";

interface ProgressBarProps {
  /** 0–1. Rendered exactly as given: never animated ahead of real progress. */
  value: number;
  label: string;
  tone?: "accent" | "success" | "danger";
  size?: "sm" | "md";
  className?: string;
}

export function ProgressBar({ value, label, tone = "accent", size = "md", className }: ProgressBarProps) {
  const pct = Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 1) * 100;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(pct)}
      className={cx("w-full overflow-hidden rounded-full bg-white/[0.08]", size === "sm" ? "h-1" : "h-1.5", className)}
    >
      <div
        className={cx(
          "h-full rounded-full transition-[width,background-color] duration-500 ease-soft",
          tone === "accent" && "bg-accent",
          tone === "success" && "bg-success",
          tone === "danger" && "bg-danger",
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

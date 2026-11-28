import type { ReactNode } from "react";
import { cx } from "../lib/cx";

interface StatusViewProps {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  tone?: "neutral" | "danger";
  className?: string;
}

/** Full-area message for loading failures, 404s and empty states. */
export function StatusView({ icon, title, children, actions, tone = "neutral", className }: StatusViewProps) {
  return (
    <div className={cx("animate-rise-in mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center sm:py-24", className)} role={tone === "danger" ? "alert" : undefined}>
      {icon && (
        <div
          className={cx(
            "mb-5 flex size-12 items-center justify-center rounded-full ring-1",
            tone === "danger" ? "bg-danger/10 text-danger ring-danger/20" : "bg-white/5 text-ink-300 ring-white/10",
          )}
        >
          {icon}
        </div>
      )}
      <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-ink-50 sm:text-[1.75rem]">{title}</h1>
      {children && <div className="mt-2.5 text-[15px] leading-relaxed text-ink-300">{children}</div>}
      {actions && <div className="mt-7 flex flex-wrap items-center justify-center gap-3">{actions}</div>}
    </div>
  );
}

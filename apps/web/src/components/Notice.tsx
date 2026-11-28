import type { ReactNode } from "react";
import { CircleExclamationPoint, Info, WifiOff } from "lucide-react";
import { cx } from "../lib/cx";

interface NoticeProps {
  tone?: "info" | "warning" | "offline" | "danger";
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

/** Calm inline banner for configuration warnings and connection problems. */
export function Notice({ tone = "info", title, children, action, className }: NoticeProps) {
  const Icon = tone === "offline" ? WifiOff : tone === "info" ? Info : CircleExclamationPoint;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cx(
        "animate-fade-in flex flex-col gap-3 rounded-2xl px-4 py-3.5 ring-1 sm:flex-row sm:items-center",
        tone === "warning" && "bg-warning/[0.06] ring-warning/20",
        tone === "danger" && "bg-danger/[0.07] ring-danger/25",
        (tone === "info" || tone === "offline") && "bg-white/[0.035] ring-white/10",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <Icon
          className={cx(
            "mt-0.5 size-[18px] shrink-0",
            tone === "warning" && "text-warning",
            tone === "danger" && "text-danger",
            (tone === "info" || tone === "offline") && "text-ink-300",
          )}
          strokeWidth={1.75}
          aria-hidden
        />
        <div className="min-w-0 text-sm leading-relaxed text-ink-200">
          {title && <p className="font-semibold text-ink-50">{title}</p>}
          <div>{children}</div>
        </div>
      </div>
      {action && <div className="shrink-0 pl-[30px] sm:pl-0">{action}</div>}
    </div>
  );
}

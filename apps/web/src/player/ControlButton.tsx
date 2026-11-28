import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "../lib/cx";

interface ControlButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  label: string;
  /** Keyboard shortcut shown in the tooltip. */
  shortcut?: string;
  /** Tooltip alignment, for buttons at the edges of the bar. */
  tipAlign?: "center" | "start" | "end";
  /** Hide the tooltip, e.g. while the button's own menu is open. */
  hideTip?: boolean;
  children: ReactNode;
}

/** Icon button for the player bar with an accessible label and a hover tooltip. */
export const ControlButton = forwardRef<HTMLButtonElement, ControlButtonProps>(function ControlButton(
  { label, shortcut, tipAlign = "center", hideTip = false, className, children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      className={cx(
        "group/btn relative inline-flex size-8 shrink-0 items-center justify-center rounded-control text-ink-100 transition-colors duration-200 ease-soft sm:size-9",
        "hover:bg-white/10 hover:text-ink-50 active:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent",
        className,
      )}
      {...rest}
    >
      {children}
      {!hideTip && (
        <span
          role="presentation"
          className={cx(
            "pointer-events-none absolute bottom-full mb-2 hidden w-max items-center gap-1.5 rounded-md bg-ink-900/95 px-2 py-1 text-xs font-medium whitespace-nowrap text-ink-100 opacity-0 shadow-lg ring-1 ring-white/10 transition-opacity duration-200 group-hover/btn:opacity-100 group-focus-visible/btn:opacity-100 sm:flex",
            tipAlign === "center" && "left-1/2 -translate-x-1/2",
            tipAlign === "start" && "left-0",
            tipAlign === "end" && "right-0",
          )}
        >
          {label}
          {shortcut && (
            <kbd className="rounded bg-white/10 px-1 font-sans text-[10px] font-semibold text-ink-300">{shortcut}</kbd>
          )}
        </span>
      )}
    </button>
  );
});

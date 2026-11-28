import { useId, useState, type ReactNode } from "react";
import { PanelRightClose, PanelRightOpen } from "lucide-react";
import { cx } from "../lib/cx";

export interface SidePanelView {
  id: string;
  label: string;
  /** Short status shown next to the label, e.g. a line count. */
  meta?: string;
  content: ReactNode;
}

interface SidePanelProps {
  views: SidePanelView[];
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}

/**
 * The slot beside the player. It hosts one or more views (today: the
 * transcript); a tab strip appears automatically when there's more than one,
 * so new panels slot in without a layout change.
 */
export function SidePanel({ views, collapsed, onCollapsedChange }: SidePanelProps) {
  const [activeId, setActiveId] = useState(views[0]?.id ?? "");
  const baseId = useId();
  const active = views.find((v) => v.id === activeId) ?? views[0];
  if (!active) return null;

  if (collapsed) {
    return (
      <aside className="flex h-12 items-center justify-between rounded-panel bg-ink-900 pr-2 pl-4 ring-1 ring-white/[0.06] lg:h-full lg:flex-col lg:justify-start lg:px-0 lg:py-3">
        <span className="text-sm font-semibold text-ink-300 lg:order-2 lg:mt-4 lg:text-xs lg:tracking-wider lg:text-ink-500 lg:uppercase lg:[writing-mode:vertical-rl]">
          {active.label}
        </span>
        <button
          type="button"
          onClick={() => onCollapsedChange(false)}
          className="inline-flex size-9 items-center justify-center rounded-control text-ink-300 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50 lg:order-1"
          aria-label={`Show ${active.label.toLowerCase()}`}
          aria-expanded={false}
        >
          <PanelRightOpen className="size-[18px] rotate-90 lg:rotate-0" strokeWidth={1.75} />
        </button>
      </aside>
    );
  }

  const multiple = views.length > 1;
  return (
    <aside className="flex h-full min-h-0 flex-col overflow-hidden rounded-panel bg-ink-900 ring-1 ring-white/[0.06]">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] pr-2 pl-4">
        {multiple ? (
          <div role="tablist" aria-label="Side panel" className="flex items-center gap-1">
            {views.map((view) => (
              <button
                key={view.id}
                id={`${baseId}-tab-${view.id}`}
                type="button"
                role="tab"
                aria-selected={view.id === active.id}
                aria-controls={`${baseId}-panel`}
                onClick={() => setActiveId(view.id)}
                className={cx(
                  "rounded-full px-3 py-1 text-sm font-semibold transition-colors duration-200",
                  view.id === active.id ? "bg-white/10 text-ink-50" : "text-ink-400 hover:text-ink-100",
                )}
              >
                {view.label}
              </button>
            ))}
          </div>
        ) : (
          <h2 className="flex items-baseline gap-2 text-sm font-semibold text-ink-100">
            {active.label}
            {active.meta && <span className="tabular text-xs font-medium text-ink-500">{active.meta}</span>}
          </h2>
        )}
        <button
          type="button"
          onClick={() => onCollapsedChange(true)}
          className="inline-flex size-8 items-center justify-center rounded-control text-ink-400 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
          aria-label={`Hide ${active.label.toLowerCase()}`}
          aria-expanded
        >
          <PanelRightClose className="size-[18px] -rotate-90 lg:rotate-0" strokeWidth={1.75} />
        </button>
      </header>
      <div
        id={`${baseId}-panel`}
        role={multiple ? "tabpanel" : undefined}
        aria-labelledby={multiple ? `${baseId}-tab-${active.id}` : undefined}
        className="min-h-0 flex-1"
      >
        {active.content}
      </div>
    </aside>
  );
}

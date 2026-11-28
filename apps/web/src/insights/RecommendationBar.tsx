import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { levelName } from "../difficulty/useDifficulty";
import type { Recommendation } from "./useRecommendation";

interface RecommendationBarProps {
  recommendation: Recommendation;
  onSwitch: () => void;
  onDismiss: () => void;
}

/** A quiet, dismissible suggestion to change level, shown under the player. */
export function RecommendationBar({ recommendation, onSwitch, onDismiss }: RecommendationBarProps) {
  const Icon = recommendation.direction === "easier" ? ArrowDownRight : ArrowUpRight;
  return (
    <div
      role="status"
      className="animate-rise-in mx-4 mt-3 flex flex-col gap-3 rounded-2xl bg-white/[0.035] px-4 py-3 ring-1 ring-white/10 sm:mx-0 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <Icon className="mt-0.5 size-[18px] shrink-0 text-accent" strokeWidth={1.75} aria-hidden />
        <p className="min-w-0 text-sm leading-relaxed text-ink-200">
          {recommendation.reason}{" "}
          <span className="font-semibold text-ink-50">Try {levelName(recommendation.level)}?</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1 pl-[30px] sm:pl-0">
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-full px-3 py-1.5 text-[13px] font-semibold text-ink-300 transition-colors duration-200 hover:bg-white/5 hover:text-ink-50"
        >
          Not now
        </button>
        <button
          type="button"
          onClick={onSwitch}
          className="rounded-full bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-accent-ink transition-colors duration-200 hover:bg-accent-bright"
        >
          Switch
        </button>
      </div>
    </div>
  );
}

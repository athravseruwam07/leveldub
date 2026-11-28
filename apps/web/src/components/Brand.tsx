import { Link } from "react-router";
import { cx } from "../lib/cx";

/** LevelDub wordmark. */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      to="/"
      className={cx(
        "inline-flex items-center rounded-md font-display leading-none font-bold tracking-[-0.01em] text-ink-50 transition-opacity duration-200 hover:opacity-80",
        compact ? "text-[15px]" : "text-[17px]",
      )}
      aria-label="LevelDub home"
    >
      LevelDub
    </Link>
  );
}

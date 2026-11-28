import { Link } from "react-router";

/** LevelDub wordmark. */
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link to="/" className="group inline-flex items-center gap-2.5 rounded-md text-ink-50" aria-label="LevelDub home">
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-ink-800" />
        <path d="M9 8v16h8" fill="none" className="stroke-accent" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M17 12c4.2 0 6.5 1.6 6.5 4s-2.3 4-6.5 4" fill="none" className="stroke-ink-100" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {!compact && (
        <span className="font-display text-[1.35rem] leading-none font-medium tracking-tight">
          Level<span className="text-accent italic">Dub</span>
        </span>
      )}
    </Link>
  );
}

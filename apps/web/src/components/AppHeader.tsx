import type { ReactNode } from "react";
import { Brand } from "./Brand";
import { cx } from "../lib/cx";

/** Top bar: brand on the left, optional page context on the right. */
export function AppHeader({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <header className={cx("mx-auto flex h-[var(--header-h)] w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6", className)}>
      <Brand />
      {children}
    </header>
  );
}

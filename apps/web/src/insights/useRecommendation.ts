/**
 * Polls the session's learning insights and surfaces the server's level
 * recommendation ("try A2?") until the viewer acts on it or dismisses it.
 * Dismissals are remembered per session and level for this tab.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CefrLevel, LearningInsights } from "@leveldub/shared";
import { api } from "../api/client";

const POLL_MS = 30_000;

export type Recommendation = NonNullable<LearningInsights["recommendation"]>;

export interface RecommendationState {
  recommendation: Recommendation | null;
  dismiss: () => void;
  /** Fetch now (e.g. right after a tutor answer). */
  refresh: () => void;
}

const dismissKey = (sessionId: string) => `leveldub:dismissed-recs:${sessionId}`;

function readDismissed(sessionId: string): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(dismissKey(sessionId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

function writeDismissed(sessionId: string, levels: Set<string>): void {
  try {
    window.sessionStorage.setItem(dismissKey(sessionId), JSON.stringify([...levels]));
  } catch {
    // Storage unavailable: dismissals last for this page only.
  }
}

export function useRecommendation(sessionId: string | null, currentLevel: CefrLevel, onShown: (rec: Recommendation) => void): RecommendationState {
  const [insights, setInsights] = useState<LearningInsights | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [tick, setTick] = useState(0);
  const shown = useRef(new Set<string>());
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;

  useEffect(() => {
    if (sessionId) setDismissed(readDismissed(sessionId));
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let controller: AbortController | null = null;
    const load = () => {
      // Background tabs don't need fresh advice.
      if (document.visibilityState !== "visible") return;
      controller?.abort();
      controller = new AbortController();
      api.getInsights(sessionId, controller.signal).then(setInsights, () => undefined);
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      clearInterval(timer);
      controller?.abort();
    };
  }, [sessionId, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  const rec = insights?.recommendation ?? null;
  const visible = rec && rec.level !== currentLevel && !dismissed.has(rec.level) ? rec : null;

  useEffect(() => {
    if (!visible) return;
    const key = `${visible.direction}:${visible.level}`;
    if (shown.current.has(key)) return;
    shown.current.add(key);
    onShownRef.current(visible);
  }, [visible]);

  const dismiss = useCallback(() => {
    if (!rec || !sessionId) return;
    setDismissed((prev) => {
      const next = new Set(prev).add(rec.level);
      writeDismissed(sessionId, next);
      return next;
    });
  }, [rec, sessionId]);

  return { recommendation: visible, dismiss, refresh };
}

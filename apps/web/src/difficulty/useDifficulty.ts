/**
 * Mid-video difficulty changes. Every level of a video shares one timeline,
 * so a ready level is an in-place swap of the dubbed audio and subtitles.
 * A level that isn't made yet is generated while the viewer keeps watching,
 * then swapped in automatically.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CEFR, type CefrLevel, type DifficultyChange, type DifficultyRequest, type Job, type PlaybackManifest } from "@leveldub/shared";
import { api, toRequestError } from "../api/client";
import { subscribeToJob } from "../api/jobEvents";
import type { PlayerController } from "../player/PlayerController";

export interface PendingLevel {
  level: CefrLevel;
  /** 0–1 */
  progress: number;
}

export interface Difficulty {
  /** A level being generated, to switch to when ready. */
  pending: PendingLevel | null;
  /** Loading a ready level's manifest. */
  switching: CefrLevel | null;
  request: (req: Pick<DifficultyRequest, "level" | "direction">) => void;
  /** Applies a change pushed over the live channel (e.g. "make it easier" by voice). */
  apply: (change: DifficultyChange, source: "voiceos" | "app") => void;
}

interface Options {
  controller: PlayerController | null;
  sessionId: string | null;
  manifest: PlaybackManifest;
  /** Swaps the page to another track of the same video. */
  onSwitch: (manifest: PlaybackManifest) => void;
}

export const levelName = (level: CefrLevel) => `${level} · ${CEFR[level].label}`;

export function useDifficulty({ controller, sessionId, manifest, onSwitch }: Options): Difficulty {
  const [pending, setPending] = useState<PendingLevel | null>(null);
  const [switching, setSwitching] = useState<CefrLevel | null>(null);
  const unsubscribeJob = useRef<(() => void) | null>(null);
  /** Increments with every request so stale responses are ignored. */
  const generation = useRef(0);
  const latest = useRef({ controller, manifest, onSwitch });
  latest.current = { controller, manifest, onSwitch };

  useEffect(() => () => unsubscribeJob.current?.(), []);

  const flash = useCallback((text: string, voice = false) => {
    latest.current.controller?.flash(text, voice ? { mark: "VoiceOS" } : {});
  }, []);

  const stopFollowing = useCallback(() => {
    unsubscribeJob.current?.();
    unsubscribeJob.current = null;
    setPending(null);
  }, []);

  const switchTo = useCallback(
    async (trackId: string, level: CefrLevel, gen: number, voice: boolean) => {
      if (trackId === latest.current.manifest.track.id) {
        flash(`Already at ${levelName(level)}`, voice);
        return;
      }
      setSwitching(level);
      try {
        const next = await api.getPlayback(trackId);
        if (gen !== generation.current) return;
        if (next.track.status !== "ready" || next.video.id !== latest.current.manifest.video.id) {
          flash(`${levelName(level)} isn't ready yet`, voice);
          return;
        }
        latest.current.onSwitch(next);
        flash(`Now at ${levelName(next.track.level)}`, voice);
      } catch (raw) {
        if (gen === generation.current) flash(`Couldn't switch to ${level}. ${toRequestError(raw).message}`, voice);
      } finally {
        if (gen === generation.current) setSwitching(null);
      }
    },
    [flash],
  );

  const follow = useCallback(
    (job: Job, level: CefrLevel, gen: number, voice: boolean) => {
      unsubscribeJob.current?.();
      setPending({ level, progress: job.progress });
      unsubscribeJob.current = subscribeToJob(job.id, {
        onJob: (j) => {
          if (gen !== generation.current) return;
          if (j.status === "succeeded" && j.trackId) {
            unsubscribeJob.current = null;
            setPending(null);
            void switchTo(j.trackId, level, gen, voice);
          } else if (j.status === "failed") {
            unsubscribeJob.current = null;
            setPending(null);
            flash(`Couldn't prepare ${level}. ${j.error?.message ?? ""}`.trim(), voice);
          } else {
            setPending({ level, progress: j.progress });
          }
        },
        onNotFound: () => {
          if (gen !== generation.current) return;
          setPending(null);
          flash(`Couldn't follow the ${level} preparation.`, voice);
        },
      });
    },
    [flash, switchTo],
  );

  const apply = useCallback(
    (change: DifficultyChange, source: "voiceos" | "app") => {
      const voice = source === "voiceos";
      generation.current += 1;
      const gen = generation.current;
      setSwitching(null);
      if (change.status === "unavailable") {
        flash(change.message, voice);
        return;
      }
      // A new choice replaces any level still being prepared.
      stopFollowing();
      if (change.status === "ready") {
        if (change.trackId) void switchTo(change.trackId, change.to, gen, voice);
        else flash(change.message, voice);
        return;
      }
      // generating
      if (change.job) {
        follow(change.job, change.to, gen, voice);
        flash(`Preparing ${levelName(change.to)}. Keep watching — it switches when ready.`, voice);
      } else {
        flash(change.message, voice);
      }
    },
    [flash, follow, stopFollowing, switchTo],
  );

  const request = useCallback(
    (req: Pick<DifficultyRequest, "level" | "direction">) => {
      const { manifest: m } = latest.current;
      if (req.level && req.level === m.track.level) return;
      if (!sessionId) {
        // No learning session (server didn't create one): ready levels can still be swapped in.
        const sibling = req.level ? m.siblingTracks.find((t) => t.level === req.level && t.status === "ready") : undefined;
        generation.current += 1;
        if (sibling && req.level) void switchTo(sibling.id, req.level, generation.current, false);
        else flash("Level changes aren't available right now.");
        return;
      }
      const target = req.level ?? null;
      if (target) setSwitching(target);
      api
        .changeDifficulty(sessionId, { ...req, source: "app" })
        .then((change) => apply(change, "app"))
        .catch((raw) => {
          setSwitching(null);
          const error = toRequestError(raw);
          flash(error.notFound ? "Level changes aren't available on this server yet." : error.message);
        });
    },
    [sessionId, apply, flash, switchTo],
  );

  return { pending, switching, request, apply };
}

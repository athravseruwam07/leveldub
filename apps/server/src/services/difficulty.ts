/**
 * Mid-video difficulty changes ("make it easier"). Tracks for every level
 * share one canonical timeline, so switching is an audio swap at the same
 * position. Missing levels are generated on demand, reusing the video's
 * transcript, background and voices.
 */
import { CEFR, CEFR_LEVELS, shiftLevel, type CefrLevel, type CommandSource, type DifficultyChange, type DifficultyRequest } from "@leveldub/shared";
import { learning } from "../db/learning.js";
import { tracks } from "../db/tracks.js";
import { AppError } from "../errors.js";
import { liveHub } from "./liveHub.js";
import { submit } from "./submissions.js";

function describe(level: CefrLevel) {
  return `${level} · ${CEFR[level].label}`;
}

export function changeDifficulty(sessionId: string | undefined, req: DifficultyRequest): DifficultyChange & { sessionId: string } {
  const player = sessionId ? liveHub.get(sessionId) : liveHub.current();
  const id = sessionId ?? player?.sessionId;
  if (!id) throw new AppError("NO_ACTIVE_PLAYER", "Open a video in LevelDub first.", { status: 409 });
  const session = learning.getSession(id);
  if (!session?.trackId) throw new AppError("NOT_FOUND", "Learning session not found.", { status: 404 });
  const current = tracks.get(player?.trackId ?? session.trackId);
  if (!current) throw new AppError("NOT_FOUND", "Track not found.", { status: 404 });
  const source: CommandSource = req.source ?? "app";

  let target: CefrLevel | null = null;
  if (req.level && (CEFR_LEVELS as readonly string[]).includes(req.level)) target = req.level;
  else if (req.direction) target = shiftLevel(current.level, req.direction === "easier" ? -1 : 1);

  let change: DifficultyChange;
  if (!target) {
    change = {
      from: current.level,
      to: current.level,
      status: "unavailable",
      trackId: null,
      job: null,
      message:
        req.direction === "easier"
          ? `You're already at the easiest level (${describe(current.level)}).`
          : req.direction === "harder"
            ? `You're already at the hardest level (${describe(current.level)}).`
            : "Choose a level from A1 to C2.",
    };
  } else if (target === current.level) {
    change = { from: current.level, to: target, status: "ready", trackId: current.id, job: null, message: `Already at ${describe(target)}.` };
  } else {
    const existing = tracks.find(current.videoId, current.language, target);
    if (existing?.status === "ready") {
      change = { from: current.level, to: target, status: "ready", trackId: existing.id, job: null, message: `Now at ${describe(target)}.` };
    } else {
      const res = submit({ input: { source: "existing", videoId: current.videoId }, sourceKey: null, language: current.language, level: target });
      const ready = res.job.status === "succeeded" && res.job.trackId;
      change = {
        from: current.level,
        to: target,
        status: ready ? "ready" : "generating",
        trackId: ready ? res.job.trackId : null,
        job: res.job,
        message: ready ? `Now at ${describe(target)}.` : `Preparing ${describe(target)}. Keep watching; it switches when ready.`,
      };
    }
  }

  if (change.status !== "unavailable" && change.to !== change.from) {
    learning.recordEvents(id, [
      {
        type: "difficulty_changed",
        videoTimeSec: player?.snapshot?.currentTime ?? session.lastPositionSec,
        segmentId: player?.snapshot?.activeSegmentId ?? null,
        payload: { from: change.from, to: change.to, status: change.status, source, direction: req.direction ?? null },
        clientAt: null,
      },
    ]);
  }
  // Voice requests reach the open player through the live channel; the app handles its own response.
  if (source === "voiceos") liveHub.send(id, { type: "difficulty", id: liveHub.newId(), change, source });
  return { ...change, sessionId: id };
}

/** Called when a player reports a different track: the session now follows that level. */
export function syncSessionTrack(sessionId: string, trackId: string) {
  const session = learning.getSession(sessionId);
  if (!session || session.trackId === trackId) return;
  const t = tracks.get(trackId);
  if (t && t.videoId === session.videoId) learning.moveSession(sessionId, t.id, t.level);
}


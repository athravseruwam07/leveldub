/**
 * Programmatic learning context at a point in a video: the active line, the
 * lines just before it (original + adapted), level and session. This is the
 * data contract the VoiceOS tutor will consume in a later phase.
 */
import type { ContextLine, DialogueSegment, TutorContext } from "@leveldub/shared";
import { learning } from "../db/learning.js";
import { segments } from "../db/segments.js";
import { tracks, type TrackRecord, type TrackSegmentRecord } from "../db/tracks.js";

/** Index of the last segment starting at or before t (binary search). */
export function segmentIndexAt(list: { start: number }[], t: number): number {
  let lo = 0;
  let hi = list.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.start <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function line(seg: DialogueSegment, adapted: Map<string, TrackSegmentRecord>): ContextLine {
  return {
    segmentId: seg.id,
    start: seg.start,
    end: seg.end,
    speaker: seg.speaker,
    original: seg.text,
    adapted: adapted.get(seg.id)?.text ?? null,
  };
}

export function tutorContext(track: TrackRecord, timeSec: number, opts: { sessionId?: string; recent?: number } = {}): TutorContext {
  const segs = segments.listForVideo(track.videoId);
  const adapted = new Map(tracks.segments(track.id).map((s) => [s.segmentId, s]));
  const i = segmentIndexAt(segs, timeSec);
  const cur = i >= 0 ? segs[i]! : null;
  // "Current" is the line being spoken, or the one that just finished (within 2 s).
  const adaptedEnd = cur ? Math.max(cur.end, adapted.get(cur.id)?.end ?? 0) : 0;
  const isCurrent = cur && timeSec <= adaptedEnd + 2;
  const recentCount = opts.recent ?? 4;
  const recentEnd = isCurrent ? i : i + 1;
  return {
    videoId: track.videoId,
    trackId: track.id,
    language: track.language,
    level: track.level,
    timeSec,
    current: isCurrent && cur ? line(cur, adapted) : null,
    recent: segs.slice(Math.max(0, recentEnd - recentCount), Math.max(0, recentEnd)).map((s) => line(s, adapted)),
    session: opts.sessionId ? learning.getSession(opts.sessionId) : learning.latestSessionForTrack(track.id),
  };
}

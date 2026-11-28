import type { CefrLevel, LanguageCode, LearningEvent, LearningEventType, LearningSession } from "@leveldub/shared";
import { nanoid } from "nanoid";
import { getDb, now, tx } from "./database.js";

interface SessionRow {
  id: string;
  video_id: string;
  track_id: string | null;
  language: string;
  level: string;
  started_at: string;
  last_active_at: string;
  last_position_sec: number;
}

interface EventRow {
  id: string;
  session_id: string;
  type: string;
  video_time_sec: number;
  segment_id: string | null;
  payload_json: string;
  client_at: string | null;
  created_at: string;
}

function sessionFromRow(r: SessionRow): LearningSession {
  return {
    id: r.id,
    videoId: r.video_id,
    trackId: r.track_id,
    language: r.language as LanguageCode,
    level: r.level as CefrLevel,
    startedAt: r.started_at,
    lastActiveAt: r.last_active_at,
    lastPositionSec: r.last_position_sec,
  };
}

export interface NewLearningEvent {
  type: LearningEventType;
  videoTimeSec: number;
  segmentId: string | null;
  payload: Record<string, unknown>;
  clientAt: string | null;
}

export const learning = {
  createSession(opts: { videoId: string; trackId: string; language: LanguageCode; level: CefrLevel }): LearningSession {
    const id = `ses_${nanoid(12)}`;
    const t = now();
    getDb()
      .prepare(
        `INSERT INTO learning_sessions (id, video_id, track_id, language, level, started_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, opts.videoId, opts.trackId, opts.language, opts.level, t, t);
    this.recordEvents(id, [{ type: "session_started", videoTimeSec: 0, segmentId: null, payload: {}, clientAt: t }]);
    return this.getSession(id)!;
  },

  getSession(id: string): LearningSession | null {
    const r = getDb().prepare("SELECT * FROM learning_sessions WHERE id = ?").get(id) as SessionRow | undefined;
    return r ? sessionFromRow(r) : null;
  },

  /** The session moved to another difficulty track of the same video. */
  moveSession(sessionId: string, trackId: string, level: CefrLevel) {
    getDb().prepare("UPDATE learning_sessions SET track_id = ?, level = ?, last_active_at = ? WHERE id = ?").run(trackId, level, now(), sessionId);
  },

  latestSessionForTrack(trackId: string): LearningSession | null {
    const r = getDb()
      .prepare("SELECT * FROM learning_sessions WHERE track_id = ? ORDER BY last_active_at DESC LIMIT 1")
      .get(trackId) as SessionRow | undefined;
    return r ? sessionFromRow(r) : null;
  },

  recordEvents(sessionId: string, events: NewLearningEvent[]): number {
    if (!events.length) return 0;
    tx(() => {
      const db = getDb();
      const ins = db.prepare(
        `INSERT INTO learning_events (id, session_id, type, video_time_sec, segment_id, payload_json, client_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const t = now();
      for (const e of events)
        ins.run(`evt_${nanoid(14)}`, sessionId, e.type, e.videoTimeSec, e.segmentId, JSON.stringify(e.payload), e.clientAt, t);
      const last = events[events.length - 1]!;
      db.prepare("UPDATE learning_sessions SET last_active_at = ?, last_position_sec = ? WHERE id = ?").run(
        t,
        last.videoTimeSec,
        sessionId,
      );
    });
    return events.length;
  },

  listEvents(sessionId: string): LearningEvent[] {
    return (
      getDb()
        .prepare("SELECT * FROM learning_events WHERE session_id = ? ORDER BY created_at, rowid")
        .all(sessionId) as unknown as EventRow[]
    ).map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      type: r.type as LearningEventType,
      videoTimeSec: r.video_time_sec,
      segmentId: r.segment_id,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      createdAt: r.client_at ?? r.created_at,
    }));
  },
};

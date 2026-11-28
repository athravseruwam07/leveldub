import type {
  AdaptedSegment,
  AudioTrack,
  CefrLevel,
  LanguageCode,
  SubtitleKind,
  SubtitleTrack,
  TrackStatus,
  VoiceAssignment,
} from "@leveldub/shared";
import { nanoid } from "nanoid";
import { mediaUrl } from "../storage/paths.js";
import { getDb, now, tx } from "./database.js";

export interface TrackRecord {
  id: string;
  videoId: string;
  language: LanguageCode;
  level: CefrLevel;
  status: TrackStatus;
  audioPath: string | null;
  backgroundMode: "separated" | "ducked" | null;
  voices: Record<string, VoiceAssignment>;
  /** Models and settings used, for reproducibility and cache keys. */
  generation: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TrackSegmentRecord {
  trackId: string;
  segmentId: string;
  index: number;
  text: string;
  clipPath: string | null;
  start: number;
  end: number;
  tempo: number;
  rawDuration: number | null;
}

interface TrackRow {
  id: string;
  video_id: string;
  language: string;
  level: string;
  status: string;
  audio_path: string | null;
  background_mode: string | null;
  voices_json: string;
  generation_json: string;
  created_at: string;
  updated_at: string;
}

interface SegRow {
  track_id: string;
  segment_id: string;
  idx: number;
  text: string;
  clip_path: string | null;
  start_sec: number;
  end_sec: number;
  tempo: number;
  raw_duration: number | null;
}

interface SubRow {
  id: string;
  video_id: string;
  track_id: string | null;
  language: string;
  kind: string;
  level: string | null;
  vtt_path: string;
}

function trackFromRow(r: TrackRow): TrackRecord {
  return {
    id: r.id,
    videoId: r.video_id,
    language: r.language as LanguageCode,
    level: r.level as CefrLevel,
    status: r.status as TrackStatus,
    audioPath: r.audio_path,
    backgroundMode: r.background_mode as TrackRecord["backgroundMode"],
    voices: JSON.parse(r.voices_json) as Record<string, VoiceAssignment>,
    generation: JSON.parse(r.generation_json) as Record<string, unknown>,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toTrackDto(t: TrackRecord): AudioTrack {
  return {
    id: t.id,
    videoId: t.videoId,
    language: t.language,
    level: t.level,
    status: t.status,
    audioUrl: t.status === "ready" ? mediaUrl(t.audioPath, Date.parse(t.updatedAt)) : null,
    backgroundMode: t.backgroundMode,
    voices: t.voices,
    createdAt: t.createdAt,
  };
}

export function toAdaptedDto(s: TrackSegmentRecord): AdaptedSegment {
  return {
    trackId: s.trackId,
    segmentId: s.segmentId,
    text: s.text,
    clipUrl: mediaUrl(s.clipPath),
    start: s.start,
    end: s.end,
    tempo: s.tempo,
  };
}

export function toSubtitleDto(r: SubRow): SubtitleTrack {
  return {
    id: r.id,
    videoId: r.video_id,
    trackId: r.track_id,
    language: r.language as LanguageCode,
    kind: r.kind as SubtitleKind,
    level: r.level as CefrLevel | null,
    vttUrl: mediaUrl(r.vtt_path) ?? "",
  };
}

export const tracks = {
  get(id: string): TrackRecord | null {
    const r = getDb().prepare("SELECT * FROM tracks WHERE id = ?").get(id) as TrackRow | undefined;
    return r ? trackFromRow(r) : null;
  },

  find(videoId: string, language: string, level: string): TrackRecord | null {
    const r = getDb()
      .prepare("SELECT * FROM tracks WHERE video_id = ? AND language = ? AND level = ?")
      .get(videoId, language, level) as TrackRow | undefined;
    return r ? trackFromRow(r) : null;
  },

  listForVideo(videoId: string): TrackRecord[] {
    return (
      getDb().prepare("SELECT * FROM tracks WHERE video_id = ? ORDER BY created_at").all(videoId) as unknown as TrackRow[]
    ).map(trackFromRow);
  },

  /** Get the (video, language, level) track, creating a pending one if needed. */
  upsertPending(videoId: string, language: LanguageCode, level: CefrLevel): TrackRecord {
    const existing = this.find(videoId, language, level);
    if (existing) {
      if (existing.status !== "ready") this.update(existing.id, { status: "pending" });
      return this.get(existing.id)!;
    }
    const id = `trk_${nanoid(12)}`;
    const t = now();
    getDb()
      .prepare(
        `INSERT INTO tracks (id, video_id, language, level, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, videoId, language, level, t, t);
    return this.get(id)!;
  },

  update(
    id: string,
    patch: Partial<Pick<TrackRecord, "status" | "audioPath" | "backgroundMode" | "voices" | "generation">>,
  ): TrackRecord {
    const cur = this.get(id);
    if (!cur) throw new Error(`Track ${id} not found`);
    const n = { ...cur, ...patch };
    getDb()
      .prepare(
        `UPDATE tracks SET status = ?, audio_path = ?, background_mode = ?, voices_json = ?, generation_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(n.status, n.audioPath, n.backgroundMode, JSON.stringify(n.voices), JSON.stringify(n.generation), now(), id);
    return this.get(id)!;
  },

  segments(trackId: string): TrackSegmentRecord[] {
    return (
      getDb().prepare("SELECT * FROM track_segments WHERE track_id = ? ORDER BY idx").all(trackId) as unknown as SegRow[]
    ).map((r) => ({
      trackId: r.track_id,
      segmentId: r.segment_id,
      index: r.idx,
      text: r.text,
      clipPath: r.clip_path,
      start: r.start_sec,
      end: r.end_sec,
      tempo: r.tempo,
      rawDuration: r.raw_duration,
    }));
  },

  /** Atomically publish a finished track: its lines, subtitles and status. */
  publish(
    trackId: string,
    lines: TrackSegmentRecord[],
    subtitles: { language: LanguageCode; kind: SubtitleKind; level: CefrLevel | null; vttPath: string }[],
    patch: Partial<Pick<TrackRecord, "audioPath" | "backgroundMode" | "voices" | "generation">>,
  ) {
    const track = this.get(trackId);
    if (!track) throw new Error(`Track ${trackId} not found`);
    tx(() => {
      const db = getDb();
      db.prepare("DELETE FROM track_segments WHERE track_id = ?").run(trackId);
      const ins = db.prepare(
        `INSERT INTO track_segments (track_id, segment_id, idx, text, clip_path, start_sec, end_sec, tempo, raw_duration)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const l of lines)
        ins.run(trackId, l.segmentId, l.index, l.text, l.clipPath, l.start, l.end, l.tempo, l.rawDuration);
      db.prepare("DELETE FROM subtitle_tracks WHERE track_id = ?").run(trackId);
      const sub = db.prepare(
        `INSERT INTO subtitle_tracks (id, video_id, track_id, language, kind, level, vtt_path) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of subtitles) sub.run(`sub_${nanoid(10)}`, track.videoId, trackId, s.language, s.kind, s.level, s.vttPath);
      this.update(trackId, { ...patch, status: "ready" });
    });
  },

  subtitles(trackId: string): SubtitleTrack[] {
    return (
      getDb().prepare("SELECT * FROM subtitle_tracks WHERE track_id = ? ORDER BY kind DESC").all(trackId) as unknown as SubRow[]
    ).map(toSubtitleDto);
  },
};

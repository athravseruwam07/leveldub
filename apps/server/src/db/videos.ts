import type { LanguageCode, Video, VideoSourceType } from "@leveldub/shared";
import { mediaUrl } from "../storage/paths.js";
import { getDb, now } from "./database.js";

/** Server-side video record, including file locations. */
export interface VideoRecord {
  id: string;
  sourceType: VideoSourceType;
  sourceRef: string;
  sourceKey: string;
  title: string;
  durationSec: number;
  width: number | null;
  height: number | null;
  sourceLanguage: LanguageCode;
  videoPath: string | null;
  posterPath: string | null;
  audioPath: string | null;
  sttAudioPath: string | null;
  backgroundPath: string | null;
  backgroundMode: "separated" | "ducked" | null;
  ingestStatus: "pending" | "ready";
  createdAt: string;
}

interface Row {
  id: string;
  source_type: string;
  source_ref: string;
  source_key: string;
  title: string;
  duration_sec: number;
  width: number | null;
  height: number | null;
  source_language: string;
  video_path: string | null;
  poster_path: string | null;
  audio_path: string | null;
  stt_audio_path: string | null;
  background_path: string | null;
  background_mode: string | null;
  ingest_status: string;
  created_at: string;
}

function fromRow(r: Row): VideoRecord {
  return {
    id: r.id,
    sourceType: r.source_type as VideoSourceType,
    sourceRef: r.source_ref,
    sourceKey: r.source_key,
    title: r.title,
    durationSec: r.duration_sec,
    width: r.width,
    height: r.height,
    sourceLanguage: r.source_language as LanguageCode,
    videoPath: r.video_path,
    posterPath: r.poster_path,
    audioPath: r.audio_path,
    sttAudioPath: r.stt_audio_path,
    backgroundPath: r.background_path,
    backgroundMode: r.background_mode as VideoRecord["backgroundMode"],
    ingestStatus: r.ingest_status as VideoRecord["ingestStatus"],
    createdAt: r.created_at,
  };
}

export function toVideoDto(v: VideoRecord): Video {
  return {
    id: v.id,
    sourceType: v.sourceType,
    sourceRef: v.sourceType === "upload" ? v.sourceRef : v.sourceRef,
    sourceKey: v.sourceKey,
    title: v.title,
    durationSec: v.durationSec,
    width: v.width,
    height: v.height,
    sourceLanguage: v.sourceLanguage,
    videoUrl: v.ingestStatus === "ready" || v.videoPath ? mediaUrl(v.videoPath) : null,
    posterUrl: mediaUrl(v.posterPath),
    createdAt: v.createdAt,
  };
}

export const videos = {
  get(id: string): VideoRecord | null {
    const r = getDb().prepare("SELECT * FROM videos WHERE id = ?").get(id) as Row | undefined;
    return r ? fromRow(r) : null;
  },

  findBySourceKey(sourceKey: string): VideoRecord | null {
    const r = getDb().prepare("SELECT * FROM videos WHERE source_key = ?").get(sourceKey) as Row | undefined;
    return r ? fromRow(r) : null;
  },

  listRecent(limit = 20): VideoRecord[] {
    return (getDb().prepare("SELECT * FROM videos ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as Row[]).map(
      fromRow,
    );
  },

  insert(v: Pick<VideoRecord, "id" | "sourceType" | "sourceRef" | "sourceKey" | "title" | "sourceLanguage">): VideoRecord {
    getDb()
      .prepare(
        `INSERT INTO videos (id, source_type, source_ref, source_key, title, source_language, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(v.id, v.sourceType, v.sourceRef, v.sourceKey, v.title, v.sourceLanguage, now());
    return this.get(v.id)!;
  },

  update(id: string, patch: Partial<Omit<VideoRecord, "id" | "createdAt">>): VideoRecord {
    const columns: Record<string, string> = {
      sourceType: "source_type",
      sourceRef: "source_ref",
      sourceKey: "source_key",
      title: "title",
      durationSec: "duration_sec",
      width: "width",
      height: "height",
      sourceLanguage: "source_language",
      videoPath: "video_path",
      posterPath: "poster_path",
      audioPath: "audio_path",
      sttAudioPath: "stt_audio_path",
      backgroundPath: "background_path",
      backgroundMode: "background_mode",
      ingestStatus: "ingest_status",
    };
    const entries = Object.entries(patch).filter(([k]) => k in columns);
    if (entries.length) {
      const sql = `UPDATE videos SET ${entries.map(([k]) => `${columns[k]} = ?`).join(", ")} WHERE id = ?`;
      getDb()
        .prepare(sql)
        .run(...entries.map(([, v]) => (v ?? null) as string | number | null), id);
    }
    return this.get(id)!;
  },
};

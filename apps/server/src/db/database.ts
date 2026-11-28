import { DatabaseSync } from "node:sqlite";
import { paths } from "../storage/paths.js";

/**
 * SQLite via Node's built-in driver: zero native builds, synchronous calls,
 * and one file on disk. Schema changes are append-only migrations.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE videos (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    source_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    duration_sec REAL NOT NULL DEFAULT 0,
    width INTEGER,
    height INTEGER,
    source_language TEXT NOT NULL,
    video_path TEXT,
    poster_path TEXT,
    audio_path TEXT,
    stt_audio_path TEXT,
    background_path TEXT,
    background_mode TEXT,
    ingest_status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE TABLE transcripts (
    video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    detected_language TEXT,
    language_probability REAL,
    raw_path TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE segments (
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    speaker TEXT NOT NULL,
    text TEXT NOT NULL,
    words_json TEXT NOT NULL,
    PRIMARY KEY (video_id, id)
  );
  CREATE INDEX segments_by_time ON segments(video_id, start_sec);

  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
    kind TEXT NOT NULL,
    input_json TEXT NOT NULL,
    target_language TEXT NOT NULL,
    level TEXT NOT NULL,
    status TEXT NOT NULL,
    stage TEXT NOT NULL,
    stage_progress REAL NOT NULL DEFAULT 0,
    progress REAL NOT NULL DEFAULT 0,
    skipped_stages_json TEXT NOT NULL DEFAULT '[]',
    detail TEXT,
    error_json TEXT,
    track_id TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX jobs_by_video ON jobs(video_id, created_at);

  CREATE TABLE tracks (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    level TEXT NOT NULL,
    status TEXT NOT NULL,
    audio_path TEXT,
    background_mode TEXT,
    voices_json TEXT NOT NULL DEFAULT '{}',
    generation_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (video_id, language, level)
  );

  CREATE TABLE track_segments (
    track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    segment_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    text TEXT NOT NULL,
    clip_path TEXT,
    start_sec REAL NOT NULL,
    end_sec REAL NOT NULL,
    tempo REAL NOT NULL DEFAULT 1,
    raw_duration REAL,
    PRIMARY KEY (track_id, segment_id)
  );

  CREATE TABLE subtitle_tracks (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    kind TEXT NOT NULL,
    level TEXT,
    vtt_path TEXT NOT NULL
  );

  CREATE TABLE learning_sessions (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    track_id TEXT REFERENCES tracks(id) ON DELETE SET NULL,
    language TEXT NOT NULL,
    level TEXT NOT NULL,
    started_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL,
    last_position_sec REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE learning_events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES learning_sessions(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    video_time_sec REAL NOT NULL,
    segment_id TEXT,
    payload_json TEXT NOT NULL DEFAULT '{}',
    client_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX learning_events_by_session ON learning_events(session_id, created_at);
  CREATE INDEX learning_events_by_segment ON learning_events(segment_id);
  `,
  `
  CREATE TABLE cloned_voices (
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    speaker TEXT NOT NULL,
    voice_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    PRIMARY KEY (video_id, speaker)
  );
  `,
  `
  CREATE TABLE tutor_answers (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES learning_sessions(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    segment_id TEXT,
    answer_json TEXT NOT NULL,
    speech_path TEXT,
    pronunciation_path TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX tutor_answers_by_session ON tutor_answers(session_id, created_at);

  CREATE TABLE quizzes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES learning_sessions(id) ON DELETE CASCADE,
    track_id TEXT NOT NULL,
    level TEXT NOT NULL,
    quiz_json TEXT NOT NULL,
    result_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX quizzes_by_session ON quizzes(session_id, created_at);
  `,
];

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!db) throw new Error("Database not initialised");
  return db;
}

export function initDb(file = paths.db): DatabaseSync {
  db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null };
  const current = row.v ?? 0;
  MIGRATIONS.forEach((sql, i) => {
    const version = i + 1;
    if (version <= current) return;
    db!.exec("BEGIN");
    try {
      db!.exec(sql);
      db!.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, now());
      db!.exec("COMMIT");
    } catch (err) {
      db!.exec("ROLLBACK");
      throw err;
    }
  });
  return db;
}

export function now(): string {
  return new Date().toISOString();
}

/** Run fn inside a transaction. */
export function tx<T>(fn: () => T): T {
  const d = getDb();
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

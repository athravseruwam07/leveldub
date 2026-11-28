import type { DialogueSegment, Word } from "@leveldub/shared";
import { getDb, now, tx } from "./database.js";

interface Row {
  video_id: string;
  id: string;
  idx: number;
  start_sec: number;
  end_sec: number;
  speaker: string;
  text: string;
  words_json: string;
}

function fromRow(r: Row): DialogueSegment {
  return {
    id: r.id,
    videoId: r.video_id,
    index: r.idx,
    start: r.start_sec,
    end: r.end_sec,
    speaker: r.speaker,
    text: r.text,
    words: JSON.parse(r.words_json) as Word[],
  };
}

export interface TranscriptRecord {
  videoId: string;
  language: string;
  provider: string;
  model: string;
  detectedLanguage: string | null;
  languageProbability: number | null;
  rawPath: string;
}

export const segments = {
  listForVideo(videoId: string): DialogueSegment[] {
    return (
      getDb().prepare("SELECT * FROM segments WHERE video_id = ? ORDER BY idx").all(videoId) as unknown as Row[]
    ).map(fromRow);
  },

  /** Replace the canonical transcript and its segments for a video. */
  replaceForVideo(transcript: TranscriptRecord, list: DialogueSegment[]) {
    tx(() => {
      const db = getDb();
      db.prepare("DELETE FROM segments WHERE video_id = ?").run(transcript.videoId);
      db.prepare(
        `INSERT OR REPLACE INTO transcripts
           (video_id, language, provider, model, detected_language, language_probability, raw_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        transcript.videoId,
        transcript.language,
        transcript.provider,
        transcript.model,
        transcript.detectedLanguage,
        transcript.languageProbability,
        transcript.rawPath,
        now(),
      );
      const insert = db.prepare(
        `INSERT INTO segments (video_id, id, idx, start_sec, end_sec, speaker, text, words_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of list)
        insert.run(transcript.videoId, s.id, s.index, s.start, s.end, s.speaker, s.text, JSON.stringify(s.words));
    });
  },

  hasTranscript(videoId: string): boolean {
    return !!getDb().prepare("SELECT 1 FROM transcripts WHERE video_id = ?").get(videoId);
  },
};

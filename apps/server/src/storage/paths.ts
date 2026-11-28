/**
 * On-disk layout. Videos and tracks are stored separately so any number of
 * dubbed tracks (languages × levels) can sit alongside one untouched video.
 *
 *   data/app.db
 *   data/cache/<namespace>/<hash>.*        content-addressed AI results
 *   data/videos/<videoId>/video.mp4        original visuals + audio (playable)
 *   data/videos/<videoId>/poster.jpg
 *   data/videos/<videoId>/audio.wav        44.1 kHz stereo master audio
 *   data/videos/<videoId>/stt.mp3          compact mono audio for transcription
 *   data/videos/<videoId>/background.wav   original audio with voices removed
 *   data/videos/<videoId>/transcript.json  raw transcription response
 *   data/tracks/<trackId>/dub.m4a          full-length dubbed audio
 *   data/tracks/<trackId>/clips/<seg>.m4a  one clip per dialogue line
 *   data/tracks/<trackId>/<lang>.vtt       subtitles
 *   data/tmp/<jobId>/                      scratch space, deleted after each job
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";

const root = config.dataDir;

export const paths = {
  root,
  db: path.join(root, "app.db"),
  cacheDir: (namespace: string) => path.join(root, "cache", namespace),
  videoDir: (videoId: string) => path.join(root, "videos", videoId),
  trackDir: (trackId: string) => path.join(root, "tracks", trackId),
  tmpDir: (name: string) => path.join(root, "tmp", name),
  uploadsDir: () => path.join(root, "tmp", "uploads"),
};

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Map a file inside data/videos or data/tracks to its public /media URL. */
export function mediaUrl(filePath: string | null | undefined, version?: string | number): string | null {
  if (!filePath) return null;
  const rel = path.relative(root, filePath).split(path.sep).join("/");
  if (!rel.startsWith("videos/") && !rel.startsWith("tracks/")) return null;
  return `/media/${rel}${version !== undefined ? `?v=${version}` : ""}`;
}

export function initStorage() {
  for (const dir of [root, path.join(root, "videos"), path.join(root, "tracks"), path.join(root, "tmp"), paths.uploadsDir()])
    ensureDir(dir);
}

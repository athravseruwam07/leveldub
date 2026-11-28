import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");

// Load the repo-root .env once (Node's built-in loader; real env vars win).
const envFile = path.join(REPO_ROOT, ".env");
if (existsSync(envFile)) {
  const before = { ...process.env };
  process.loadEnvFile(envFile);
  for (const [k, v] of Object.entries(before)) if (v !== undefined && v !== "") process.env[k] = v;
}

function str(name: string, fallback = ""): string {
  const v = process.env[name]?.trim();
  return v ? v : fallback;
}

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const dataDir = path.resolve(REPO_ROOT, str("DATA_DIR", "./data"));

export const config = {
  port: num("PORT", 8787),
  host: str("HOST", "127.0.0.1"),
  isProduction: process.env.NODE_ENV === "production",
  dataDir,
  webDistDir: path.join(REPO_ROOT, "apps/web/dist"),
  maxVideoSeconds: num("MAX_VIDEO_SECONDS", 900),
  maxUploadMb: num("MAX_UPLOAD_MB", 500),
  jobConcurrency: num("JOB_CONCURRENCY", 2),
  separation: str("SEPARATION", "auto") as "auto" | "demucs" | "off",
  /** htdemucs (fast) or htdemucs_ft (cleaner separation, about 4x slower). */
  demucsModel: str("DEMUCS_MODEL", "htdemucs"),
  /**
   * Clone each original speaker (ElevenLabs Instant Voice Cloning) so the
   * Spanish is spoken in their own voice. Off by default: only enable for
   * videos whose speakers you have the right to clone.
   */
  voiceCloning: str("VOICE_CLONING", "off") === "on",
  gemini: {
    apiKey: str("GEMINI_API_KEY"),
    model: str("GEMINI_MODEL", "gemini-4-hydrogen"),
    fallbackModel: str("GEMINI_FALLBACK_MODEL", "gemini-3.5-flash-lite"),
    thinkingLevel: str("GEMINI_THINKING_LEVEL", "low").toLowerCase(),
  },
  elevenlabs: {
    apiKey: str("ELEVENLABS_API_KEY"),
    baseUrl: str("ELEVENLABS_BASE_URL", "https://api.elevenlabs.io"),
    sttModel: str("ELEVENLABS_STT_MODEL", "scribe_v2"),
    ttsModel: str("ELEVENLABS_TTS_MODEL", "eleven_multilingual_v2"),
    ttsConcurrency: num("ELEVENLABS_TTS_CONCURRENCY", 3),
  },
  binaries: {
    ffmpeg: str("FFMPEG_PATH", "ffmpeg"),
    ffprobe: str("FFPROBE_PATH", "ffprobe"),
    ytdlp: str("YTDLP_PATH", "yt-dlp"),
    demucs: str("DEMUCS_PATH", "demucs"),
  },
};

/** Problems the UI should show before the user submits anything. */
export function configWarnings(): string[] {
  const warnings: string[] = [];
  if (!config.gemini.apiKey) warnings.push("GEMINI_API_KEY is not set in .env, so dialogue can't be adapted.");
  if (!config.elevenlabs.apiKey)
    warnings.push("ELEVENLABS_API_KEY is not set in .env, so videos can't be transcribed or voiced.");
  return warnings;
}

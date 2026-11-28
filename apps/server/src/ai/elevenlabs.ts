/**
 * ElevenLabs integration: speech-to-text (Scribe) and text-to-speech.
 * Nothing outside src/ai/ talks to ElevenLabs directly.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { LANGUAGES, type LanguageCode } from "@leveldub/shared";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { createLogger } from "../logger.js";
import { cachedFile, cachedJson, hashKey, sha256File } from "./cache.js";
import { fetchWithRetry, HttpError, limiter } from "./http.js";

const logger = createLogger("elevenlabs");

function headers(extra: Record<string, string> = {}) {
  if (!config.elevenlabs.apiKey)
    throw new AppError("MISSING_ELEVENLABS_KEY", "ElevenLabs isn't configured. Add ELEVENLABS_API_KEY to .env.");
  return { "xi-api-key": config.elevenlabs.apiKey, ...extra };
}

function mapError(err: unknown, what: string): never {
  if (err instanceof HttpError) {
    if (err.status === 401)
      throw new AppError("ELEVENLABS_AUTH", "ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY.", { cause: err });
    if (err.status === 402 || /quota|credits|insufficient/i.test(err.body))
      throw new AppError("ELEVENLABS_QUOTA", "The ElevenLabs account is out of credits for this video.", { cause: err });
    if (err.status === 429)
      throw new AppError("ELEVENLABS_BUSY", "ElevenLabs is busy right now. Retry in a minute.", { retryable: true, cause: err });
  }
  throw new AppError("ELEVENLABS_FAILED", `ElevenLabs couldn't ${what}. Retrying usually helps.`, {
    retryable: true,
    cause: err,
  });
}

// ── Speech to text ─────────────────────────────────────────────────────────

export interface ScribeWord {
  text: string;
  type: "word" | "spacing" | "audio_event";
  start?: number;
  end?: number;
  speaker_id?: string;
  logprob?: number;
}

export interface ScribeResult {
  language_code: string;
  language_probability: number;
  text: string;
  words: ScribeWord[];
}

/** Transcribe with word timestamps and speaker diarization. Cached by audio hash. */
export async function transcribe(audioFile: string): Promise<ScribeResult> {
  const model = config.elevenlabs.sttModel;
  const key = hashKey("scribe", model, await sha256File(audioFile), "v1");
  return cachedJson("stt", key, async () => {
    const started = Date.now();
    const form = new FormData();
    form.set("model_id", model);
    form.set("diarize", "true");
    form.set("timestamps_granularity", "word");
    form.set("tag_audio_events", "false");
    form.set("file", new Blob([new Uint8Array(await readFile(audioFile))], { type: "audio/mpeg" }), path.basename(audioFile));
    try {
      const res = await fetchWithRetry(
        `${config.elevenlabs.baseUrl}/v1/speech-to-text`,
        { method: "POST", headers: headers(), body: form },
        { label: "ElevenLabs STT", timeoutMs: 15 * 60_000, retries: 3 },
      );
      const json = (await res.json()) as ScribeResult;
      logger.info("Transcribed audio", {
        model,
        words: json.words?.length ?? 0,
        language: json.language_code,
        seconds: ((Date.now() - started) / 1000).toFixed(1),
      });
      return json;
    } catch (err) {
      mapError(err, "transcribe the audio");
    }
  });
}

/**
 * Transcribe a short spoken question (push-to-talk). Language is detected,
 * so learners can ask in English, Spanish or a mix. Not cached: every
 * question is new.
 */
export async function transcribeClip(audio: Buffer, mimeType: string): Promise<string> {
  const form = new FormData();
  form.set("model_id", config.elevenlabs.sttModel);
  form.set("tag_audio_events", "false");
  form.set("diarize", "false");
  const ext = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
  form.set("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `question.${ext}`);
  try {
    const res = await fetchWithRetry(
      `${config.elevenlabs.baseUrl}/v1/speech-to-text`,
      { method: "POST", headers: headers(), body: form },
      { label: "ElevenLabs STT (question)", timeoutMs: 30_000, retries: 2 },
    );
    const json = (await res.json()) as { text?: string };
    return (json.text ?? "").replace(/\s+/g, " ").trim();
  } catch (err) {
    mapError(err, "understand the question");
  }
}

// ── Text to speech ─────────────────────────────────────────────────────────

export interface TtsRequest {
  text: string;
  voiceId: string;
  languageCode: string;
  speed: number;
  previousText?: string;
  nextText?: string;
}

const ttsLimit = limiter(config.elevenlabs.ttsConcurrency);

/** Models that accept language_code (multilingual v2 rejects it). */
function supportsLanguageCode(model: string) {
  return !model.includes("multilingual_v2") && !model.includes("monolingual");
}

export const TTS_VOICE_SETTINGS = { stability: 0.5, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true };

/** Synthesize one line to MP3. Cached by every input that changes the audio. */
export async function synthesize(req: TtsRequest): Promise<string> {
  const model = config.elevenlabs.ttsModel;
  const speed = Math.min(1.2, Math.max(0.7, req.speed));
  const body: Record<string, unknown> = {
    text: req.text,
    model_id: model,
    voice_settings: { ...TTS_VOICE_SETTINGS, speed },
    seed: 7,
    previous_text: req.previousText || undefined,
    next_text: req.nextText || undefined,
  };
  if (supportsLanguageCode(model)) body.language_code = req.languageCode;
  const key = hashKey("tts", req.voiceId, body);
  return cachedFile("tts", key, "mp3", () =>
    ttsLimit(async () => {
      try {
        const res = await fetchWithRetry(
          `${config.elevenlabs.baseUrl}/v1/text-to-speech/${encodeURIComponent(req.voiceId)}?output_format=mp3_44100_128`,
          { method: "POST", headers: headers({ "content-type": "application/json" }), body: JSON.stringify(body) },
          { label: "ElevenLabs TTS", timeoutMs: 90_000, retries: 5 },
        );
        return Buffer.from(await res.arrayBuffer());
      } catch (err) {
        if (err instanceof HttpError && err.status === 401 && /voice_access_denied|requires verification/i.test(err.body))
          throw new VoiceUnavailableError(req.voiceId, "Voice requires verification");
        mapError(err, `generate ${LANGUAGES[req.languageCode as LanguageCode]?.name ?? "dubbed"} speech`);
      }
    }),
  );
}

// ── Voices ─────────────────────────────────────────────────────────────────

export interface ElevenVoice {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
}

let voicesCache: Promise<ElevenVoice[]> | null = null;

export class VoiceLimitError extends Error {}

/** A voice ElevenLabs won't speak with (e.g. a clone that needs verification). */
export class VoiceUnavailableError extends Error {
  constructor(
    readonly voiceId: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Instant Voice Cloning: create a voice from a clean speech sample.
 * Only use for speakers you have the right to clone.
 */
export async function cloneVoice(opts: { name: string; sample: Buffer; description: string }): Promise<string> {
  const form = new FormData();
  form.set("name", opts.name.slice(0, 100));
  form.set("description", opts.description.slice(0, 500));
  form.set("remove_background_noise", "false"); // samples are already isolated voices
  form.set("labels", JSON.stringify({ source: "leveldub" }));
  form.append("files", new Blob([new Uint8Array(opts.sample)], { type: "audio/mpeg" }), "sample.mp3");
  try {
    const res = await fetchWithRetry(
      `${config.elevenlabs.baseUrl}/v1/voices/add`,
      { method: "POST", headers: headers(), body: form },
      { label: "ElevenLabs voice clone", timeoutMs: 120_000, retries: 2 },
    );
    const json = (await res.json()) as { voice_id?: string; requires_verification?: boolean };
    if (!json.voice_id) throw new Error("No voice_id in clone response");
    voicesCache = null;
    if (json.requires_verification) {
      // Unusable without manual verification in the ElevenLabs app.
      await deleteVoice(json.voice_id);
      throw new VoiceUnavailableError(json.voice_id, "Cloned voice requires verification");
    }
    return json.voice_id;
  } catch (err) {
    if (err instanceof HttpError && /voice_limit_reached|maximum amount of custom voices/i.test(err.body))
      throw new VoiceLimitError("Custom voice limit reached");
    throw err;
  }
}

export async function deleteVoice(voiceId: string): Promise<void> {
  try {
    await fetchWithRetry(
      `${config.elevenlabs.baseUrl}/v1/voices/${encodeURIComponent(voiceId)}`,
      { method: "DELETE", headers: headers() },
      { label: "ElevenLabs voice delete", timeoutMs: 20_000, retries: 1 },
    );
  } catch (err) {
    if (!(err instanceof HttpError && (err.status === 404 || err.status === 400))) throw err;
  }
  voicesCache = null;
}

/** Voices available to this account (premade + owned). Cached per process. */
export function listVoices(): Promise<ElevenVoice[]> {
  voicesCache ??= (async () => {
    try {
      const res = await fetchWithRetry(
        `${config.elevenlabs.baseUrl}/v1/voices`,
        { headers: headers() },
        { label: "ElevenLabs voices", timeoutMs: 20_000, retries: 2 },
      );
      const json = (await res.json()) as { voices?: ElevenVoice[] };
      return json.voices ?? [];
    } catch (err) {
      voicesCache = null;
      logger.warn("Could not list voices; using built-in defaults", { error: String(err) });
      return [];
    }
  })();
  return voicesCache;
}

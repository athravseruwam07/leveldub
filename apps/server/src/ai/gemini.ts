/**
 * Google Gemini integration via the Interactions API: structured-JSON
 * generation for dialogue adaptation, plus audio understanding for speaker
 * voice profiles. Nothing outside src/ai/ talks to Gemini directly.
 *
 * Models are tried in order: a quality model first and a fast fallback for
 * overload (503), rate limits (429) and timeouts, so a busy model degrades
 * latency or polish rather than failing the job.
 */
import { GoogleGenAI } from "@google/genai";
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { createLogger } from "../logger.js";

const logger = createLogger("gemini");

let client: GoogleGenAI | null = null;

function ai(): GoogleGenAI {
  if (!config.gemini.apiKey)
    throw new AppError("MISSING_GEMINI_KEY", "Gemini isn't configured. Add GEMINI_API_KEY to .env.");
  // v1beta: required for audio inputs on the Interactions API.
  client ??= new GoogleGenAI({ apiKey: config.gemini.apiKey, apiVersion: "v1beta" });
  return client;
}

/** One part of a multimodal input. */
export type InputPart = { type: "text"; text: string } | { type: "audio"; data: string; mime_type: string };

export function text(t: string): InputPart {
  return { type: "text", text: t };
}

export function inlineAudio(data: Buffer, mimeType = "audio/mpeg"): InputPart {
  return { type: "audio", data: data.toString("base64"), mime_type: mimeType };
}

export interface JsonRequest {
  /** Label for logs. */
  label: string;
  system: string;
  parts: InputPart[];
  /** JSON Schema the response must match. */
  schema: Record<string, unknown>;
  temperature?: number;
  /** "quality" tries the main model first; "fast" tries the fallback first. */
  tier?: "quality" | "fast";
  timeoutMs?: number;
}

interface InteractionResult {
  status?: string;
  output_text?: string;
  steps?: { type: string; content?: { type: string; text?: string }[] }[];
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
}

function outputText(r: InteractionResult): string | undefined {
  if (r.output_text) return r.output_text;
  return r.steps
    ?.filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
}

/** Models that recently reported overload are skipped until this time. */
const cooldownUntil = new Map<string, number>();
const COOLDOWN_MS = 2 * 60_000;

function modelChain(tier: "quality" | "fast"): string[] {
  const chain = tier === "quality" ? [config.gemini.model, config.gemini.fallbackModel] : [config.gemini.fallbackModel, config.gemini.model];
  const unique = [...new Set(chain.filter(Boolean))];
  const ready = unique.filter((m) => (cooldownUntil.get(m) ?? 0) <= Date.now());
  // Never skip everything: if all are cooling down, try them anyway.
  return ready.length ? ready : unique;
}

async function callOnce(model: string, req: JsonRequest, timeoutMs: number): Promise<{ value: unknown; usage: InteractionResult["usage"] }> {
  const input = req.parts.length === 1 && req.parts[0]!.type === "text" ? req.parts[0]!.text : req.parts;
  const params = {
    model,
    input,
    system_instruction: req.system,
    response_format: { type: "text", mime_type: "application/json", schema: req.schema },
    generation_config: { temperature: req.temperature ?? 0.4, thinking_level: config.gemini.thinkingLevel, max_output_tokens: 32_000 },
    store: false,
  };
  const r = (await ai().interactions.create(params as Parameters<GoogleGenAI["interactions"]["create"]>[0], {
    fetch_options: { signal: AbortSignal.timeout(timeoutMs) },
    retries: { strategy: "none" },
  } as Parameters<GoogleGenAI["interactions"]["create"]>[1])) as InteractionResult;
  if (r.status && r.status !== "completed") throw new Error(`Interaction ended with status ${r.status}`);
  const out = outputText(r);
  if (!out) throw new Error("Gemini returned no text");
  return { value: JSON.parse(out), usage: r.usage };
}

function statusOf(err: unknown): number {
  const s = (err as { status?: unknown }).status;
  return typeof s === "number" ? s : 0;
}

/**
 * Generate JSON matching `schema`. Each model in the chain gets up to two
 * attempts; overload, rate limits and timeouts move on to the next model.
 */
export async function generateJson<T>(req: JsonRequest): Promise<T> {
  const chain = modelChain(req.tier ?? "quality");
  const timeoutMs = req.timeoutMs ?? 90_000;
  let lastErr: unknown = null;
  for (const model of chain) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const started = Date.now();
      try {
        // A model with a fallback behind it gets less patience: a slow 503 should not stall the job.
        const isLast = model === chain[chain.length - 1];
        const { value, usage } = await callOnce(model, req, isLast ? timeoutMs : Math.min(timeoutMs, 45_000));
        logger.info(`${req.label} ok`, {
          model,
          ms: Date.now() - started,
          inTokens: usage?.total_input_tokens,
          outTokens: usage?.total_output_tokens,
          thoughtTokens: usage?.total_thought_tokens,
        });
        return value as T;
      } catch (err) {
        lastErr = err;
        const status = statusOf(err);
        const msg = String((err as Error)?.message ?? err).slice(0, 240);
        if (status === 401 || status === 403 || /API key not valid/i.test(msg))
          throw new AppError("GEMINI_AUTH", "Gemini rejected the API key. Check GEMINI_API_KEY.", { cause: err });
        const overloaded = status === 429 || status === 503 || status === 404 || /timeout|aborted/i.test(msg);
        logger.warn(`${req.label} failed on ${model}`, { attempt, status, ms: Date.now() - started, error: msg });
        if (overloaded) {
          // Busy or slow: cool this model down and move to the next one right away.
          // A daily quota won't recover in minutes: rest that model for an hour.
          const daily = status === 429 && /per day/i.test(msg);
          cooldownUntil.set(model, Date.now() + (daily ? 60 * 60_000 : COOLDOWN_MS));
          break;
        }
        if (status === 400) break; // request shape not accepted by this model
        await sleep(1000 * attempt);
      }
    }
  }
  throw new AppError("GEMINI_FAILED", "The language model is busy or unavailable right now. Retry in a minute.", {
    retryable: true,
    cause: lastErr,
  });
}

/** Models identity for cache keys: results depend on which model produced them. */
export function geminiModel(): string {
  return `${config.gemini.model}|${config.gemini.fallbackModel}`;
}

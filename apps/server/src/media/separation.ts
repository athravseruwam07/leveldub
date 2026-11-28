import { rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { createLogger } from "../logger.js";
import { commandExists, run } from "./process.js";

const logger = createLogger("separation");

let available: Promise<boolean> | null = null;

/** Is Demucs installed and allowed by config? Checked once. */
export function separationAvailable(): Promise<boolean> {
  if (config.separation === "off") return Promise.resolve(false);
  available ??= commandExists(config.binaries.demucs, ["--help"]).then((ok) => {
    if (!ok && config.separation === "demucs") logger.error("SEPARATION=demucs but demucs is not installed");
    logger.info(ok ? "Demucs available: voices will be removed from background audio" : "Demucs not found: using ducking");
    return ok;
  });
  return available;
}

/**
 * Split the original audio into voice and everything else, keeping the
 * non-voice stem (music, effects, ambience) as the dub's background.
 * Returns the background path, or null if separation isn't possible.
 */
export async function separateBackground(
  masterWav: string,
  outputWav: string,
  workDir: string,
  /** Also keep the isolated voices (used to clone speakers). */
  vocalsWav?: string,
): Promise<string | null> {
  if (existsSync(outputWav) && (!vocalsWav || existsSync(vocalsWav))) return outputWav;
  if (!(await separationAvailable())) return null;
  const started = Date.now();
  const device = process.platform === "darwin" && process.arch === "arm64" ? "mps" : "cpu";
  const attempt = async (dev: string) =>
    run(config.binaries.demucs, [
      "--two-stems",
      "vocals",
      "-n",
      config.demucsModel,
      "-d",
      dev,
      "--segment",
      "7",
      "-o",
      workDir,
      "--filename",
      "{stem}.{ext}",
      masterWav,
    ]);
  let r = await attempt(device);
  if (r.code !== 0 && device !== "cpu") {
    logger.warn("Demucs failed on GPU, retrying on CPU", { stderr: r.stderr.slice(-300) });
    r = await attempt("cpu");
  }
  const stem = path.join(workDir, config.demucsModel, "no_vocals.wav");
  if (r.code !== 0 || !existsSync(stem)) {
    logger.error("Demucs separation failed; falling back to ducking", { stderr: r.stderr.slice(-500) });
    return null;
  }
  await rename(stem, outputWav);
  const voices = path.join(workDir, config.demucsModel, "vocals.wav");
  if (vocalsWav && existsSync(voices)) await rename(voices, vocalsWav);
  await rm(path.join(workDir, config.demucsModel), { recursive: true, force: true });
  logger.info("Separated background audio", { seconds: ((Date.now() - started) / 1000).toFixed(1) });
  return outputWav;
}

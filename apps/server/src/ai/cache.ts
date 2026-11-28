import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { paths } from "../storage/paths.js";

/**
 * Content-addressed cache for AI results. Keys hash every input that
 * affects the output (model, prompt version, text, voice…), so retries and
 * repeated videos never pay for the same call twice.
 */
export function hashKey(...parts: unknown[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(typeof p === "string" ? p : JSON.stringify(p)).update("\u0000");
  return h.digest("hex").slice(0, 32);
}

export async function sha256File(file: string): Promise<string> {
  const { createReadStream } = await import("node:fs");
  const h = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(file)
      .on("data", (c) => h.update(c))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return h.digest("hex");
}

function cacheFile(namespace: string, key: string, ext: string) {
  return path.join(paths.cacheDir(namespace), key.slice(0, 2), `${key}.${ext}`);
}

async function atomicWrite(file: string, data: string | Buffer) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

export async function cachedJson<T>(namespace: string, key: string, produce: () => Promise<T>): Promise<T> {
  const file = cacheFile(namespace, key, "json");
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8")) as T;
  const value = await produce();
  await atomicWrite(file, JSON.stringify(value));
  return value;
}

/** Cache binary output; returns the cached file path. */
export async function cachedFile(
  namespace: string,
  key: string,
  ext: string,
  produce: () => Promise<Buffer>,
): Promise<string> {
  const file = cacheFile(namespace, key, ext);
  if (existsSync(file)) return file;
  await atomicWrite(file, await produce());
  return file;
}

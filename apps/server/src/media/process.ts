import { spawn } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Called for each stdout/stderr line (for progress parsing). */
  onLine?: (line: string, stream: "stdout" | "stderr") => void;
  signal?: AbortSignal;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Keep only the last N chars of output to bound memory. */
  maxBuffer?: number;
}

/** Run a command without a shell; never rejects on non-zero exit. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const max = opts.maxBuffer ?? 2_000_000;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, signal: opts.signal });
    let stdout = "";
    let stderr = "";
    const partial = { stdout: "", stderr: "" };
    const onData = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stream === "stdout") stdout = (stdout + text).slice(-max);
      else stderr = (stderr + text).slice(-max);
      if (opts.onLine) {
        const buf = partial[stream] + text;
        const lines = buf.split(/\r?\n|\r/);
        partial[stream] = lines.pop() ?? "";
        for (const l of lines) if (l) opts.onLine(l, stream);
      }
    };
    child.stdout.on("data", onData("stdout"));
    child.stderr.on("data", onData("stderr"));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

export async function commandExists(cmd: string, versionArgs: string[] = ["--version"]): Promise<boolean> {
  try {
    const r = await run(cmd, versionArgs);
    return r.code === 0;
  } catch {
    return false;
  }
}

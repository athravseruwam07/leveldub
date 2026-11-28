/** Minimal structured logger shared by the HTTP layer and background jobs. */
type Level = "debug" | "info" | "warn" | "error";

const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = order[(process.env.LOG_LEVEL as Level) ?? "info"] ?? order.info;

function write(level: Level, scope: string, msg: string, fields?: Record<string, unknown>) {
  if (order[level] < threshold) return;
  const time = new Date().toISOString().slice(11, 23);
  const extra = fields && Object.keys(fields).length ? " " + JSON.stringify(fields) : "";
  const line = `${time} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}${extra}`;
  (level === "error" || level === "warn" ? console.error : console.log)(line);
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (m, f) => write("debug", scope, m, f),
    info: (m, f) => write("info", scope, m, f),
    warn: (m, f) => write("warn", scope, m, f),
    error: (m, f) => write("error", scope, m, f),
    child: (s) => createLogger(`${scope}:${s}`),
  };
}

export const log = createLogger("app");

// LevelDub ↔ VoiceOS: a dependency-free MCP server over stdio.
// VoiceOS launches it (`node leveldub.ts`, Node 23.6+, or `bun leveldub.ts`)
// and calls these tools when the user speaks. Each tool calls the local
// LevelDub server, which forwards commands to the open player.
// Protocol: newline-delimited JSON-RPC 2.0. stdout carries protocol messages
// only, so all logging goes to stderr.

import manifest from "./voiceos.integration.json" with { type: "json" };

type Json = Record<string, unknown>;
type Tool = (args: Json) => Json | Promise<Json>;

class ToolError extends Error {}

const BASE = (process.env.LEVELDUB_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");

async function api<T = Json>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new ToolError("LevelDub isn't running. Start it with pnpm start, then open a video.");
  }
  const data = (await res.json().catch(() => ({}))) as Json & { error?: { message?: string } };
  if (!res.ok) throw new ToolError(data.error?.message ?? `LevelDub returned an error (${res.status}).`);
  return data as T;
}

/** Send a player action to whatever is open; explain clearly when nothing is. */
async function command(action: Json, label: string, say: string): Promise<Json> {
  const r = await api<{ delivered: boolean }>("POST", "/api/live/command", { action, label, source: "voiceos" });
  if (!r.delivered) throw new ToolError("No LevelDub video is open right now. Open one in the browser first.");
  return { done: true, say };
}

const handlers: Record<string, Tool> = {
  leveldub_ask_tutor: async (args) => {
    const question = String(args.question ?? "").trim();
    if (!question) throw new ToolError("What would you like to know about the video?");
    const r = await api<{ answer: { speak: string; title: string; terms: { term: string; meaning: string }[]; line: { text: string; translation: string } | null } }>(
      "POST",
      "/api/tutor/ask",
      { question, source: "voiceos" },
    );
    return {
      say: r.answer.speak,
      card: { title: r.answer.title, line: r.answer.line, terms: r.answer.terms },
      note: "The video is paused and resumes automatically after the answer.",
    };
  },

  leveldub_playback: async (args) => {
    const seconds = Math.min(120, Math.max(1, Number(args.seconds ?? 10) || 10));
    switch (String(args.action)) {
      case "pause":
        return command({ type: "pause" }, "Paused", "Paused.");
      case "resume":
        return command({ type: "play" }, "Playing", "Continuing.");
      case "replay_line":
        return command({ type: "replaySegment" }, "Replaying the line", "Here it is again.");
      case "replay_slower":
        return command({ type: "replaySegment", rate: 0.7 }, "Replaying slower", "Here it is, slower.");
      case "rewind":
        return command({ type: "seekBy", seconds: -seconds }, `Back ${seconds} seconds`, `Going back ${seconds} seconds.`);
      case "skip_forward":
        return command({ type: "seekBy", seconds }, `Forward ${seconds} seconds`, `Skipping ahead ${seconds} seconds.`);
      case "previous_line":
        return command({ type: "previousSegment" }, "Previous line", "Previous line.");
      case "next_line":
        return command({ type: "nextSegment" }, "Next line", "Next line.");
      case "slow_down":
        return command({ type: "setRate", rate: 0.75 }, "Speed 0.75×", "Slowing the video down.");
      case "normal_speed":
        return command({ type: "setRate", rate: 1 }, "Normal speed", "Back to normal speed.");
      default:
        throw new ToolError("I can pause, resume, replay, slow down, rewind or skip.");
    }
  },

  leveldub_subtitles: async (args) => {
    const show = args.show === true || args.show === "true";
    const lang = String(args.language);
    const slots = lang === "both" ? ["target", "source"] : [lang === "english" ? "source" : "target"];
    for (const slot of slots) {
      const r = await api<{ delivered: boolean }>("POST", "/api/live/command", {
        action: { type: "setSubtitleVisible", slot, visible: show },
        label: `${lang === "both" ? "Subtitles" : lang === "english" ? "English subtitles" : "Spanish subtitles"} ${show ? "on" : "off"}`,
        source: "voiceos",
      });
      if (!r.delivered) throw new ToolError("No LevelDub video is open right now.");
    }
    const what = lang === "both" ? "All subtitles" : lang === "english" ? "English subtitles" : "Spanish subtitles";
    return { done: true, say: `${what} ${show ? "on" : "off"}.` };
  },

  leveldub_audio: async (args) => {
    const english = args.language === "english";
    return command(
      { type: "setAudioMode", mode: english ? "original" : "dubbed" },
      english ? "Original audio" : "Spanish audio",
      english ? "Playing the original English audio." : "Back to the Spanish dub.",
    );
  },

  leveldub_difficulty: async (args) => {
    const body: Json = {};
    if (typeof args.level === "string" && args.level) body.level = args.level;
    else body.direction = args.change === "harder" ? "harder" : "easier";
    const r = await api<{ status: string; message: string; to: string }>("POST", "/api/live/difficulty", body);
    return { status: r.status, level: r.to, say: r.message };
  },

  leveldub_now_playing: async () => {
    try {
      const r = await api<{ videoTitle: string; level: string; snapshot: { currentTime: number; playing: boolean } | null }>("GET", "/api/live/current");
      const t = Math.floor(r.snapshot?.currentTime ?? 0);
      const at = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
      return {
        title: r.videoTitle,
        level: r.level,
        position: at,
        playing: r.snapshot?.playing ?? false,
        say: `You're watching "${r.videoTitle}" at level ${r.level}, ${r.snapshot?.playing ? "playing" : "paused"} at ${at}.`,
      };
    } catch (err) {
      if (err instanceof ToolError && /isn't running/.test(err.message)) throw err;
      return { say: "Nothing is open in LevelDub right now." };
    }
  },
};

// ── MCP over stdio ─────────────────────────────────────────────────────────

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const tools = manifest.tools.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }));
const log = (...parts: unknown[]) => console.error("[leveldub]", ...parts);
const send = (msg: Json) => process.stdout.write(JSON.stringify(msg) + "\n");

async function handle(method: string, params: Json): Promise<Json> {
  switch (method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: manifest.id, version: manifest.version },
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools };
    case "tools/call": {
      const name = String(params.name);
      const handler = handlers[name];
      if (!handler) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
      const started = Date.now();
      try {
        const data = await handler((params.arguments as Json) ?? {});
        log(`${name} ok in ${Date.now() - started}ms`);
        return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
      } catch (err) {
        const message = err instanceof ToolError ? err.message : "LevelDub hit an unexpected error.";
        log(`${name} failed:`, err instanceof ToolError ? err.message : err);
        return { content: [{ type: "text", text: message }], isError: true };
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

async function onLine(line: string) {
  if (!line.trim()) return;
  let msg: Json;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const { id, method } = msg as { id?: string | number; method?: string };
  if (id === undefined || id === null) return; // notifications
  try {
    send({ jsonrpc: "2.0", id, result: await handle(String(method), (msg.params as Json) ?? {}) });
  } catch (err) {
    const e = err as { code?: number; message?: string };
    send({ jsonrpc: "2.0", id, error: { code: e.code ?? -32603, message: e.message ?? "Internal error" } });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    void onLine(line);
  }
});
process.stdin.on("end", () => process.exit(0));
log(`started v${manifest.version} → ${BASE}`);

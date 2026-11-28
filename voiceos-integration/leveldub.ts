// leveldub VoiceOS integration: a dependency-free MCP server over stdio.
// VoiceOS launches it with its bundled Bun (`bun leveldub.ts`, see the manifest; also runs under Node 23.6+).
// Protocol: newline-delimited JSON-RPC 2.0. stdout carries protocol messages
// only, so all logging goes to stderr.

import manifest from "./voiceos.integration.json" with { type: "json" };

type Json = Record<string, unknown>;
type Tool = (args: Json) => Json | Promise<Json>;

class ToolError extends Error {}

// Tool handlers, keyed by the tool names declared in voiceos.integration.json.
// Each returns plain data; the VoiceOS agent turns it into a spoken answer.
const handlers: Record<string, Tool> = {
  leveldub_ping: () => ({
    connected: true,
    version: manifest.version,
    time: new Date().toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" }),
  }),

  leveldub_roll_dice: (args) => {
    const count = intArg(args.count, 1, 1, 20, "count");
    const sides = intArg(args.sides, 6, 2, 1000, "sides");
    const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
    return { dice: `${count}d${sides}`, rolls, total: rolls.reduce((a, b) => a + b, 0) };
  },
};

function intArg(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ToolError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const tools = manifest.tools.map(({ name, title, description, inputSchema }) => ({
  name,
  title,
  description,
  inputSchema,
}));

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
        // Tool failures go back as results (isError) so the agent can explain them.
        const message = err instanceof ToolError ? err.message : "leveldub hit an unexpected error.";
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
  if (id === undefined || id === null) return; // notifications (e.g. notifications/initialized)
  try {
    const result = await handle(String(method), (msg.params as Json) ?? {});
    send({ jsonrpc: "2.0", id, result });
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
log(`started v${manifest.version}`);

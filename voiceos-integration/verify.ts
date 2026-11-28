// Smoke test: checks the manifest against the documented VoiceOS rules, then
// talks to leveldub.ts over stdio the way VoiceOS does.
// Run: bun verify.ts   (or VoiceOS's bundled bun, see README.md)

import manifest from "./voiceos.integration.json" with { type: "json" };

const problems: string[] = [];
const check = (ok: unknown, msg: string) => ok || problems.push(msg);

check(manifest.schemaVersion === 1, "schemaVersion must be 1");
check(/^[a-z0-9]+(\.[a-z0-9-]+)+$/.test(manifest.id), "id must be reverse-DNS lowercase");
check(/^\d+\.\d+\.\d+/.test(manifest.version), "version must be semver");
check(manifest.summary.length >= 1 && manifest.summary.length <= 140, "summary must be 1-140 chars");
check(manifest.tools.length > 0, "at least one tool is required");
for (const t of manifest.tools) {
  check(/^[a-z][a-z0-9_]*$/.test(t.name), `tool ${t.name}: name must be snake_case`);
  check(t.description?.length > 0, `tool ${t.name}: description is required`);
  check(t.inputSchema?.type === "object", `tool ${t.name}: inputSchema must be an object schema`);
}
for (const term of manifest.asr?.vocabulary ?? []) check(!term.includes(","), `asr term "${term}" has a comma`);

const proc = Bun.spawn([process.env.SERVER_RUNTIME ?? process.execPath, "leveldub.ts"], {
  cwd: import.meta.dir,
  stdin: "pipe",
  stdout: "pipe",
  stderr: "inherit",
});
const reader = proc.stdout.getReader();
const decoder = new TextDecoder();
let pending = "";
let nextId = 1;

async function rpc(method: string, params: object = {}) {
  const id = nextId++;
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  while (true) {
    const nl = pending.indexOf("\n");
    if (nl !== -1) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      const msg = JSON.parse(line);
      if (msg.id === id) return msg;
      continue;
    }
    const { value, done } = await reader.read();
    if (done) throw new Error("server exited");
    pending += decoder.decode(value);
  }
}

const init = await rpc("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "verify", version: "0" },
});
check(init.result?.capabilities?.tools, "initialize did not advertise tools");
proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const list = await rpc("tools/list");
const listed = list.result?.tools?.map((t: { name: string }) => t.name) ?? [];
check(JSON.stringify(listed) === JSON.stringify(manifest.tools.map((t) => t.name)), "tools/list does not match the manifest");

const ping = await rpc("tools/call", { name: "leveldub_ping", arguments: {} });
check(ping.result?.structuredContent?.connected === true, "leveldub_ping did not report connected");

const roll = await rpc("tools/call", { name: "leveldub_roll_dice", arguments: { count: 3, sides: 20 } });
const r = roll.result?.structuredContent;
check(r?.rolls?.length === 3 && r.rolls.every((n: number) => n >= 1 && n <= 20), "leveldub_roll_dice rolls out of range");
check(r?.total === r?.rolls?.reduce((a: number, b: number) => a + b, 0), "leveldub_roll_dice total is wrong");

const bad = await rpc("tools/call", { name: "leveldub_roll_dice", arguments: { sides: 1 } });
check(bad.result?.isError === true, "bad dice arguments should return isError");

const unknown = await rpc("tools/call", { name: "nope", arguments: {} });
check(unknown.error?.code === -32602, "unknown tool should return a JSON-RPC error");

proc.stdin.end();
await proc.exited;

console.log("ping:", JSON.stringify(ping.result.structuredContent));
console.log("roll:", JSON.stringify(r));
if (problems.length) {
  console.error(`\nFAILED (${problems.length}):\n- ` + problems.join("\n- "));
  process.exit(1);
}
console.log("\nAll checks passed.");

// End-to-end check of the VoiceOS integration against a running LevelDub
// server. It plays the part of an open player (learning session + live
// stream + state reports), then calls every MCP tool the way VoiceOS does and
// checks the commands that reach the "player".
//
//   node verify.ts [trackId]          (LevelDub must be running; LEVELDUB_URL to override)
//
// Note: leveldub_ask_tutor makes one real Gemini call. Difficulty is only
// tested toward levels that already exist, so no dub jobs are started.

import { spawn } from "node:child_process";
import manifest from "./voiceos.integration.json" with { type: "json" };

const BASE = (process.env.LEVELDUB_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const problems: string[] = [];
const check = (ok: unknown, msg: string) => ok || problems.push(msg);

// Manifest rules from the VoiceOS docs.
check(/^[a-z0-9]+(\.[a-z0-9-]+)+$/.test(manifest.id), "id must be reverse-DNS lowercase");
check(manifest.summary.length <= 140, "summary must be ≤140 chars");
for (const t of manifest.tools) {
  check(/^[a-z][a-z0-9_]*$/.test(t.name), `tool ${t.name}: snake_case name`);
  check(t.inputSchema?.type === "object", `tool ${t.name}: object inputSchema`);
}

const j = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: (await r.json()) as any };
};

// ── Fake player ────────────────────────────────────────────────────────────
const videos = (await j("GET", "/api/videos")).data as any[];
const trackId: string =
  process.argv[2] ?? videos.flatMap((v) => v.tracks).find((t: any) => t.status === "ready")?.id;
if (!trackId) throw new Error("No ready track; make one first.");
const manifestRes = (await j("GET", `/api/tracks/${trackId}/playback`)).data;
const session = (await j("POST", "/api/sessions", { trackId })).data;
const at = manifestRes.segments[Math.min(3, manifestRes.segments.length - 1)];
const snapshot = {
  currentTime: at.end - 0.1,
  duration: manifestRes.video.durationSec,
  playing: true,
  rate: 1,
  volume: 1,
  muted: false,
  audioMode: "dubbed",
  subtitles: { target: true, source: true },
  fullscreen: false,
  activeSegmentId: at.id,
};
const received: any[] = [];
const ctrl = new AbortController();
const stream = await fetch(`${BASE}/api/live/${session.id}/stream`, { signal: ctrl.signal });
void (async () => {
  const reader = stream.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (chunk.startsWith("data: ")) received.push(JSON.parse(chunk.slice(6)));
      }
    }
  } catch {}
})();
await j("POST", `/api/live/${session.id}/state`, { trackId, snapshot, visible: true });

// ── MCP client ─────────────────────────────────────────────────────────────
const proc = spawn(process.execPath, ["leveldub.ts"], { cwd: import.meta.dirname, stdio: ["pipe", "pipe", "inherit"] });
let pending = "";
const waiters = new Map<number, (m: any) => void>();
proc.stdout.on("data", (c) => {
  pending += c;
  let nl;
  while ((nl = pending.indexOf("\n")) >= 0) {
    const m = JSON.parse(pending.slice(0, nl));
    pending = pending.slice(nl + 1);
    waiters.get(m.id)?.(m);
  }
});
let nextId = 1;
const rpc = (method: string, params: object = {}) =>
  new Promise<any>((resolve) => {
    const id = nextId++;
    waiters.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const call = async (name: string, args: object) => {
  const before = received.length;
  const r = await rpc("tools/call", { name, arguments: args });
  await new Promise((res) => setTimeout(res, 150));
  return { result: r.result, commands: received.slice(before) };
};

await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "verify", version: "0" } });
const listed = (await rpc("tools/list")).result.tools.map((t: any) => t.name);
check(listed.length === manifest.tools.length, "tools/list should match the manifest");

const show = (label: string, r: { result: any; commands: any[] }) =>
  console.log(
    `${label.padEnd(28)} → ${r.result.isError ? "ERROR " + r.result.content[0].text : JSON.stringify(r.result.structuredContent?.say ?? r.result.structuredContent)}` +
      `  | player got: ${r.commands.map((c) => (c.type === "action" ? `${c.action.type}${c.action.rate ? "@" + c.action.rate : ""}${c.action.seconds ? "(" + c.action.seconds + ")" : ""}` : c.type)).join(", ") || "nothing"}`,
  );

let r = await call("leveldub_now_playing", {});
show("now playing", r);
check(String(r.result.structuredContent?.say).includes(manifestRes.video.title), "now_playing should name the video");

for (const [label, args, expectType] of [
  ["pause", { action: "pause" }, "pause"],
  ["resume", { action: "resume" }, "play"],
  ["say that again", { action: "replay_line" }, "replaySegment"],
  ["say that slower", { action: "replay_slower" }, "replaySegment"],
  ["go back ten seconds", { action: "rewind", seconds: 10 }, "seekBy"],
] as const) {
  r = await call("leveldub_playback", args);
  show(label, r);
  check(r.commands.some((c) => c.type === "action" && c.action.type === expectType && c.source === "voiceos"), `${label}: player should receive ${expectType}`);
}

r = await call("leveldub_subtitles", { language: "english", show: false });
show("hide English subtitles", r);
check(r.commands.some((c) => c.action?.type === "setSubtitleVisible" && c.action.slot === "source" && c.action.visible === false), "hide English subtitles");

r = await call("leveldub_audio", { language: "english" });
show("original audio", r);
check(r.commands.some((c) => c.action?.type === "setAudioMode" && c.action.mode === "original"), "switch to original audio");

const siblings = manifestRes.siblingTracks.filter((t: any) => t.status === "ready");
if (siblings.length) {
  r = await call("leveldub_difficulty", { level: siblings[0].level });
  show(`switch to ${siblings[0].level}`, r);
  check(r.commands.some((c) => c.type === "difficulty" && c.change.status === "ready" && c.change.trackId === siblings[0].id), "difficulty switch to an existing level");
} else console.log("switch level                 → skipped (no other ready level for this video)");

r = await call("leveldub_ask_tutor", { question: "What did he just say?" });
show("what did he just say?", r);
check(!r.result.isError && r.result.structuredContent?.say, "tutor should answer");
check(r.commands.some((c) => c.type === "tutor_thinking") && r.commands.some((c) => c.type === "tutor_answer"), "player should get thinking + answer");
check(r.commands.some((c) => c.type === "action" && c.action.type === "pause"), "tutor should pause the player");
const answer = r.commands.find((c) => c.type === "tutor_answer")?.answer;
if (answer) console.log(`  card: "${answer.title}" · intent ${answer.intent} · line ${answer.segmentId} · terms ${answer.terms.map((t: any) => t.term).join(", ")}`);

const insights = (await j("GET", `/api/sessions/${session.id}/insights`)).data;
console.log(`insights: struggle ${insights.struggleScore} · signals ${JSON.stringify(insights.signals)}`);
check(insights.signals.tutorQuestions === 1, "tutor question should be logged as a learning event");

ctrl.abort();
proc.stdin.end();
if (problems.length) {
  console.error(`\nFAILED (${problems.length}):\n- ` + problems.join("\n- "));
  process.exit(1);
}
console.log("\nAll VoiceOS integration checks passed.");
process.exit(0);

/**
 * Re-mix finished tracks with the current mixing method (no AI calls).
 *
 *   pnpm remix <trackId>     one track
 *   pnpm remix --all         every ready track
 */
import { getDb, initDb } from "../src/db/database.js";
import { remixTrack } from "../src/jobs/remix.js";
import { initStorage } from "../src/storage/paths.js";

initStorage();
initDb();
const arg = process.argv[2];
if (!arg) {
  console.error("usage: remix <trackId> | --all");
  process.exit(2);
}
const ids =
  arg === "--all"
    ? (getDb().prepare("SELECT id FROM tracks WHERE status = 'ready'").all() as { id: string }[]).map((r) => r.id)
    : [arg];
for (const id of ids) {
  const started = Date.now();
  await remixTrack(id);
  console.log(`remixed ${id} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

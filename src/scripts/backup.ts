import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { config } from "../config";

/**
 * Nightly database backup. Uses SQLite's online backup (consistent even while
 * the app is writing), writes a timestamped copy to the backups volume, and
 * keeps the newest N. Run inside the app container by the scoopies-backup timer:
 *   docker compose exec -T scoopies node dist/scripts/backup.js
 */

const KEEP = 14;

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function main(): Promise<void> {
  const dir = process.env.BACKUP_DIR || "/app/backups";
  fs.mkdirSync(dir, { recursive: true });

  const dest = path.join(dir, `scoopies-${stamp()}.sqlite`);
  const db = new Database(config.dbPath, { readonly: true });
  await db.backup(dest);
  db.close();

  // Prune to the newest KEEP files (names sort chronologically).
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^scoopies-.*\.sqlite$/.test(f))
    .sort();
  for (const f of files.slice(0, Math.max(0, files.length - KEEP))) {
    fs.rmSync(path.join(dir, f), { force: true });
  }

  const kept = Math.min(files.length, KEEP);
  console.log(`[backup] wrote ${dest} — keeping newest ${kept}`);
}

main().catch((err) => {
  console.error("[backup] failed:", err);
  process.exit(1);
});

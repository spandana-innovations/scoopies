import fs from "fs";
import Database from "better-sqlite3";
import { config } from "../config";
import { logger } from "../utils/logger";
import { migrate } from "./schema";

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = new Database(config.dbPath);
  migrate(db);
  logger.info({ path: config.dbPath }, "SQLite database ready");

  dbInstance = db;
  return db;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

/**
 * Backups of the SQLite database: what the admin page shows (database size, when the last backup was written) and
 * the restore check (`npm run restore-check`, server/restoreCheck.ts), which proves a backup actually opens.
 *
 * The compose stack's `backup` sidecar (backup/backup.sh) writes `watchparty-<UTC time>.db` into $DATA_DIR/backups
 * every night and keeps the newest 7. Only `*.db` files count as backups: the sidecar's temporary `.partial` copies
 * and anything else in the folder are ignored.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION } from "./db.ts";

/** The database file's name in $DATA_DIR */
export const DB_FILE = "watchparty.db";
/** The backups folder's name in $DATA_DIR */
export const BACKUP_DIR = "backups";

/** Tables whose row counts the restore check prints (the ones worth eyeballing after a restore) */
export const MAIN_TABLES = [
  "rooms",
  "users",
  "invites",
  "history",
  "account_rooms",
  "subtitle_offsets",
  "subtitles",
  "taste_swipes",
  "series_progress",
  "watchlist",
  "usage_sessions",
  "usage_plays",
] as const;

const fileSize = (file: string) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

/** Bytes on disk of the database: the file plus its write-ahead log (0 for files that don't exist) */
export function databaseBytes(dbFile: string): number {
  return fileSize(dbFile) + fileSize(dbFile + "-wal");
}

/** The newest backup in `dir` by modification time, or null when there's none (or no such folder) */
export function newestBackup(
  dir: string,
): { file: string; mtimeMs: number } | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  let newest: { file: string; mtimeMs: number } | null = null;
  for (const entry of entries) {
    if (
      !entry.isFile() ||
      entry.name.startsWith(".") ||
      !entry.name.endsWith(".db")
    ) {
      continue;
    }
    const file = path.join(dir, entry.name);
    try {
      const { mtimeMs } = fs.statSync(file);
      if (!newest || mtimeMs > newest.mtimeMs) {
        newest = { file, mtimeMs };
      }
    } catch {
      // Removed meanwhile (the sidecar rotating)
    }
  }
  return newest;
}

/** GET /admin/overview's storage numbers for a data folder */
export function storageInfo(dataDir: string): {
  dbBytes: number;
  lastBackupAt: number | null;
} {
  const latest = newestBackup(path.join(dataDir, BACKUP_DIR));
  return {
    dbBytes: databaseBytes(path.join(dataDir, DB_FILE)),
    lastBackupAt: latest ? Math.round(latest.mtimeMs) : null,
  };
}

export interface BackupReport {
  file: string;
  bytes: number;
  mtimeMs: number;
  /** PRAGMA integrity_check's lines ("ok" alone when it's fine) */
  integrity: string[];
  userVersion: number;
  /** Row counts of MAIN_TABLES; null for a table the backup doesn't have */
  counts: Record<string, number | null>;
}

/**
 * Checks a backup without touching it: copies it to a temporary file, opens the copy, runs PRAGMA integrity_check,
 * reads PRAGMA user_version and counts the rows of the main tables. Throws when the file can't be read or opened.
 */
export function inspectBackup(file: string): BackupReport {
  const stat = fs.statSync(file);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-restore-check-"));
  const copy = path.join(tmpDir, "check.db");
  try {
    fs.copyFileSync(file, copy);
    const db = new DatabaseSync(copy);
    try {
      const integrity = (
        db.prepare("PRAGMA integrity_check").all() as Record<string, unknown>[]
      )
        // One row per problem, though a row can hold several lines
        .flatMap((row) => String(Object.values(row)[0]).split("\n"))
        .filter(Boolean);
      const userVersion = Number(
        (db.prepare("PRAGMA user_version").get() as { user_version: number })
          .user_version,
      );
      const tables = new Set(
        (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all() as { name: string }[]
        ).map((t) => t.name),
      );
      const counts: Record<string, number | null> = {};
      for (const table of MAIN_TABLES) {
        counts[table] = tables.has(table)
          ? Number(
              (
                db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as {
                  n: number;
                }
              ).n,
            )
          : null;
      }
      return {
        file,
        bytes: stat.size,
        mtimeMs: stat.mtimeMs,
        integrity,
        userVersion,
        counts,
      };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * What's wrong with a backup (empty = it's restorable): a failed integrity check, a schema newer than this app knows
 * (restore it with a newer version), or tables missing from a backup that claims to be fully migrated. An older
 * schema is fine: the app migrates it on start.
 */
export function backupProblems(
  report: BackupReport,
  schemaVersion = SCHEMA_VERSION,
): string[] {
  const problems: string[] = [];
  if (report.integrity.length !== 1 || report.integrity[0] !== "ok") {
    problems.push(
      `integrity_check failed: ${report.integrity.slice(0, 5).join("; ")}`,
    );
  }
  if (report.userVersion > schemaVersion) {
    problems.push(
      `schema version ${report.userVersion} is newer than this app's ${schemaVersion}`,
    );
  }
  if (report.userVersion >= schemaVersion) {
    const missing = Object.keys(report.counts).filter(
      (t) => report.counts[t] === null,
    );
    if (missing.length) {
      problems.push(`missing tables: ${missing.join(", ")}`);
    }
  }
  return problems;
}

/**
 * `npm run restore-check [file]` (server/restoreCheck.ts): checks the given backup, or the newest one in
 * $DATA_DIR/backups, prints what it found and returns the exit code (0 = restorable, 1 = a problem).
 */
export function runRestoreCheck(opts: {
  args: string[];
  dataDir: string;
  log: (line: string) => void;
  now?: number;
  schemaVersion?: number;
}): number {
  const { log } = opts;
  const schemaVersion = opts.schemaVersion ?? SCHEMA_VERSION;
  const backupDir = path.resolve(opts.dataDir, BACKUP_DIR);
  const file = opts.args[0]
    ? path.resolve(opts.args[0])
    : newestBackup(backupDir)?.file;
  if (!file) {
    log(`restore-check: no backups found in ${backupDir}`);
    return 1;
  }
  let report: BackupReport;
  try {
    report = inspectBackup(file);
  } catch (e) {
    log(`restore-check: can't read ${file}: ${(e as Error).message}`);
    return 1;
  }
  const ageHours = ((opts.now ?? Date.now()) - report.mtimeMs) / 3_600_000;
  log(`Backup:         ${report.file}`);
  log(
    `Size:           ${report.bytes} bytes, written ${ageHours.toFixed(1)} h ago`,
  );
  log(
    `Integrity:      ${report.integrity.slice(0, 5).join("; ")}${
      report.integrity.length > 5
        ? ` (and ${report.integrity.length - 5} more)`
        : ""
    }`,
  );
  log(
    `Schema version: ${report.userVersion} (this app: ${schemaVersion}${
      report.userVersion < schemaVersion ? ", migrated on start" : ""
    })`,
  );
  log("Rows:");
  for (const [table, n] of Object.entries(report.counts)) {
    log(`  ${table.padEnd(18)} ${n === null ? "(no table)" : n}`);
  }
  const problems = backupProblems(report, schemaVersion);
  if (problems.length) {
    for (const p of problems) {
      log(`PROBLEM: ${p}`);
    }
    return 1;
  }
  log("OK: this backup opens and is restorable.");
  return 0;
}

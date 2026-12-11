import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, SCHEMA_VERSION } from "./db.ts";
import {
  backupProblems,
  databaseBytes,
  inspectBackup,
  MAIN_TABLES,
  newestBackup,
  runRestoreCheck,
  storageInfo,
  type BackupReport,
} from "./backups.ts";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-backups-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, bytes: number, mtimeMs?: number) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes));
  if (mtimeMs !== undefined) {
    fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  }
  return file;
};

/** A real, migrated database with a few rows, closed so it can be copied like a backup */
const makeBackup = (name: string, mtimeMs?: number) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  db.prepare(
    "INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt) VALUES (?, ?, ?, ?)",
  ).run("/a", "{}", 1, 1);
  db.prepare(
    "INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt) VALUES (?, ?, ?, ?)",
  ).run("/b", "{}", 1, 1);
  // Fold the WAL into the file, like sqlite3 .backup's output
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.exec("PRAGMA journal_mode = DELETE");
  db.close();
  if (mtimeMs !== undefined) {
    fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  }
  return file;
};

const report = (over: Partial<BackupReport> = {}): BackupReport => ({
  file: "/x.db",
  bytes: 10,
  mtimeMs: 0,
  integrity: ["ok"],
  userVersion: SCHEMA_VERSION,
  counts: Object.fromEntries(MAIN_TABLES.map((t) => [t, 0])),
  ...over,
});

describe("databaseBytes", () => {
  it("adds the write-ahead log to the file", () => {
    const db = write("watchparty.db", 1000);
    expect(databaseBytes(db)).toBe(1000);
    write("watchparty.db-wal", 24);
    expect(databaseBytes(db)).toBe(1024);
  });

  it("is 0 when there's no file (an in-memory database)", () => {
    expect(databaseBytes(path.join(dir, "none.db"))).toBe(0);
  });
});

describe("newestBackup", () => {
  it("picks the newest .db file by modification time", () => {
    write("watchparty-20261201-030000.db", 1, 1_000_000);
    const newest = write("watchparty-20261203-030000.db", 1, 3_000_000);
    write("watchparty-20261202-030000.db", 1, 2_000_000);
    expect(newestBackup(dir)).toEqual({ file: newest, mtimeMs: 3_000_000 });
  });

  it("ignores partial copies, other files and folders", () => {
    const real = write("watchparty-1.db", 1, 1_000_000);
    write(".watchparty-2.db.partial", 1, 5_000_000);
    write(".hidden.db", 1, 5_000_000);
    write("notes.txt", 1, 5_000_000);
    fs.mkdirSync(path.join(dir, "folder.db"));
    expect(newestBackup(dir)?.file).toBe(real);
  });

  it("is null for an empty or missing folder", () => {
    expect(newestBackup(dir)).toBeNull();
    expect(newestBackup(path.join(dir, "missing"))).toBeNull();
  });
});

describe("storageInfo", () => {
  it("reports the database size and the newest backup's time", () => {
    write("watchparty.db", 4096);
    write("watchparty.db-wal", 100);
    write("backups/watchparty-1.db", 10, 1_700_000_000_000);
    expect(storageInfo(dir)).toEqual({
      dbBytes: 4196,
      lastBackupAt: 1_700_000_000_000,
    });
  });

  it("has no backup time without backups", () => {
    expect(storageInfo(dir)).toEqual({ dbBytes: 0, lastBackupAt: null });
  });
});

describe("inspectBackup", () => {
  it("checks a copy: integrity, schema version and row counts", () => {
    const file = makeBackup("backups/watchparty-1.db");
    const before = fs.readFileSync(file);
    const r = inspectBackup(file);
    expect(r).toMatchObject({
      file,
      integrity: ["ok"],
      userVersion: SCHEMA_VERSION,
    });
    expect(r.counts.rooms).toBe(2);
    expect(r.counts.users).toBe(0);
    expect(backupProblems(r)).toEqual([]);
    // The backup itself is untouched, and no temporary copy is left behind
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.existsSync(file + "-wal")).toBe(false);
  });

  it("reports tables an older backup doesn't have yet", () => {
    const file = path.join(dir, "old.db");
    const db = openDatabase(file);
    db.exec("DROP TABLE taste_swipes; PRAGMA user_version = 7");
    db.exec("PRAGMA journal_mode = DELETE");
    db.close();
    const r = inspectBackup(file);
    expect(r.counts.taste_swipes).toBeNull();
    expect(r.userVersion).toBe(7);
    // Older schemas are fine: the app migrates them on start
    expect(backupProblems(r, 8)).toEqual([]);
  });

  it("throws for a file that isn't a database", () => {
    const file = path.join(dir, "garbage.db");
    fs.writeFileSync(file, "x".repeat(4096));
    expect(() => inspectBackup(file)).toThrow();
  });
});

describe("backupProblems", () => {
  it("flags a failed integrity check", () => {
    expect(
      backupProblems(report({ integrity: ["row 3 missing", "page 7 bad"] })),
    ).toEqual(["integrity_check failed: row 3 missing; page 7 bad"]);
  });

  it("flags a schema newer than the app's", () => {
    expect(backupProblems(report({ userVersion: 9 }), 8)).toEqual([
      "schema version 9 is newer than this app's 8",
    ]);
  });

  it("flags missing tables in a fully migrated backup", () => {
    expect(
      backupProblems(
        report({ counts: { rooms: 1, users: null, history: null } }),
      ),
    ).toEqual(["missing tables: users, history"]);
  });
});

describe("runRestoreCheck", () => {
  const run = (args: string[] = []) => {
    const lines: string[] = [];
    const code = runRestoreCheck({
      args,
      dataDir: dir,
      log: (l) => lines.push(l),
      now: 1_700_000_000_000 + 5 * 3_600_000,
    });
    return { code, out: lines.join("\n") };
  };

  it("checks the newest backup and prints what it found", () => {
    makeBackup("backups/watchparty-1.db", 1_600_000_000_000);
    const newest = makeBackup("backups/watchparty-2.db", 1_700_000_000_000);
    const { code, out } = run();
    expect(code).toBe(0);
    expect(out).toContain(`Backup:         ${newest}`);
    expect(out).toContain("written 5.0 h ago");
    expect(out).toContain("Integrity:      ok");
    expect(out).toContain(
      `Schema version: ${SCHEMA_VERSION} (this app: ${SCHEMA_VERSION})`,
    );
    expect(out).toMatch(/rooms +2/);
    expect(out).toContain("OK: this backup opens and is restorable.");
  });

  it("checks a backup given as an argument", () => {
    const file = makeBackup("elsewhere/copy.db");
    const { code, out } = run([file]);
    expect(code).toBe(0);
    expect(out).toContain(file);
  });

  it("says when an older backup gets migrated, and prints missing tables", () => {
    const file = path.join(dir, "old.db");
    const db = openDatabase(file);
    db.exec("DROP TABLE taste_swipes; PRAGMA user_version = 1");
    db.close();
    const { code, out } = run([file]);
    expect(code).toBe(0);
    expect(out).toContain(", migrated on start)");
    expect(out).toMatch(/taste_swipes +\(no table\)/);
  });

  it("fails without backups", () => {
    const { code, out } = run();
    expect(code).toBe(1);
    expect(out).toContain("no backups found");
  });

  it("fails for a file it can't open", () => {
    const file = path.join(dir, "garbage.db");
    fs.writeFileSync(file, "x".repeat(4096));
    expect(run([file]).code).toBe(1);
    expect(run([path.join(dir, "missing.db")]).out).toContain("can't read");
  });

  it("fails for a corrupt backup and keeps the report short", () => {
    const file = path.join(dir, "corrupt.db");
    const db = new DatabaseSync(file);
    db.exec(`PRAGMA page_size = 1024;
      CREATE TABLE t (a INTEGER, b TEXT);
      CREATE INDEX ti ON t (b);
      WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000)
      INSERT INTO t SELECT x, printf('%08d-row', x) FROM c;`);
    db.close();
    // Scribble over cells of the last pages, keeping their headers: the file opens but its b-trees are wrong
    const fd = fs.openSync(file, "r+");
    const pages = fs.statSync(file).size / 1024;
    for (let p = pages - 15; p < pages - 3; p++) {
      fs.writeSync(fd, Buffer.alloc(300, 7), 0, 300, p * 1024 + 200);
    }
    fs.closeSync(fd);
    const { code, out } = run([file]);
    expect(code).toBe(1);
    expect(out).toContain("PROBLEM: integrity_check failed");
    expect(out).toMatch(/\(and \d+ more\)/);
    expect(out.split("\n").length).toBeLessThan(25);
  });

  it("fails and lists the problems of a bad backup", () => {
    const file = path.join(dir, "future.db");
    const db = openDatabase(file);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const { code, out } = run([file]);
    expect(code).toBe(1);
    expect(out).toContain("PROBLEM: schema version");
  });
});

// Upgrades from every schema version that was ever released (server/test/schemas.sql), and what else the database
// must do for the app: wait for a busy writer, keep subtitles that are used again, keep a scale without an offset.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectBackup, backupProblems } from "./backups.ts";
import {
  getRoom,
  getSubtitle,
  getSubtitleTiming,
  openDatabase,
  pruneSubtitles,
  saveRoomData,
  saveSubtitle,
  saveSubtitleTiming,
  SCHEMA_VERSION,
} from "./db.ts";
import { hashPasswordSync, verifyPassword } from "./passwords.ts";
import { getUserByUsername, insertUser } from "./users.ts";
import { listWatchlist } from "./watchlistStore.ts";

const VERSIONS = fs
  .readFileSync(path.join(import.meta.dirname, "../test/schemas.sql"), "utf8")
  .split(/^-- version \d+$/m)
  .slice(1);

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-db-"));
  file = path.join(dir, "watchparty.db");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A database file as version `n` left it */
function makeVersion(n: number) {
  const db = new DatabaseSync(file);
  for (const sql of VERSIONS.slice(0, n)) {
    db.exec(sql);
  }
  db.exec(`PRAGMA user_version = ${n}`);
  const rows = allRows(db);
  db.close();
  return rows;
}
type Row = Record<string, unknown>;
const tablesOf = (db: DatabaseSync) =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((t) => t.name);
const allRows = (db: DatabaseSync) =>
  Object.fromEntries(
    tablesOf(db).map((t) => [
      t,
      db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() as Row[],
    ]),
  );
/** Tables with their columns, and the indexes */
const schemaOf = (db: DatabaseSync) => ({
  tables: tablesOf(db).map((t) => [
    t,
    db.prepare(`PRAGMA table_info(${t})`).all(),
  ]),
  indexes: db
    .prepare(
      "SELECT name, tbl_name, replace(sql, char(10), ' ') AS sql FROM sqlite_master WHERE type = 'index' ORDER BY name",
    )
    .all(),
});

describe("migrations", () => {
  it("has a fixture for every version", () => {
    expect(VERSIONS).toHaveLength(SCHEMA_VERSION);
  });

  it.each(VERSIONS.map((_, i) => i + 1))(
    "from version %i: every row stays, and the schema is that of a new database",
    (version) => {
      const before = makeVersion(version);
      const db = openDatabase(file);
      const after = allRows(db);
      for (const [table, rows] of Object.entries(before)) {
        rows.forEach((row, i) => {
          const expected: Row = { ...row };
          if (table === "rooms" && version < 11 && row.data) {
            // Watch later moved out of the room
            const { watchlist: _, ...data } = JSON.parse(String(row.data));
            expected.data = JSON.stringify(data);
          }
          expect(after[table][i]).toMatchObject(expected);
        });
      }
      const fresh = openDatabase(":memory:");
      expect(schemaOf(db)).toEqual(schemaOf(fresh));
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: SCHEMA_VERSION,
      });
      // Watch later is on the host's list: the owner's for rooms from before accounts
      const host = version < 5 ? "owner" : "sam1";
      expect(listWatchlist(db, host).map((i) => i.title)).toEqual(
        version < 11 ? ["Film", "Clip"] : ["Clip"],
      );
      fresh.close();
      db.close();
    },
  );
});

describe("the open database", () => {
  it("waits for another writer instead of failing", () => {
    const db = openDatabase(file);
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    db.close();
  });

  it("keeps a subtitle that's uploaded again for its full time", () => {
    const db = openDatabase(file);
    const data = new Uint8Array([1, 2]);
    saveSubtitle(db, "h", data, 1000, 0);
    saveSubtitle(db, "h", data, 1000, 900);
    pruneSubtitles(db, 1500);
    expect(getSubtitle(db, "h", 1000, 1500)).toEqual(data);
    db.close();
  });

  it("keeps a time scale without an offset, and forgets only the default timing", () => {
    const db = openDatabase(file);
    saveSubtitleTiming(db, "v", { offset: 0, scale: 1.04 });
    expect(getSubtitleTiming(db, "v")).toEqual({ offset: 0, scale: 1.04 });
    saveSubtitleTiming(db, "v", { offset: 2, scale: 1 });
    expect(getSubtitleTiming(db, "v")).toEqual({ offset: 2, scale: 1 });
    saveSubtitleTiming(db, "v", { offset: 0, scale: 1 });
    expect(getSubtitleTiming(db, "v")).toBeUndefined();
    db.close();
  });
});

describe("a backup taken while the app is writing", () => {
  it("passes the check and brings rooms and logins back", async () => {
    const live = openDatabase(file);
    insertUser(live, {
      id: "sam1",
      username: "sam",
      passwordHash: hashPasswordSync("sam-password"),
    });
    saveRoomData(live, "/r", '{"video":"before"}', 1, "sam1");
    // The same online backup API as the sidecar's `sqlite3 .backup`; the row above is still in the WAL
    const copy = path.join(dir, "watchparty-20260101-030000.db");
    await backup(live, copy);
    saveRoomData(live, "/r", '{"video":"after"}', 2, "sam1");
    live.close();

    const bytes = fs.readFileSync(copy);
    const report = inspectBackup(copy);
    expect(backupProblems(report)).toEqual([]);
    expect(report.counts).toMatchObject({ rooms: 1, users: 1 });
    // Only looked at, not changed
    expect(fs.readFileSync(copy).equals(bytes)).toBe(true);

    fs.copyFileSync(copy, file);
    for (const old of ["-wal", "-shm"]) {
      fs.rmSync(file + old, { force: true });
    }
    const restored = openDatabase(file);
    expect(getRoom(restored, "/r")).toMatchObject({
      data: '{"video":"before"}',
      hostUserId: "sam1",
    });
    const { passwordHash } = getUserByUsername(restored, "sam")!;
    expect(await verifyPassword("sam-password", passwordHash)).toBe(true);
    restored.close();
  });

  it("from an older version is migrated when it's restored", () => {
    makeVersion(6);
    const report = inspectBackup(file);
    expect(report.userVersion).toBe(6);
    expect(backupProblems(report)).toEqual([]);
    const db = openDatabase(file);
    expect(getUserByUsername(db, "sam")).toMatchObject({ id: "sam1" });
    db.close();
  });

  it.each([
    ["cut off in the middle", (b: Buffer) => b.subarray(0, 6000)],
    [
      "damaged",
      (b: Buffer) => {
        const copy = Buffer.from(b);
        // Every page after the first
        copy.fill(0xff, 4096);
        return copy;
      },
    ],
  ])("that is %s doesn't pass", (_name, damage) => {
    makeVersion(SCHEMA_VERSION);
    fs.writeFileSync(file, damage(fs.readFileSync(file)));
    let problems: unknown[] = [];
    try {
      problems = backupProblems(inspectBackup(file));
    } catch (e) {
      problems = [e];
    }
    expect(problems.length).toBeGreaterThan(0);
  });
});

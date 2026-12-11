import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase } from "./utils/db.ts";
import { createHealth, readMemoryLimit, scanBackups } from "./health.ts";

describe("readMemoryLimit", () => {
  it("reads cgroup v2, then v1, and treats max / huge / missing as none", () => {
    const files =
      (map: Record<string, string>) =>
      (f: string): string => {
        if (!(f in map)) {
          throw new Error("ENOENT");
        }
        return map[f];
      };
    expect(
      readMemoryLimit(files({ "/sys/fs/cgroup/memory.max": "268435456\n" })),
    ).toBe(268435456);
    expect(
      readMemoryLimit(files({ "/sys/fs/cgroup/memory.max": "max\n" })),
    ).toBeNull();
    expect(
      readMemoryLimit(
        files({
          "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712",
        }),
      ),
    ).toBeNull();
    expect(
      readMemoryLimit(
        files({ "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1048576" }),
      ),
    ).toBe(1048576);
    expect(readMemoryLimit(files({}))).toBeNull();
    expect(
      typeof readMemoryLimit() === "number" || readMemoryLimit() === null,
    ).toBe(true);
  });
});

describe("scanBackups", () => {
  it("counts the backup script's files and finds the newest", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-backups-"));
    expect(scanBackups(path.join(dir, "missing"))).toEqual({
      present: false,
      count: 0,
      newestAt: null,
      newestBytes: null,
    });
    expect(scanBackups(dir)).toEqual({
      present: true,
      count: 0,
      newestAt: null,
      newestBytes: null,
    });
    fs.writeFileSync(path.join(dir, "watchparty-20261201-030000.db"), "aa");
    fs.writeFileSync(path.join(dir, "watchparty-20261202-030000.db"), "bbbb");
    fs.writeFileSync(path.join(dir, ".watchparty-x.db.partial"), "c");
    fs.utimesSync(
      path.join(dir, "watchparty-20261201-030000.db"),
      new Date(1000),
      new Date(1000),
    );
    expect(scanBackups(dir)).toMatchObject({
      present: true,
      count: 2,
      newestBytes: 4,
    });
    fs.rmSync(dir, { recursive: true });
  });
});

describe("createHealth", () => {
  const make = (overrides: Partial<Parameters<typeof createHealth>[0]> = {}) =>
    createHealth({
      db: openDatabase(":memory:"),
      dbFile: null,
      backupDir: "/nonexistent",
      loadedRooms: () => 2,
      now: () => 10_000,
      startedAt: 4_000,
      memoryLimit: () => 256,
      integrations: [
        {
          id: "ok",
          label: "Ok",
          configured: true,
          test: async () => "3 found",
        },
        { id: "plain", label: "Plain", configured: true, test: async () => {} },
        {
          id: "bad",
          label: "Bad",
          configured: true,
          test: async () => {
            throw new Error("https://secret.example/key");
          },
        },
        {
          id: "slow",
          label: "Slow",
          configured: true,
          test: async () => {
            const e = new Error("x");
            e.name = "TimeoutError";
            throw e;
          },
        },
        { id: "off", label: "Off", configured: false, detail: "off" },
      ],
      ...overrides,
    });

  it("reports the process and the integrations", () => {
    const info = make().info();
    expect(info).toMatchObject({
      version: expect.any(String),
      node: process.version,
      startedAt: 4_000,
      uptimeSec: 6,
      memory: { limitBytes: 256 },
      rooms: { loaded: 2, stored: 0, pinned: 0 },
      database: { walBytes: null },
      backups: { present: false },
    });
    expect(info.database.sizeBytes).toBeGreaterThan(0);
    expect(info.integrations.map((i) => [i.id, i.testable, i.detail])).toEqual([
      ["ok", true, null],
      ["plain", true, null],
      ["bad", true, null],
      ["slow", true, null],
      ["off", false, "off"],
    ]);
  });

  it("reads the WAL size next to the database file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-db-"));
    const file = path.join(dir, "watchparty.db");
    const db = openDatabase(file);
    db.exec("CREATE TABLE t (x)");
    expect(make({ db, dbFile: file }).info().database.walBytes).toBeGreaterThan(
      0,
    );
    expect(
      make({ db, dbFile: path.join(dir, "other.db") }).info().database.walBytes,
    ).toBe(0);
    db.close();
    fs.rmSync(dir, { recursive: true });
  });

  it("runs live checks, reducing failures to a word", async () => {
    const health = make();
    expect(await health.test("ok")).toMatchObject({
      ok: true,
      detail: "3 found",
    });
    expect(await health.test("plain")).toMatchObject({
      ok: true,
      detail: null,
    });
    expect(await health.test("bad")).toMatchObject({
      ok: false,
      detail: "failed",
    });
    expect(await health.test("slow")).toMatchObject({
      ok: false,
      detail: "timeout",
    });
    expect(await health.test("off")).toEqual({
      ok: false,
      ms: 0,
      detail: "not_configured",
    });
    expect(await health.test("nope")).toBeUndefined();
  });
});

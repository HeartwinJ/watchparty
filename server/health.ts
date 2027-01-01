/**
 * The admin page's Server tab (GET /admin/health, POST /admin/health/test/:id): process, rooms, database and backup
 * numbers, and which optional integrations are set up. Never returns a secret or a URL: integrations are only
 * "configured or not" plus a fixed word, and live tests answer ok / a fixed error word.
 */
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export interface IntegrationDef {
  id: string;
  label: string;
  configured: boolean;
  /** A short fixed word, e.g. "public server" / "mirror"; never a URL or key */
  detail?: string | null;
  /** A live check: resolves (optionally with a short fixed detail) or throws */
  test?: () => Promise<string | void>;
}

export interface IntegrationInfo {
  id: string;
  label: string;
  configured: boolean;
  detail: string | null;
  testable: boolean;
}

export interface HealthInfo {
  version: string | null;
  node: string;
  startedAt: number;
  uptimeSec: number;
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    /** The container's memory limit (cgroup), null when there's none */
    limitBytes: number | null;
  };
  rooms: { loaded: number; stored: number; pinned: number };
  database: { sizeBytes: number; walBytes: number | null };
  backups: {
    /** Whether $DATA_DIR/backups exists (the compose stack's backup sidecar writes there) */
    present: boolean;
    count: number;
    newestAt: number | null;
    newestBytes: number | null;
  };
  integrations: IntegrationInfo[];
}

export interface IntegrationTestResult {
  ok: boolean;
  ms: number;
  /** ok: a short fixed detail; failed: "timeout" | "failed" | "not_configured" */
  detail: string | null;
}

/** A backup is any visible *.db file in the folder (the same rule as utils/backups.ts newestBackup) */
const isBackupName = (name: string) =>
  !name.startsWith(".") && name.endsWith(".db");
const TEST_TIMEOUT_MS = 10_000;

/** The cgroup memory limit in bytes (v2 memory.max, else v1), null for none or unreadable */
export function readMemoryLimit(
  read: (file: string) => string = (f) => fs.readFileSync(f, "utf8"),
): number | null {
  for (const file of [
    "/sys/fs/cgroup/memory.max",
    "/sys/fs/cgroup/memory/memory.limit_in_bytes",
  ]) {
    try {
      const raw = read(file).trim();
      const n = Number(raw);
      // v1 reports "no limit" as a huge number
      if (raw !== "max" && Number.isSafeInteger(n) && n > 0 && n < 2 ** 50) {
        return n;
      }
      return null;
    } catch {
      // try the next one
    }
  }
  return null;
}

/** Number of backups and the newest one in `dir` (watchparty-YYYYMMDD-HHMMSS.db, as backup/backup.sh writes) */
export function scanBackups(dir: string): HealthInfo["backups"] {
  let names: string[];
  try {
    names = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && isBackupName(e.name))
      .map((e) => e.name);
  } catch {
    return { present: false, count: 0, newestAt: null, newestBytes: null };
  }
  let newestAt: number | null = null;
  let newestBytes: number | null = null;
  for (const name of names) {
    try {
      const stat = fs.statSync(path.join(dir, name));
      if (newestAt === null || stat.mtimeMs > newestAt) {
        newestAt = Math.round(stat.mtimeMs);
        newestBytes = stat.size;
      }
    } catch {
      // removed meanwhile
    }
  }
  return { present: true, count: names.length, newestAt, newestBytes };
}

function readVersion(): string | null {
  try {
    // The repo/app root from both server/ and dist-server/
    const pkg = JSON.parse(
      fs.readFileSync(
        path.join(import.meta.dirname, "..", "package.json"),
        "utf8",
      ),
    ) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

export function createHealth(opts: {
  db: DatabaseSync;
  /** The database file, for the WAL size (null when unknown, e.g. in-memory tests) */
  dbFile: string | null;
  backupDir: string;
  loadedRooms: () => number;
  integrations: IntegrationDef[];
  now?: () => number;
  startedAt?: number;
  memoryLimit?: () => number | null;
}) {
  const now = opts.now ?? Date.now;
  const startedAt = opts.startedAt ?? now();
  const version = readVersion();
  const memoryLimit = opts.memoryLimit ?? (() => readMemoryLimit());

  const databaseSize = () => {
    const pages = opts.db.prepare("PRAGMA page_count").get() as {
      page_count: number;
    };
    const size = opts.db.prepare("PRAGMA page_size").get() as {
      page_size: number;
    };
    let walBytes: number | null = null;
    if (opts.dbFile) {
      try {
        walBytes = fs.statSync(opts.dbFile + "-wal").size;
      } catch {
        walBytes = 0;
      }
    }
    return {
      sizeBytes: Number(pages.page_count) * Number(size.page_size),
      walBytes,
    };
  };

  const info = (): HealthInfo => {
    const mem = process.memoryUsage();
    const rooms = opts.db
      .prepare(
        "SELECT COUNT(*) AS stored, COALESCE(SUM(pinned), 0) AS pinned FROM rooms",
      )
      .get() as { stored: number; pinned: number };
    return {
      version,
      node: process.version,
      startedAt,
      uptimeSec: Math.max(0, Math.round((now() - startedAt) / 1000)),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        limitBytes: memoryLimit(),
      },
      rooms: {
        loaded: opts.loadedRooms(),
        stored: Number(rooms.stored),
        pinned: Number(rooms.pinned),
      },
      database: databaseSize(),
      backups: scanBackups(opts.backupDir),
      integrations: opts.integrations.map((i) => ({
        id: i.id,
        label: i.label,
        configured: i.configured,
        detail: i.detail ?? null,
        testable: i.configured && Boolean(i.test),
      })),
    };
  };

  /** Runs one integration's live check. Undefined for an unknown id. Errors are reduced to a fixed word. */
  const test = async (
    id: string,
  ): Promise<IntegrationTestResult | undefined> => {
    const def = opts.integrations.find((i) => i.id === id);
    if (!def) {
      return undefined;
    }
    if (!def.configured || !def.test) {
      return { ok: false, ms: 0, detail: "not_configured" };
    }
    const start = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const detail = await Promise.race([
        def.test(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("timeout")),
            TEST_TIMEOUT_MS,
          );
        }),
      ]);
      return {
        ok: true,
        ms: Math.round(performance.now() - start),
        detail: typeof detail === "string" ? detail : null,
      };
    } catch (e) {
      const timeout =
        e instanceof Error &&
        (e.message === "timeout" ||
          e.name === "TimeoutError" ||
          e.name === "AbortError" ||
          (e as { code?: unknown }).code === "upstream_timeout" ||
          // The addon clients' errors (addons/http.ts)
          (e as { kind?: unknown }).kind === "timeout");
      return {
        ok: false,
        ms: Math.round(performance.now() - start),
        detail: timeout ? "timeout" : "failed",
      };
    } finally {
      clearTimeout(timer);
    }
  };

  return { info, test };
}

export type Health = ReturnType<typeof createHealth>;

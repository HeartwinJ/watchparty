import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrateRoomWatchlists } from "./watchlistStore.ts";

/**
 * SQLite persistence (built-in node:sqlite, no extra dependency).
 * Schema changes go in MIGRATIONS: each entry runs once, in order, and
 * PRAGMA user_version records how many have been applied. An entry is SQL, or a list of steps (SQL or a function
 * that moves data), all in the migration's transaction.
 */
type MigrationStep = string | ((db: DatabaseSync) => void);
const MIGRATIONS: (MigrationStep | MigrationStep[])[] = [
  // 1: rooms + uploaded subtitles (previously Postgres + Redis)
  `CREATE TABLE rooms (
    roomId TEXT PRIMARY KEY,
    data TEXT,
    lastUpdateTime INTEGER NOT NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE subtitles (
    hash TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    expiresAt INTEGER NOT NULL
  );
  CREATE INDEX subtitles_expiresAt ON subtitles (expiresAt);`,
  // 2: room-wide subtitle offset per video, keyed by subtitleOffsetKey()
  `CREATE TABLE subtitle_offsets (
    videoKey TEXT PRIMARY KEY,
    offset REAL NOT NULL,
    updatedAt INTEGER NOT NULL
  );`,
  // 3: watch history / continue watching, see utils/history.ts. One row per room + item
  // (itemKey = subtitleOffsetKey()); url is server-only (resume), never sent to clients.
  `CREATE TABLE history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    roomId TEXT NOT NULL,
    itemKey TEXT NOT NULL,
    groupKey TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    subtitle TEXT,
    poster TEXT,
    meta TEXT,
    url TEXT NOT NULL,
    position REAL NOT NULL,
    duration REAL,
    finished INTEGER NOT NULL DEFAULT 0,
    updatedAt INTEGER NOT NULL,
    UNIQUE (roomId, itemKey)
  );
  CREATE INDEX history_updatedAt ON history (updatedAt);`,
  // 4: subtitle time scale (frame-rate drift): shown time = original × scale + offset
  `ALTER TABLE subtitle_offsets ADD COLUMN scale REAL NOT NULL DEFAULT 1;`,
  // 5: accounts (utils/users.ts): users (the platform owner has the fixed id 'owner'), single-use invites (only
  // a hash of the token is stored) and each room's host. Rooms from before accounts belong to the platform owner.
  `CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    passwordHash TEXT NOT NULL,
    platformOwner INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    sessionEpoch INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tokenHash TEXT NOT NULL UNIQUE,
    createdBy TEXT,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    usedAt INTEGER,
    usedBy TEXT
  );
  ALTER TABLE rooms ADD COLUMN hostUserId TEXT NOT NULL DEFAULT 'owner';
  CREATE INDEX rooms_hostUserId ON rooms (hostUserId);`,
  // 6: usage for the admin page (server/usage.ts, usageReports.ts) and password-reset links (utils/passwordResets.ts).
  // Sessions = one socket in one room; plays = host changes (a readable title only, never the URL); daily peak
  // viewers per room. Usage rows keep their roomId/userId after the room or account is deleted.
  `CREATE TABLE usage_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    roomId TEXT NOT NULL,
    userId TEXT,
    guestId TEXT,
    displayName TEXT,
    joinedAt INTEGER NOT NULL,
    leftAt INTEGER,
    updatedAt INTEGER NOT NULL,
    watchedSeconds REAL NOT NULL DEFAULT 0
  );
  CREATE INDEX usage_sessions_joinedAt ON usage_sessions (joinedAt);
  CREATE INDEX usage_sessions_room ON usage_sessions (roomId, joinedAt);
  CREATE INDEX usage_sessions_user ON usage_sessions (userId, joinedAt);
  CREATE INDEX usage_sessions_open ON usage_sessions (leftAt) WHERE leftAt IS NULL;
  CREATE TABLE usage_plays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    roomId TEXT NOT NULL,
    userId TEXT,
    title TEXT NOT NULL,
    episode TEXT,
    startedAt INTEGER NOT NULL
  );
  CREATE INDEX usage_plays_startedAt ON usage_plays (startedAt);
  CREATE INDEX usage_plays_room ON usage_plays (roomId, startedAt);
  CREATE INDEX usage_plays_user ON usage_plays (userId, startedAt);
  CREATE TABLE usage_room_days (
    roomId TEXT NOT NULL,
    day TEXT NOT NULL,
    peakViewers INTEGER NOT NULL,
    PRIMARY KEY (roomId, day)
  );
  CREATE INDEX usage_room_days_day ON usage_room_days (day);
  CREATE TABLE password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tokenHash TEXT NOT NULL UNIQUE,
    userId TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    usedAt INTEGER
  );
  CREATE INDEX password_resets_userId ON password_resets (userId);`,
  // 7: rooms each account recently joined (Home's "Recently joined", utils/accountRooms.ts), at most 20 per account
  `CREATE TABLE account_rooms (
    userId TEXT NOT NULL,
    roomId TEXT NOT NULL,
    lastJoinedAt INTEGER NOT NULL,
    PRIMARY KEY (userId, roomId)
  );
  CREATE INDEX account_rooms_roomId ON account_rooms (roomId);`,
  // 8: Pick together swipes of signed-in accounts (server/taste.ts): one row per account + title (the latest vote),
  // at most 500 per account, deleted with the account. Anonymous guests' swipes are never stored.
  `CREATE TABLE taste_swipes (
    userId TEXT NOT NULL,
    itemId TEXT NOT NULL,
    type TEXT NOT NULL,
    vote TEXT NOT NULL,
    genres TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (userId, itemId)
  );`,
  // 9: the admin page: a per-account room limit (NULL = MAX_ROOMS_PER_USER), a note on invites, pinned rooms (never
  // swept for inactivity) and the audit log (server/audit.ts: who changed what; never passwords, tokens or URLs)
  `ALTER TABLE users ADD COLUMN maxRooms INTEGER;
  ALTER TABLE invites ADD COLUMN note TEXT;
  ALTER TABLE rooms ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    actorId TEXT,
    roomId TEXT,
    targetUserId TEXT,
    ip TEXT,
    detail TEXT
  );
  CREATE INDEX audit_events_at ON audit_events (at);
  CREATE INDEX audit_events_kind ON audit_events (kind, at);`,
  // 10: the room's History tab (history is now capped per room, so it needs a per-room index) and each account's
  // progress per series across every room it watched in (utils/seriesProgress.ts). One row per account + series
  // (seriesId = history's groupKey, "meta:tt0903747"); url is server-only (resuming), deleted with the account.
  `CREATE INDEX history_room ON history (roomId, updatedAt);
  CREATE TABLE series_progress (
    userId TEXT NOT NULL,
    seriesId TEXT NOT NULL,
    episodeId TEXT NOT NULL,
    title TEXT NOT NULL,
    poster TEXT,
    meta TEXT NOT NULL,
    url TEXT NOT NULL,
    season INTEGER,
    episode INTEGER NOT NULL,
    position REAL NOT NULL,
    duration REAL,
    finished INTEGER NOT NULL DEFAULT 0,
    updatedAt INTEGER NOT NULL,
    PRIMARY KEY (userId, seriesId)
  );`,
  // 11: Watch later per account (utils/watchlistStore.ts) instead of per room: one row per item, ordered by position,
  // at most 100 per account, deleted with the account; url is server-only. Every room's old list (`watchlist` in the
  // room JSON) moves to its host account's list and leaves the room JSON.
  [
    `CREATE TABLE watchlist (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      position INTEGER NOT NULL,
      kind TEXT NOT NULL,
      type TEXT,
      catalogId TEXT,
      title TEXT NOT NULL,
      year INTEGER,
      poster TEXT,
      url TEXT,
      addedAt INTEGER NOT NULL
    );
    CREATE INDEX watchlist_user ON watchlist (userId, position);`,
    migrateRoomWatchlists,
  ],
  // 12: sessions that logged out (utils/endedSessions.ts), kept until their token would have expired
  `CREATE TABLE ended_sessions (
    sid TEXT PRIMARY KEY,
    expiresAt INTEGER NOT NULL
  );`,
];

/** The schema version a fully migrated database has (its PRAGMA user_version) */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** The database's schema version. Throws when it's newer than this code: that could misread or damage it. */
function checkSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  const version = Number(row.user_version);
  if (version > MIGRATIONS.length) {
    throw new Error(
      `The database was made by a newer version of WatchParty (schema ${version}, this version knows ${MIGRATIONS.length}). Update WatchParty, or restore a backup from before the update (see DEPLOY.md).`,
    );
  }
  return version;
}

export function migrate(db: DatabaseSync) {
  let version = checkSchemaVersion(db);
  while (version < MIGRATIONS.length) {
    db.exec("BEGIN");
    try {
      for (const step of [MIGRATIONS[version]].flat()) {
        if (typeof step === "string") {
          db.exec(step);
        } else {
          step(db);
        }
      }
      version += 1;
      // PRAGMA can't take bound parameters, version is always an integer we computed
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return version;
}

/** Open (creating if needed) a database. Pass ":memory:" for tests. */
export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // It holds password hashes: only for the server's user. SQLite gives its -wal and -shm files the same mode.
    fs.closeSync(fs.openSync(file, "a", 0o600));
    try {
      fs.chmodSync(file, 0o600);
    } catch (e) {
      // A file system without permissions, or a file owned by someone else
      console.warn("[db] couldn't restrict the database file's mode:", e);
    }
  }
  const db = new DatabaseSync(file);
  try {
    // First, so nothing is changed in a database this version doesn't know
    checkSchemaVersion(db);
  } catch (e) {
    db.close();
    throw e;
  }
  if (file !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL");
  }
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);
  return db;
}

export interface RoomRow {
  roomId: string;
  data: string | null;
  lastUpdateTime: number;
  createdAt: number;
  hostUserId: string;
}

export function getRoom(db: DatabaseSync, roomId: string): RoomRow | undefined {
  return db.prepare("SELECT * FROM rooms WHERE roomId = ?").get(roomId) as
    RoomRow | undefined;
}

/** The platform owner's account id (fixed, so rooms made in open mode belong to the owner once accounts are on) */
export const PLATFORM_OWNER_ID = "owner";

/** Reserve a room ID for its host. Returns false if it already exists. */
export function insertRoom(
  db: DatabaseSync,
  roomId: string,
  now = Date.now(),
  hostUserId = PLATFORM_OWNER_ID,
): boolean {
  const result = db
    .prepare(
      "INSERT OR IGNORE INTO rooms (roomId, data, lastUpdateTime, createdAt, hostUserId) VALUES (?, NULL, ?, ?, ?)",
    )
    .run(roomId, now, now, hostUserId);
  return Number(result.changes) > 0;
}

/** Insert or update a room's serialized state (and its host, kept in a column so counting rooms is cheap). */
export function saveRoomData(
  db: DatabaseSync,
  roomId: string,
  data: string,
  lastUpdateTime: number,
  hostUserId = PLATFORM_OWNER_ID,
) {
  db.prepare(
    `INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt, hostUserId) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(roomId) DO UPDATE SET data = excluded.data, lastUpdateTime = excluded.lastUpdateTime,
       hostUserId = excluded.hostUserId`,
  ).run(roomId, data, lastUpdateTime, lastUpdateTime, hostUserId);
}

/** How many rooms an account hosts (the room limit) */
export function countHostedRooms(db: DatabaseSync, hostUserId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM rooms WHERE hostUserId = ?")
    .get(hostUserId) as { n: number };
  return Number(row.n);
}

/** A room's host account id, or undefined for an unknown room */
export function getRoomHost(
  db: DatabaseSync,
  roomId: string,
): string | undefined {
  const row = db
    .prepare("SELECT hostUserId FROM rooms WHERE roomId = ?")
    .get(roomId) as { hostUserId: string } | undefined;
  return row?.hostUserId;
}

/**
 * Deletes a room for good: its row, its watch history rows and who recently joined it (subtitle_offsets are per
 * video, shared by every room, so they stay). Returns whether the room existed.
 */
export function deleteRoomData(db: DatabaseSync, roomId: string): boolean {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM history WHERE roomId = ?").run(roomId);
    db.prepare("DELETE FROM account_rooms WHERE roomId = ?").run(roomId);
    const changes = Number(
      db.prepare("DELETE FROM rooms WHERE roomId = ?").run(roomId).changes,
    );
    db.exec("COMMIT");
    return changes > 0;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Ids of rooms whose lastUpdateTime is older than `cutoff` (ms since epoch), oldest first; pinned rooms never are */
export function listRoomsIdleSince(db: DatabaseSync, cutoff: number): string[] {
  return (
    db
      .prepare(
        "SELECT roomId FROM rooms WHERE lastUpdateTime < ? AND pinned = 0 ORDER BY lastUpdateTime",
      )
      .all(cutoff) as { roomId: string }[]
  ).map((r) => r.roomId);
}

export function saveSubtitle(
  db: DatabaseSync,
  hash: string,
  gzipped: Uint8Array,
  ttlMs: number,
  now = Date.now(),
) {
  db.prepare(
    `INSERT INTO subtitles (hash, data, expiresAt) VALUES (?, ?, ?)
     ON CONFLICT(hash) DO UPDATE SET expiresAt = excluded.expiresAt`,
  ).run(hash, gzipped, now + ttlMs);
}

/** Returns the gzipped subtitle and refreshes its expiry, or undefined if missing/expired. */
export function getSubtitle(
  db: DatabaseSync,
  hash: string,
  ttlMs: number,
  now = Date.now(),
): Uint8Array | undefined {
  const row = db
    .prepare("SELECT data FROM subtitles WHERE hash = ? AND expiresAt > ?")
    .get(hash, now) as { data: Uint8Array } | undefined;
  if (!row) {
    return undefined;
  }
  db.prepare("UPDATE subtitles SET expiresAt = ? WHERE hash = ?").run(
    now + ttlMs,
    hash,
  );
  return row.data;
}

export function pruneSubtitles(db: DatabaseSync, now = Date.now()) {
  return Number(
    db.prepare("DELETE FROM subtitles WHERE expiresAt <= ?").run(now).changes,
  );
}

/** The saved subtitle timing (offset in seconds, time scale) for a video key, or undefined if none was saved. */
export function getSubtitleTiming(
  db: DatabaseSync,
  videoKey: string,
): { offset: number; scale: number } | undefined {
  const row = db
    .prepare("SELECT offset, scale FROM subtitle_offsets WHERE videoKey = ?")
    .get(videoKey) as { offset: number; scale: number } | undefined;
  return row
    ? { offset: Number(row.offset), scale: Number(row.scale) }
    : undefined;
}

/** Saves a video's subtitle timing. Offset 0 with scale 1 deletes the row (it's the default). */
export function saveSubtitleTiming(
  db: DatabaseSync,
  videoKey: string,
  timing: { offset: number; scale: number },
  now = Date.now(),
) {
  if (timing.offset === 0 && timing.scale === 1) {
    db.prepare("DELETE FROM subtitle_offsets WHERE videoKey = ?").run(videoKey);
    return;
  }
  db.prepare(
    `INSERT INTO subtitle_offsets (videoKey, offset, scale, updatedAt) VALUES (?, ?, ?, ?)
     ON CONFLICT(videoKey) DO UPDATE SET offset = excluded.offset, scale = excluded.scale,
       updatedAt = excluded.updatedAt`,
  ).run(videoKey, timing.offset, timing.scale, now);
}

/** Pins a room (the inactivity sweep skips it) or unpins it. False for an unknown room. */
export function setRoomPinned(
  db: DatabaseSync,
  roomId: string,
  pinned: boolean,
): boolean {
  return (
    Number(
      db
        .prepare("UPDATE rooms SET pinned = ? WHERE roomId = ?")
        .run(pinned ? 1 : 0, roomId).changes,
    ) > 0
  );
}

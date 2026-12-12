/**
 * Read side of the usage tables (see usage.ts) for the admin API: per-room and per-user totals over a range, and a
 * daily series + top titles for one room or user. Days are UTC. Sessions count in the range they started in.
 * Callers flush the tracker first, so open sessions' watched time is current.
 */
import type { DatabaseSync } from "node:sqlite";
import { dayOf } from "./usage.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Longest daily series returned (range "all") */
const MAX_SERIES_DAYS = 366;
const TOP_TITLES = 10;

export type UsageRange = "7d" | "30d" | "all";

/** `?range=`: 7d (default) | 30d | all. `since` is the start of the first UTC day in the range, null for all. */
export function parseRange(
  raw: unknown,
  now = Date.now(),
): { range: UsageRange; since: number | null } | undefined {
  const range = raw === undefined ? "7d" : raw;
  if (range === "all") {
    return { range, since: null };
  }
  if (range !== "7d" && range !== "30d") {
    return undefined;
  }
  const days = range === "7d" ? 7 : 30;
  const today = Date.parse(dayOf(now));
  return { range, since: today - (days - 1) * DAY_MS };
}

const hours = (seconds: unknown) =>
  Math.round((Number(seconds) || 0) / 36) / 100;

export interface RoomUsageRow {
  roomId: string;
  /** The room's title setting ("" = generated name), null when the room was deleted */
  title: string | null;
  deleted: boolean;
  sessions: number;
  uniqueViewers: number;
  watchHours: number;
  videosPlayed: number;
  peakViewers: number;
  /** ms since epoch, now for rooms with people in them */
  lastActive: number | null;
}

export interface UserUsageRow {
  /** null = everyone without an account (room-password viewers) */
  userId: string | null;
  /** null for anonymous viewers and deleted accounts */
  username: string | null;
  deleted: boolean;
  sessions: number;
  rooms: number;
  watchHours: number;
  videosPlayed: number;
  lastActive: number | null;
}

/** Room ids → their title setting, for the rooms that still exist */
export function roomTitles(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT roomId, CASE WHEN json_valid(data) THEN json_extract(data, '$.roomSettings.title') END AS title
       FROM rooms`,
    )
    .all() as { roomId: string; title: unknown }[];
  return new Map(
    rows.map((r) => [r.roomId, typeof r.title === "string" ? r.title : ""]),
  );
}

const sinceOf = (since: number | null) => since ?? 0;

export function usageByRoom(
  db: DatabaseSync,
  since: number | null,
  now = Date.now(),
): RoomUsageRow[] {
  const from = sinceOf(since);
  const sessions = db
    .prepare(
      `SELECT roomId, COUNT(*) AS sessions,
         COUNT(DISTINCT COALESCE('u:' || userId, 'g:' || guestId, 's:' || id)) AS uniqueViewers,
         SUM(watchedSeconds) AS watched, MAX(COALESCE(leftAt, ?)) AS lastActive
       FROM usage_sessions WHERE joinedAt >= ? GROUP BY roomId`,
    )
    .all(now, from) as Record<string, unknown>[];
  const plays = db
    .prepare(
      "SELECT roomId, COUNT(*) AS n FROM usage_plays WHERE startedAt >= ? GROUP BY roomId",
    )
    .all(from) as { roomId: string; n: number }[];
  const peaks = db
    .prepare(
      "SELECT roomId, MAX(peakViewers) AS peak FROM usage_room_days WHERE day >= ? GROUP BY roomId",
    )
    .all(since === null ? "" : dayOf(since)) as {
    roomId: string;
    peak: number;
  }[];
  const titles = roomTitles(db);
  const rows = new Map<string, RoomUsageRow>();
  const row = (roomId: string) => {
    let r = rows.get(roomId);
    if (!r) {
      r = {
        roomId,
        title: titles.get(roomId) ?? null,
        deleted: !titles.has(roomId),
        sessions: 0,
        uniqueViewers: 0,
        watchHours: 0,
        videosPlayed: 0,
        peakViewers: 0,
        lastActive: null,
      };
      rows.set(roomId, r);
    }
    return r;
  };
  for (const s of sessions) {
    const r = row(String(s.roomId));
    r.sessions = Number(s.sessions);
    r.uniqueViewers = Number(s.uniqueViewers);
    r.watchHours = hours(s.watched);
    r.lastActive = s.lastActive == null ? null : Number(s.lastActive);
  }
  for (const p of plays) {
    row(p.roomId).videosPlayed = Number(p.n);
  }
  for (const p of peaks) {
    row(p.roomId).peakViewers = Number(p.peak);
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.watchHours - a.watchHours ||
      (b.lastActive ?? 0) - (a.lastActive ?? 0) ||
      a.roomId.localeCompare(b.roomId),
  );
}

export function usageByUser(
  db: DatabaseSync,
  since: number | null,
  now = Date.now(),
): UserUsageRow[] {
  const from = sinceOf(since);
  const sessions = db
    .prepare(
      `SELECT userId, COUNT(*) AS sessions, COUNT(DISTINCT roomId) AS rooms, SUM(watchedSeconds) AS watched,
         MAX(COALESCE(leftAt, ?)) AS lastActive
       FROM usage_sessions WHERE joinedAt >= ? GROUP BY userId`,
    )
    .all(now, from) as Record<string, unknown>[];
  const plays = db
    .prepare(
      "SELECT userId, COUNT(*) AS n FROM usage_plays WHERE startedAt >= ? AND userId IS NOT NULL GROUP BY userId",
    )
    .all(from) as { userId: string; n: number }[];
  const names = new Map(
    (
      db.prepare("SELECT id, username FROM users").all() as {
        id: string;
        username: string;
      }[]
    ).map((u) => [u.id, u.username]),
  );
  const rows = new Map<string | null, UserUsageRow>();
  const row = (userId: string | null) => {
    let r = rows.get(userId);
    if (!r) {
      r = {
        userId,
        username: userId === null ? null : (names.get(userId) ?? null),
        deleted: userId !== null && !names.has(userId),
        sessions: 0,
        rooms: 0,
        watchHours: 0,
        videosPlayed: 0,
        lastActive: null,
      };
      rows.set(userId, r);
    }
    return r;
  };
  for (const s of sessions) {
    const r = row(s.userId == null ? null : String(s.userId));
    r.sessions = Number(s.sessions);
    r.rooms = Number(s.rooms);
    r.watchHours = hours(s.watched);
    r.lastActive = s.lastActive == null ? null : Number(s.lastActive);
  }
  for (const p of plays) {
    row(p.userId).videosPlayed = Number(p.n);
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.watchHours - a.watchHours ||
      (b.lastActive ?? 0) - (a.lastActive ?? 0) ||
      String(a.username).localeCompare(String(b.username)),
  );
}

export interface UsageDay {
  /** "2026-12-02" (UTC) */
  day: string;
  sessions: number;
  watchHours: number;
  videosPlayed: number;
  /** Rooms only */
  peakViewers?: number;
}

export interface UsageDetail {
  days: UsageDay[];
  topTitles: { title: string; plays: number }[];
}

/** Whose usage: one room, one account (`userId: null` = anonymous viewers), or everything (null) */
export type UsageTarget = { roomId: string } | { userId: string | null } | null;

/** SQL filter for a target: a WHERE fragment with one parameter ("1 = ?" with 1 for everything) */
function targetFilter(target: UsageTarget): {
  where: string;
  key: string | number | null;
} {
  if (target === null) {
    return { where: "1 = ?", key: 1 };
  }
  // "userId IS ?" matches NULL too
  return "roomId" in target
    ? { where: "roomId = ?", key: target.roomId }
    : { where: "userId IS ?", key: target.userId };
}

/** One room's or one account's (`userId: null` = anonymous viewers) daily series and most played titles; null = everything */
export function usageDetail(
  db: DatabaseSync,
  target: UsageTarget,
  since: number | null,
  now = Date.now(),
): UsageDetail {
  const from = sinceOf(since);
  const isRoom = target !== null && "roomId" in target;
  const { where, key } = targetFilter(target);
  const sessionDays = db
    .prepare(
      `SELECT date(joinedAt / 1000, 'unixepoch') AS day, COUNT(*) AS sessions, SUM(watchedSeconds) AS watched
       FROM usage_sessions WHERE ${where} AND joinedAt >= ? GROUP BY day`,
    )
    .all(key, from) as { day: string; sessions: number; watched: number }[];
  // Plays without an account are automatic (queue, next episode) or by room-password viewers: they count for the
  // room, but not as anonymous viewers' picks
  const withPlays = target === null || isRoom || key !== null;
  const playDays = withPlays
    ? (db
        .prepare(
          `SELECT date(startedAt / 1000, 'unixepoch') AS day, COUNT(*) AS n
           FROM usage_plays WHERE ${where} AND startedAt >= ? GROUP BY day`,
        )
        .all(key, from) as { day: string; n: number }[])
    : [];
  const peakDays = isRoom
    ? (db
        .prepare(
          "SELECT day, peakViewers FROM usage_room_days WHERE roomId = ? AND day >= ?",
        )
        .all(key, since === null ? "" : dayOf(since)) as {
        day: string;
        peakViewers: number;
      }[])
    : [];
  const topTitles = (
    !withPlays
      ? []
      : (db
          .prepare(
            `SELECT title, COUNT(*) AS plays FROM usage_plays WHERE ${where} AND startedAt >= ?
         GROUP BY title ORDER BY plays DESC, MAX(startedAt) DESC LIMIT ?`,
          )
          .all(key, from, TOP_TITLES) as { title: string; plays: number }[])
  ).map((t) => ({ title: String(t.title), plays: Number(t.plays) }));

  // Every day from the start of the range (or the first activity for "all", at most a year back) to today
  const today = Date.parse(dayOf(now));
  let first = since ?? today;
  if (since === null) {
    const seen = [...sessionDays, ...playDays].map((d) => Date.parse(d.day));
    first = Math.min(today, ...seen.filter(Number.isFinite));
  }
  first = Math.max(first, today - (MAX_SERIES_DAYS - 1) * DAY_MS);
  const days = new Map<string, UsageDay>();
  for (let t = first; t <= today; t += DAY_MS) {
    const day = dayOf(t);
    days.set(day, {
      day,
      sessions: 0,
      watchHours: 0,
      videosPlayed: 0,
      ...(isRoom ? { peakViewers: 0 } : {}),
    });
  }
  for (const d of sessionDays) {
    const entry = days.get(d.day);
    if (entry) {
      entry.sessions = Number(d.sessions);
      entry.watchHours = hours(d.watched);
    }
  }
  for (const d of playDays) {
    const entry = days.get(d.day);
    if (entry) {
      entry.videosPlayed = Number(d.n);
    }
  }
  for (const d of peakDays) {
    const entry = days.get(d.day);
    if (entry) {
      entry.peakViewers = Number(d.peakViewers);
    }
  }
  return { days: [...days.values()], topTitles };
}

/** Per account: last time it was in a room (open sessions count as now) */
export function lastSeenByUser(
  db: DatabaseSync,
  now = Date.now(),
): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT userId, MAX(COALESCE(leftAt, ?)) AS lastSeen FROM usage_sessions
       WHERE userId IS NOT NULL GROUP BY userId`,
    )
    .all(now) as { userId: string; lastSeen: number }[];
  return new Map(rows.map((r) => [r.userId, Number(r.lastSeen)]));
}

/** Videos played per room, all time */
export function playsByRoom(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare("SELECT roomId, COUNT(*) AS n FROM usage_plays GROUP BY roomId")
    .all() as { roomId: string; n: number }[];
  return new Map(rows.map((r) => [r.roomId, Number(r.n)]));
}

/** Monday-first weekdays × 24 hours */
export type Heatmap = number[][];

/**
 * When people are in rooms: person-hours present per weekday (Monday first) and hour, in the viewer's local time
 * (`tzOffsetMin` = JavaScript's getTimezoneOffset(), e.g. -330 for UTC+5:30). Sessions that started in the range
 * count; open sessions run until now.
 */
export function presenceHeatmap(
  db: DatabaseSync,
  target: UsageTarget,
  since: number | null,
  now = Date.now(),
  tzOffsetMin = 0,
): Heatmap {
  const { where, key } = targetFilter(target);
  const rows = db
    .prepare(
      `SELECT joinedAt, COALESCE(leftAt, ?) AS endAt FROM usage_sessions WHERE ${where} AND joinedAt >= ?`,
    )
    .all(now, key, sinceOf(since)) as { joinedAt: number; endAt: number }[];
  const grid: Heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  const shift = -tzOffsetMin * 60_000;
  const HOUR = 3_600_000;
  for (const r of rows) {
    let t = Number(r.joinedAt) + shift;
    const end = Math.min(Number(r.endAt), now) + shift;
    while (t < end) {
      const next = Math.min(end, (Math.floor(t / HOUR) + 1) * HOUR);
      const d = new Date(t);
      // getUTCDay: Sunday = 0 → Monday-first
      grid[(d.getUTCDay() + 6) % 7][d.getUTCHours()] += (next - t) / HOUR;
      t = next;
    }
  }
  return grid.map((row) => row.map((v) => Math.round(v * 100) / 100));
}

export interface UsageTotals {
  watchHours: number;
  sessions: number;
  /** Distinct accounts and guests (visits without either count once each) */
  viewers: number;
  videosPlayed: number;
}

/** Totals for sessions that started (and plays) in [from, to) */
export function usageTotals(
  db: DatabaseSync,
  from: number,
  to: number,
): UsageTotals {
  const s = db
    .prepare(
      `SELECT COUNT(*) AS sessions, SUM(watchedSeconds) AS watched,
         COUNT(DISTINCT COALESCE('u:' || userId, 'g:' || guestId, 's:' || id)) AS viewers
       FROM usage_sessions WHERE joinedAt >= ? AND joinedAt < ?`,
    )
    .get(from, to) as Record<string, unknown>;
  const p = db
    .prepare(
      "SELECT COUNT(*) AS n FROM usage_plays WHERE startedAt >= ? AND startedAt < ?",
    )
    .get(from, to) as { n: number };
  return {
    watchHours: hours(s.watched),
    sessions: Number(s.sessions) || 0,
    viewers: Number(s.viewers) || 0,
    videosPlayed: Number(p.n) || 0,
  };
}

export interface UsageSummary extends UsageDetail {
  totals: UsageTotals;
  /** The same length of time just before the range; null for "all" */
  previous: UsageTotals | null;
  heatmap: Heatmap;
}

/** Everything over a range: totals vs the previous period, the daily series, top titles and the heatmap */
export function usageSummary(
  db: DatabaseSync,
  since: number | null,
  now = Date.now(),
  tzOffsetMin = 0,
): UsageSummary {
  const from = sinceOf(since);
  const end = now + 1;
  const previous =
    since === null ? null : usageTotals(db, from - (end - from), from);
  return {
    ...usageDetail(db, null, since, now),
    totals: usageTotals(db, from, end),
    previous,
    heatmap: presenceHeatmap(db, null, since, now, tzOffsetMin),
  };
}

/** `?tz=` (minutes, JavaScript's getTimezoneOffset()), clamped to real offsets; 0 when missing or invalid */
export function parseTzOffset(raw: unknown): number {
  const n = Number(raw);
  return typeof raw === "string" &&
    raw !== "" &&
    Number.isInteger(n) &&
    Math.abs(n) <= 14 * 60
    ? n
    : 0;
}

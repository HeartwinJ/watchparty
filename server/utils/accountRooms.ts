/**
 * Home's room lists for signed-in accounts, so they follow the account to every device:
 * - the rooms it hosts (rooms.hostUserId)
 * - the rooms it recently joined without hosting them (account_rooms, written when one of its visible sockets joins)
 *
 * GET /rooms/mine (requireAccount) → MyRooms: {hosted, hostedTotal, joined, limit}. Each entry is an AccountRoom
 * {roomId (no slash), title, lastUpdateTime, createdAt, peopleNow, nowPlaying, passwordEnabled, notifications (the
 * room setting), schedule, lastPlayed, poster, art, people, hostName}; loaded rooms answer from memory (people right
 * now, newer settings), the rest from their saved JSON. nowPlaying and lastPlayed are readable titles (describePlay,
 * the history's title), never a URL; poster/art come from the video's catalog metadata or the room's newest history
 * entry. The platform owner gets their own lists too (the admin page has every room).
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { effectiveRoomLimit, getUserById, type Account } from "./users.ts";
import { describePlay } from "../usage.ts";
import { normalizeStoredSchedule } from "../schedule.ts";

/** Joined rooms kept per account (the oldest are dropped) */
export const ACCOUNT_ROOMS_MAX = 20;
/** Hosted rooms returned at most (members host a few; the platform owner may own every legacy room) */
export const HOSTED_LIST_MAX = 100;

/** The parts of a loaded Room this needs (server/room.ts) */
export type LoadedRoomView = {
  roster: { id: string }[];
  nameMap: Record<string, string>;
  video: string | null;
  videoMeta: VideoMeta | null;
  roomSettings: { title: string; notifications?: boolean };
  access: { enabled: boolean };
  schedule: RoomSchedule | null;
  lastUpdateTime: Date | number | null | undefined;
};

/** Remembers that an account joined a room (newest first, at most ACCOUNT_ROOMS_MAX per account) */
export function recordAccountRoom(
  db: DatabaseSync,
  userId: string,
  roomId: string,
  now = Date.now(),
  max = ACCOUNT_ROOMS_MAX,
) {
  db.prepare(
    `INSERT INTO account_rooms (userId, roomId, lastJoinedAt) VALUES (?, ?, ?)
     ON CONFLICT(userId, roomId) DO UPDATE SET lastJoinedAt = excluded.lastJoinedAt`,
  ).run(userId, roomId, now);
  db.prepare(
    `DELETE FROM account_rooms WHERE userId = ? AND roomId NOT IN (
       SELECT roomId FROM account_rooms WHERE userId = ? ORDER BY lastJoinedAt DESC, roomId LIMIT ?)`,
  ).run(userId, userId, max);
}

type RoomRowLite = {
  roomId: string;
  data: string | null;
  lastUpdateTime: number;
  createdAt: number;
};

/** A readable "now playing" for a room's video, or null when nothing is playing */
export function nowPlayingOf(video: unknown, meta: unknown): string | null {
  if (typeof video !== "string" || !video) {
    return null;
  }
  const play = describePlay(video, isVideoMeta(meta) ? meta : null);
  if (!play) {
    return null;
  }
  return play.episode ? `${play.title} · ${play.episode}` : play.title;
}

function isVideoMeta(v: unknown): v is VideoMeta {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as VideoMeta).id === "string" &&
    typeof (v as VideoMeta).title === "string"
  );
}

/** People's names shown on a room card at most */
export const PEOPLE_MAX = 5;

/** The room's newest history entry (what played last) */
export type LastPlayed = {
  title: string;
  poster: string | null;
  meta: string | null;
};

/** The base catalog id of a video's metadata ("tt123:1:2" → tt123), for its art */
export function artOf(meta: unknown): AccountRoom["art"] {
  if (!isVideoMeta(meta)) {
    return null;
  }
  const parts = meta.id.split(":");
  const id = parts[0] === "kitsu" ? parts.slice(0, 2).join(":") : parts[0];
  const type = meta.type;
  return /^(tt\d{1,10}|kitsu:\d{1,10})$/.test(id) &&
    (type === "movie" || type === "series" || type === "anime")
    ? { type, id }
    : null;
}

function parseMeta(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const posterOf = (meta: unknown): string | null =>
  isVideoMeta(meta) &&
  typeof meta.poster === "string" &&
  /^https?:\/\//i.test(meta.poster)
    ? meta.poster
    : null;

/** Art and "last played" for a room: what's playing, else its newest history entry */
function artFields(
  video: unknown,
  meta: unknown,
  last: LastPlayed | undefined,
): Pick<AccountRoom, "lastPlayed" | "poster" | "art"> {
  if (typeof video === "string" && video) {
    return { lastPlayed: null, poster: posterOf(meta), art: artOf(meta) };
  }
  if (!last) {
    return { lastPlayed: null, poster: null, art: null };
  }
  const lastMeta = parseMeta(last.meta);
  return {
    lastPlayed: last.title,
    poster:
      last.poster && /^https?:\/\//i.test(last.poster)
        ? last.poster
        : posterOf(lastMeta),
    art: artOf(lastMeta),
  };
}

/** One list entry, from the loaded Room when there is one, else from the saved row */
export function describeAccountRoom(
  row: RoomRowLite,
  loaded: LoadedRoomView | undefined,
  extra: { last?: LastPlayed; hostName?: string | null } = {},
): AccountRoom {
  const base = {
    roomId: row.roomId.replace(/^\//, ""),
    createdAt: Number(row.createdAt),
    hostName: extra.hostName ?? null,
  };
  if (loaded) {
    return {
      ...base,
      ...artFields(loaded.video, loaded.videoMeta, extra.last),
      people: loaded.roster
        .slice(0, PEOPLE_MAX)
        .map((p) => loaded.nameMap[p.id] || "Someone"),
      title: loaded.roomSettings.title,
      lastUpdateTime: Number(loaded.lastUpdateTime ?? row.lastUpdateTime),
      // Ghosts are never in the roster
      peopleNow: loaded.roster.length,
      nowPlaying: nowPlayingOf(loaded.video, loaded.videoMeta),
      passwordEnabled: loaded.access.enabled,
      notifications: loaded.roomSettings.notifications === true,
      schedule: loaded.schedule,
    };
  }
  let data: Record<string, any> = {};
  try {
    const parsed: unknown = row.data ? JSON.parse(row.data) : {};
    if (parsed && typeof parsed === "object") {
      data = parsed as Record<string, any>;
    }
  } catch {
    // Unreadable data: list the room without details
  }
  const title = data.roomSettings?.title;
  const access = data.access;
  return {
    ...base,
    ...artFields(data.video, data.videoMeta, extra.last),
    people: [],
    title: typeof title === "string" ? title : "",
    lastUpdateTime: Number(row.lastUpdateTime),
    peopleNow: 0,
    nowPlaying: nowPlayingOf(data.video, data.videoMeta),
    // Rooms saved before room passwords get a required one when they load (roomAccess.ts)
    passwordEnabled:
      access && typeof access === "object" ? access.enabled !== false : true,
    notifications: data.roomSettings?.notifications === true,
    // Expired ones read as none (the room clears it once it's loaded again)
    schedule: normalizeStoredSchedule(data.schedule),
  };
}

export function listMyRooms(
  db: DatabaseSync,
  userId: string,
  loaded: (roomId: string) => LoadedRoomView | undefined,
): Omit<MyRooms, "limit"> {
  const hostedRows = db
    .prepare(
      "SELECT roomId, data, lastUpdateTime, createdAt FROM rooms WHERE hostUserId = ?",
    )
    .all(userId) as RoomRowLite[];
  const byActivity = (a: AccountRoom, b: AccountRoom) =>
    b.peopleNow - a.peopleNow ||
    b.lastUpdateTime - a.lastUpdateTime ||
    a.roomId.localeCompare(b.roomId);
  const lastStmt = db.prepare(
    "SELECT title, poster, meta FROM history WHERE roomId = ? ORDER BY updatedAt DESC, id DESC LIMIT 1",
  );
  const lastOf = (roomId: string) =>
    lastStmt.get(roomId) as LastPlayed | undefined;
  const hosted = hostedRows
    .map((r) => ({ r, room: describeAccountRoom(r, loaded(r.roomId)) }))
    .sort((a, b) => byActivity(a.room, b.room));
  // Rooms that no longer exist drop out with the join; hosted ones are listed above
  const joinedRows = db
    .prepare(
      `SELECT r.roomId, r.data, r.lastUpdateTime, r.createdAt, u.username AS hostName
       FROM account_rooms a JOIN rooms r ON r.roomId = a.roomId
       LEFT JOIN users u ON u.id = r.hostUserId
       WHERE a.userId = ? AND r.hostUserId != ?
       ORDER BY a.lastJoinedAt DESC, r.roomId
       LIMIT ?`,
    )
    .all(userId, userId, ACCOUNT_ROOMS_MAX) as (RoomRowLite & {
    hostName: string | null;
  })[];
  return {
    // Only the listed rooms look up what played last
    hosted: hosted
      .slice(0, HOSTED_LIST_MAX)
      .map(({ r }) =>
        describeAccountRoom(r, loaded(r.roomId), { last: lastOf(r.roomId) }),
      ),
    hostedTotal: hosted.length,
    joined: joinedRows.map((r) =>
      describeAccountRoom(r, loaded(r.roomId), {
        last: lastOf(r.roomId),
        hostName: r.hostName,
      }),
    ),
  };
}

export type MyRoomsRouterOptions = {
  db: DatabaseSync;
  requireAccount: RequestHandler;
  /** A loaded room by namespace id ("/name"); never loads one from the database */
  loadedRoom: (roomId: string) => LoadedRoomView | undefined;
  /** MAX_ROOMS_PER_USER (0 = no limit) */
  maxRoomsPerUser: number;
};

export function createMyRoomsRouter(opts: MyRoomsRouterOptions) {
  const { db, requireAccount, loadedRoom, maxRoomsPerUser } = opts;
  const router = express.Router();
  router.get("/rooms/mine", requireAccount, (_req, res) => {
    const user: Account = res.locals.user;
    try {
      const lists = listMyRooms(db, user.id, loadedRoom);
      const limit = effectiveRoomLimit(
        getUserById(db, user.id),
        maxRoomsPerUser,
      );
      const body: MyRooms = {
        ...lists,
        limit: user.platformOwner || limit <= 0 ? null : limit,
      };
      res.json(body);
    } catch (e) {
      console.warn("[rooms/mine] failed:", e);
      res.status(500).json({ error: "internal_error" });
    }
  });
  return router;
}

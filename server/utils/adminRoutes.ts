/**
 * /admin/* routes, all for the platform owner only (requirePlatformOwner):
 * - POST /admin/invites → {id, token, url, expiresAt}: a single-use invite link, valid 7 days. The token is only
 *   returned here (the database keeps a hash).
 * - GET /admin/invites → [{id, createdAt, expiresAt, usedAt, usedBy}] (newest first, no tokens)
 * - DELETE /admin/invites/:id → 204 (404 when unknown): revokes the invite
 * Each route has its own guard (no router.use("/admin")), so the client's /admin page still gets the SPA fallback.
 * With `manage`, also the admin page's users, rooms and usage routes (registerAdminManagement below).
 */
import express, { type RequestHandler, type Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Room } from "../room.ts";
import { describePlay, usageFor } from "../usage.ts";
import {
  lastSeenByUser,
  parseRange,
  playsByRoom,
  roomTitles,
  usageByRoom,
  usageByUser,
  usageDetail,
} from "../usageReports.ts";
import {
  createInvite,
  deleteInvite,
  getUserById,
  listInvites,
  listUsers,
  PLATFORM_OWNER_ID,
  setUserDisabled,
} from "./users.ts";
import { createPasswordReset, deletePasswordResets } from "./passwordResets.ts";
import { deleteTasteSwipes } from "../taste.ts";

export type AdminRouterOptions = {
  db: DatabaseSync;
  requirePlatformOwner: RequestHandler;
  /** False in open mode: invites make no sense when everyone is the platform owner */
  authRequired: boolean;
  now?: () => number;
  /** The users / rooms / usage routes (registerAdminManagement); left out, only the invite routes exist */
  manage?: AdminManageOptions;
};

export type AdminManageOptions = {
  /** The room with namespace id "/name", loaded from the database if needed */
  loadRoom: (roomId: string) => Room | undefined;
  /** Loaded rooms (namespace id → Room) */
  rooms: Map<string, Room>;
  /** Disconnects every socket of an account; returns how many */
  disconnectUser: (userId: string) => number;
  /** The room limit an account has reached (MAX_ROOMS_PER_USER), or null while it may host another room */
  roomLimitReached: (user: {
    id: string;
    platformOwner: boolean;
  }) => number | null;
  /** MAX_ROOMS_PER_USER (0 = no limit), shown as "2 of 3 rooms" */
  roomLimit?: number;
  /** Whether ghost spectate is on (GHOST_SPECTATE, never in open mode) */
  ghostSpectate?: () => boolean;
  /** The database's size on disk and when the newest backup was written (utils/backups.ts storageInfo) */
  storage?: () => { dbBytes: number; lastBackupAt: number | null };
};

const ROOM_ID_RE = /^[\w.~-]{1,200}$/;
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function parseId(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !/^[1-9]\d{0,15}$/.test(raw)) {
    return undefined;
  }
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function createAdminRouter(opts: AdminRouterOptions) {
  const { db, requirePlatformOwner } = opts;
  const now = opts.now ?? Date.now;
  const router = express.Router();
  // Guarded per route (not router.use("/admin")), so the client's own /admin page still gets the SPA fallback
  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  };
  const guard = [requirePlatformOwner, noStore];

  router.post("/admin/invites", ...guard, (req, res) => {
    if (!opts.authRequired) {
      res.status(409).json({ error: "open_mode" });
      return;
    }
    const invite = createInvite(db, res.locals.user.id, now());
    // req.protocol/host honor X-Forwarded-* from a trusted proxy (cloudflared)
    const url = `${req.protocol}://${req.get("host")}/invite/${invite.token}`;
    res.json({ ...invite, url });
  });

  router.get("/admin/invites", ...guard, (_req, res) => {
    res.json(listInvites(db));
  });

  router.delete("/admin/invites/:id", ...guard, (req, res) => {
    const id = parseId(req.params.id);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    if (!deleteInvite(db, id)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.status(204).end();
  });

  if (opts.manage) {
    registerAdminManagement(router, guard, db, opts.manage, now);
  }

  return router;
}

/**
 * The admin page's API, for the platform owner only (same guard as the invites). Room ids are sent without the
 * leading slash, like room URLs.
 *
 * Users
 * - GET /admin/users → [{id, username, platformOwner, disabled, createdAt, roomsHosted, lastSeen, online}]
 * - PATCH /admin/users/:id {disabled} → the user: disabling logs them out everywhere (session epoch) and disconnects
 *   their sockets. 409 {error: "platform_owner"} for the platform owner.
 * - DELETE /admin/users/:id → {roomsMoved}: their rooms move to the platform owner (rooms are kept, not deleted),
 *   their sockets are disconnected and their reset links deleted. Their usage stays (shown as a deleted account).
 * - POST /admin/users/:id/reset → {token, url, expiresAt}: a single-use password-reset link (24 h,
 *   utils/passwordResets.ts).
 * Overview
 * - GET /admin/overview → {accounts, accountsOnline, peopleNow, rooms, liveRooms, watchHours7d, pendingInvites,
 *   roomLimit (null = no limit), ghostSpectate, dbBytes, lastBackupAt}: the admin page's headline numbers (people
 *   exclude ghosts; dbBytes = watchparty.db + its WAL, lastBackupAt = ms of the newest $DATA_DIR/backups/*.db or null)
 * Rooms
 * - GET /admin/rooms → [{roomId, title, hostUserId, hostUsername, peopleNow, people: [name|null], lastUpdateTime,
 *   createdAt, videosPlayed, nowPlaying: {title, episode}|null, playing}] (people exclude ghosts; nowPlaying is a
 *   loaded room's current video as a readable title (describePlay), never its URL)
 * - DELETE /admin/rooms/:roomId → 204 (Room.deleteRoom: everyone is sent out, the link 404s; its usage stays)
 * - POST /admin/rooms/:roomId/host {userId, force?} → {hostUserId}. A member already hosting the room limit gets
 *   409 {error: "room_limit", limit} unless `force` (the platform owner may go over it). Disabled accounts can't
 *   host. Uses Room.setHost, so everyone in the room gets the new roster, REC:roomHost and REC:roomAccess.
 * Usage (usageReports.ts; UTC days; ranges 7d | 30d | all)
 * - GET /admin/usage?range=&by=room|user → {range, by, rows}
 * - GET /admin/usage/room/:roomId?range= → {range, roomId, title, deleted, days, topTitles}
 * - GET /admin/usage/user/:id?range= → {range, userId, username, deleted, days, topTitles} (id "anonymous" =
 *   everyone without an account)
 */
function registerAdminManagement(
  router: Router,
  guard: RequestHandler[],
  db: DatabaseSync,
  opts: AdminManageOptions,
  now: () => number,
) {
  const { loadRoom, rooms, disconnectUser, roomLimitReached } = opts;
  const roomLimit =
    opts.roomLimit && opts.roomLimit > 0 ? opts.roomLimit : null;
  const usage = usageFor(db);

  const userParam = (raw: unknown) =>
    typeof raw === "string" && USER_ID_RE.test(raw) ? raw : undefined;
  const roomParam = (raw: unknown) =>
    typeof raw === "string" && ROOM_ID_RE.test(raw) ? "/" + raw : undefined;

  // --- Users ---

  const hostedCounts = () =>
    new Map(
      (
        db
          .prepare(
            "SELECT hostUserId, COUNT(*) AS n FROM rooms GROUP BY hostUserId",
          )
          .all() as { hostUserId: string; n: number }[]
      ).map((r) => [r.hostUserId, Number(r.n)]),
    );

  const describeUsers = () => {
    usage.flush();
    const t = now();
    const hosted = hostedCounts();
    const lastSeen = lastSeenByUser(db, t);
    const online = usage.onlineUserIds();
    return listUsers(db).map((u) => ({
      id: u.id,
      username: u.username,
      platformOwner: u.platformOwner,
      disabled: u.disabled,
      createdAt: u.createdAt,
      roomsHosted: hosted.get(u.id) ?? 0,
      lastSeen: online.has(u.id) ? t : (lastSeen.get(u.id) ?? null),
      online: online.has(u.id),
    }));
  };

  router.get("/admin/users", ...guard, (_req, res) => {
    res.json(describeUsers());
  });

  router.patch("/admin/users/:id", ...guard, (req, res) => {
    const id = userParam(req.params.id);
    const disabled: unknown = req.body?.disabled;
    if (!id || typeof disabled !== "boolean") {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user = getUserById(db, id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (user.platformOwner) {
      res.status(409).json({ error: "platform_owner" });
      return;
    }
    setUserDisabled(db, id, disabled);
    if (disabled) {
      disconnectUser(id);
    }
    res.json(describeUsers().find((u) => u.id === id));
  });

  router.delete("/admin/users/:id", ...guard, (req, res) => {
    const id = userParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user = getUserById(db, id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (user.platformOwner) {
      res.status(409).json({ error: "platform_owner" });
      return;
    }
    let roomsMoved = 0;
    db.exec("BEGIN");
    try {
      roomsMoved = Number(
        db
          .prepare("UPDATE rooms SET hostUserId = ? WHERE hostUserId = ?")
          .run(PLATFORM_OWNER_ID, id).changes,
      );
      deletePasswordResets(db, id);
      db.prepare("DELETE FROM account_rooms WHERE userId = ?").run(id);
      deleteTasteSwipes(db, id);
      db.prepare("DELETE FROM users WHERE id = ?").run(id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      console.warn("[admin] deleting a user failed:", e);
      res.status(500).json({ error: "internal_error" });
      return;
    }
    // Loaded rooms write their host on every save, so move those too
    for (const room of rooms.values()) {
      if (room.hostUserId === id) {
        room.setHost(PLATFORM_OWNER_ID);
      }
    }
    disconnectUser(id);
    res.json({ roomsMoved });
  });

  router.post("/admin/users/:id/reset", ...guard, (req, res) => {
    const id = userParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user = getUserById(db, id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (user.platformOwner) {
      // Its password is ADMIN_PASSWORD
      res.status(409).json({ error: "platform_owner" });
      return;
    }
    const reset = createPasswordReset(db, id, now());
    // req.protocol/host honor X-Forwarded-* from a trusted proxy (cloudflared)
    const url = `${req.protocol}://${req.get("host")}/reset/${reset.token}`;
    res.json({ token: reset.token, url, expiresAt: reset.expiresAt });
  });

  // --- Overview ---

  router.get("/admin/overview", ...guard, (_req, res) => {
    usage.flush();
    const t = now();
    const roomIds = (
      db.prepare("SELECT roomId FROM rooms").all() as { roomId: string }[]
    ).map((r) => r.roomId);
    let peopleNow = 0;
    let liveRooms = 0;
    for (const roomId of roomIds) {
      const n = usage.present(roomId).length;
      peopleNow += n;
      liveRooms += n > 0 ? 1 : 0;
    }
    const watchHours7d = usageByRoom(db, parseRange("7d", t)!.since, t).reduce(
      (sum, r) => sum + r.watchHours,
      0,
    );
    res.json({
      accounts: listUsers(db).length,
      accountsOnline: usage.onlineUserIds().size,
      peopleNow,
      rooms: roomIds.length,
      liveRooms,
      watchHours7d: Math.round(watchHours7d * 100) / 100,
      pendingInvites: listInvites(db).filter(
        (i) => i.usedAt === null && i.expiresAt > t,
      ).length,
      roomLimit,
      ghostSpectate: opts.ghostSpectate?.() ?? false,
      ...(opts.storage?.() ?? { dbBytes: 0, lastBackupAt: null }),
    });
  });

  // --- Rooms ---

  router.get("/admin/rooms", ...guard, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT r.roomId, r.hostUserId, r.lastUpdateTime, r.createdAt, u.username AS hostUsername
         FROM rooms r LEFT JOIN users u ON u.id = r.hostUserId`,
      )
      .all() as {
      roomId: string;
      hostUserId: string | null;
      lastUpdateTime: number;
      createdAt: number;
      hostUsername: string | null;
    }[];
    const titles = roomTitles(db);
    const plays = playsByRoom(db);
    const list = rows.map((r) => {
      const loaded = rooms.get(r.roomId);
      const people = usage.present(r.roomId).map((p) => p.name);
      return {
        roomId: r.roomId.replace(/^\//, ""),
        // A loaded room's settings may be newer than its last save
        title: loaded?.roomSettings.title ?? titles.get(r.roomId) ?? "",
        hostUserId: r.hostUserId,
        hostUsername: r.hostUsername,
        peopleNow: people.length,
        people,
        lastUpdateTime: Number(loaded?.lastUpdateTime ?? r.lastUpdateTime),
        createdAt: Number(r.createdAt),
        videosPlayed: plays.get(r.roomId) ?? 0,
        // A readable title only (describePlay), never the video's URL
        nowPlaying: loaded?.video
          ? (describePlay(loaded.video, loaded.videoMeta) ?? null)
          : null,
        playing: Boolean(loaded?.video) && !loaded?.paused,
      };
    });
    list.sort(
      (a, b) =>
        b.peopleNow - a.peopleNow ||
        b.lastUpdateTime - a.lastUpdateTime ||
        a.roomId.localeCompare(b.roomId),
    );
    res.json(list);
  });

  router.delete("/admin/rooms/:roomId", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    if (!roomId) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const room = loadRoom(roomId);
    if (!room) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (!room.deleteRoom(null)) {
      res.status(500).json({ error: "delete_failed" });
      return;
    }
    res.status(204).end();
  });

  router.post("/admin/rooms/:roomId/host", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    const userId = userParam(req.body?.userId);
    const force: unknown = req.body?.force ?? false;
    if (!roomId || !userId || typeof force !== "boolean") {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const room = loadRoom(roomId);
    if (!room) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const user = getUserById(db, userId);
    if (!user) {
      res.status(404).json({ error: "user_not_found" });
      return;
    }
    if (user.disabled) {
      res.status(409).json({ error: "user_disabled" });
      return;
    }
    if (room.hostUserId === userId) {
      res.json({ hostUserId: userId });
      return;
    }
    const limit = force ? null : roomLimitReached(user);
    if (limit !== null) {
      res.status(409).json({ error: "room_limit", limit });
      return;
    }
    // Everyone in the room sees the new host right away
    room.setHost(userId);
    res.json({ hostUserId: userId });
  });

  // --- Usage ---

  router.get("/admin/usage", ...guard, (req, res) => {
    const range = parseRange(req.query.range, now());
    const by = req.query.by ?? "room";
    if (!range || (by !== "room" && by !== "user")) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    usage.flush();
    const rows =
      by === "room"
        ? usageByRoom(db, range.since, now()).map((r) => ({
            ...r,
            roomId: r.roomId.replace(/^\//, ""),
          }))
        : usageByUser(db, range.since, now());
    res.json({ range: range.range, by, rows });
  });

  router.get("/admin/usage/room/:roomId", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    const range = parseRange(req.query.range, now());
    if (!roomId || !range) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    usage.flush();
    const titles = roomTitles(db);
    res.json({
      range: range.range,
      roomId: roomId.slice(1),
      title: titles.get(roomId) ?? null,
      deleted: !titles.has(roomId),
      ...usageDetail(db, { roomId }, range.since, now()),
    });
  });

  router.get("/admin/usage/user/:id", ...guard, (req, res) => {
    const raw = userParam(req.params.id);
    const range = parseRange(req.query.range, now());
    if (!raw || !range) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    usage.flush();
    const userId = raw === "anonymous" ? null : raw;
    const user = userId ? getUserById(db, userId) : undefined;
    res.json({
      range: range.range,
      userId,
      username: user?.username ?? null,
      deleted: userId !== null && !user,
      ...usageDetail(db, { userId }, range.since, now()),
    });
  });
}

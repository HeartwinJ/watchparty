/**
 * /admin/* routes, all for the platform owner only (requirePlatformOwner):
 * - POST /admin/invites {note?, expiresInDays?} → {id, token, url, expiresAt}: a single-use invite link, valid
 *   `expiresInDays` (1–30, default 7). `note` (≤ 60 chars) says who it's for. The token is only returned here (the
 *   database keeps a hash).
 * - GET /admin/invites → [{id, createdAt, expiresAt, usedAt, usedBy, note}] (newest first, no tokens)
 * - DELETE /admin/invites/:id → 204 (404 when unknown): revokes the invite
 * Each route has its own guard (no router.use("/admin")), so the client's /admin page still gets the SPA fallback.
 * With `manage`, also the admin page's users, rooms and usage routes (registerAdminManagement below).
 */
import { deleteUserSeriesProgress } from "./seriesProgress.ts";
import express, { type RequestHandler, type Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Room } from "../room.ts";
import { describePlay, usageFor } from "../usage.ts";
import {
  lastSeenByUser,
  parseRange,
  parseTzOffset,
  playsByRoom,
  presenceHeatmap,
  roomTitles,
  usageByRoom,
  usageByUser,
  usageDetail,
  usageSummary,
  usageTotals,
} from "../usageReports.ts";
import {
  bumpSessionEpoch,
  createInvite,
  deleteInvite,
  effectiveRoomLimit,
  getUserById,
  INVITE_TTL_MS,
  listInvites,
  listUsers,
  MAX_ROOMS_OVERRIDE,
  normalizeInviteNote,
  normalizeUsername,
  PLATFORM_OWNER_ID,
  renameUser,
  setUserDisabled,
  setUserMaxRooms,
} from "./users.ts";
import { createPasswordReset, deletePasswordResets } from "./passwordResets.ts";
import { deleteTasteSwipes } from "../taste.ts";
import { deleteUserWatchlist } from "./watchlistStore.ts";
import {
  failuresByIp,
  isAuditKind,
  listAudit,
  recordAudit,
  type AuditInput,
} from "../audit.ts";
import type { Health } from "../health.ts";
import { deleteStoredRoom } from "../roomLifecycle.ts";
import { setRoomPinned } from "./db.ts";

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
  /** ROOM_MAX_IDLE_DAYS (0 = rooms are never deleted for inactivity), for each room's expiresAt */
  maxIdleDays?: number;
  /** The Server tab (health.ts); left out, /admin/health answers 404 */
  health?: Health;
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

  const audit =
    (req: express.Request, res: express.Response) => (event: AuditInput) =>
      recordAudit(
        db,
        { actorId: res.locals.user?.id ?? null, ip: req.ip ?? null, ...event },
        now(),
      );

  router.post("/admin/invites", ...guard, (req, res) => {
    if (!opts.authRequired) {
      res.status(409).json({ error: "open_mode" });
      return;
    }
    const note = normalizeInviteNote(req.body?.note);
    const days: unknown = req.body?.expiresInDays ?? 7;
    if (
      note === undefined ||
      typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 30
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const ttl = days === 7 ? INVITE_TTL_MS : days * 24 * 60 * 60 * 1000;
    const invite = createInvite(db, res.locals.user.id, now(), ttl, note);
    audit(req, res)({ kind: "invite.created", detail: note });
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
    const note = listInvites(db).find((i) => i.id === id)?.note ?? null;
    if (!deleteInvite(db, id)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    audit(req, res)({ kind: "invite.revoked", detail: note });
    res.status(204).end();
  });

  if (opts.manage) {
    registerAdminManagement(router, guard, db, opts.manage, now, audit);
  }

  return router;
}

type Audit = (
  req: express.Request,
  res: express.Response,
) => (event: AuditInput) => void;

/**
 * The admin page's API, for the platform owner only (same guard as the invites). Room ids are sent without the
 * leading slash, like room URLs. Every change is written to the audit log (audit.ts).
 *
 * Users
 * - GET /admin/users → [{id, username, platformOwner, disabled, createdAt, roomsHosted, maxRooms (own limit, null =
 *   MAX_ROOMS_PER_USER), roomLimit (the limit that applies, null = none), lastSeen, online}]
 * - PATCH /admin/users/:id {disabled?, username?, maxRooms? (0–1000 or null)} → the user. Disabling logs them out
 *   everywhere (session epoch) and disconnects their sockets; a username already taken (any case) is 409
 *   {error: "username_taken"}. 409 {error: "platform_owner"} for the platform owner (ADMIN_USERNAME is the source
 *   of truth for its name, and it has no limit).
 * - POST /admin/users/:id/signout → {disconnected}: logs the account out on every device (session epoch) without
 *   disabling it. 409 platform_owner.
 * - DELETE /admin/users/:id → {roomsMoved}: their rooms move to the platform owner (rooms are kept, not deleted),
 *   their sockets are disconnected and their reset links deleted. Their usage stays (shown as a deleted account).
 * - POST /admin/users/:id/reset → {token, url, expiresAt}: a single-use password-reset link (24 h,
 *   utils/passwordResets.ts).
 * Overview
 * - GET /admin/overview → {accounts, accountsOnline, peopleNow, rooms, liveRooms, watchHours7d, watchHoursPrev7d,
 *   pendingInvites, roomLimit (null = no limit), ghostSpectate, maxIdleDays, dbBytes, lastBackupAt}: the admin page's
 *   headline numbers (people exclude ghosts; dbBytes = watchparty.db + its WAL, lastBackupAt = ms of the newest
 *   $DATA_DIR/backups/*.db or null)
 * Rooms
 * - GET /admin/rooms → [{roomId, title, hostUserId, hostUsername, peopleNow, people: [name|null], members:
 *   [{clientId, name, account, host}], inCall, passwordEnabled, position, duration, lastUpdateTime, createdAt,
 *   videosPlayed, nowPlaying: {title, episode}|null, playing, pinned, expiresAt}] (people exclude ghosts; members,
 *   inCall, passwordEnabled, position and duration are null/empty for rooms that aren't loaded; nowPlaying is a
 *   readable title (describePlay), never a URL; expiresAt = when the inactivity sweep deletes it, null when pinned
 *   or ROOM_MAX_IDLE_DAYS is 0)
 * - DELETE /admin/rooms/:roomId → 204 (Room.deleteRoom: everyone is sent out, the link 404s; its usage stays)
 * - POST /admin/rooms/delete {roomIds: string[] (1–200)} → {deleted, failed}: deletes several rooms at once
 * - POST /admin/rooms/:roomId/pin {pinned} → {pinned}: a pinned room is never deleted for inactivity
 * - POST /admin/rooms/:roomId/kick {clientId} → 204, like the host's "Remove" (Room.kick); 404 not_in_room
 * - POST /admin/rooms/:roomId/password {enabled} → {enabled}: turns the room password on (guests without an account
 *   are sent to the password screen) or off, like the host's switch (Room.applyPassword). Never returns the password.
 * - POST /admin/rooms/:roomId/host {userId, force?} → {hostUserId}. A member already hosting their room limit gets
 *   409 {error: "room_limit", limit} unless `force` (the platform owner may go over it). Disabled accounts can't
 *   host. Uses Room.setHost, so everyone in the room gets the new roster, REC:roomHost and REC:roomAccess.
 * Usage (usageReports.ts; daily series in UTC days; ranges 7d | 30d | all; `tz` = the browser's getTimezoneOffset()
 * for the heatmap, weekday × hour in local time, Monday first)
 * - GET /admin/usage?range=&by=room|user → {range, by, rows}
 * - GET /admin/usage/summary?range=&tz= → {range, totals, previous (null for all), days, topTitles, heatmap}
 * - GET /admin/usage/room/:roomId?range=&tz= → {range, roomId, title, deleted, days, topTitles, heatmap}
 * - GET /admin/usage/user/:id?range=&tz= → {range, userId, username, deleted, days, topTitles, heatmap} (id
 *   "anonymous" = everyone without an account)
 * Activity (audit.ts)
 * - GET /admin/activity?limit=&before=&kinds=a,b → {events: AuditEvent[], more}
 * - GET /admin/activity/failures?range=24h|7d|30d → {range, rows: IpFailures[]}: failed logins and room passwords per IP
 * Server (health.ts)
 * - GET /admin/health → HealthInfo (no secrets or URLs)
 * - POST /admin/health/test/:id → {ok, ms, detail}: a live check of one integration
 */
function registerAdminManagement(
  router: Router,
  guard: RequestHandler[],
  db: DatabaseSync,
  opts: AdminManageOptions,
  now: () => number,
  audit: Audit,
) {
  const { loadRoom, rooms, disconnectUser, roomLimitReached } = opts;
  const defaultLimit = opts.roomLimit ?? 0;
  const roomLimit = defaultLimit > 0 ? defaultLimit : null;
  const maxIdleDays = opts.maxIdleDays ?? 0;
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
    return listUsers(db).map((u) => {
      const limit = u.platformOwner ? 0 : effectiveRoomLimit(u, defaultLimit);
      return {
        id: u.id,
        username: u.username,
        platformOwner: u.platformOwner,
        disabled: u.disabled,
        createdAt: u.createdAt,
        roomsHosted: hosted.get(u.id) ?? 0,
        maxRooms: u.maxRooms,
        roomLimit: limit > 0 ? limit : null,
        lastSeen: online.has(u.id) ? t : (lastSeen.get(u.id) ?? null),
        online: online.has(u.id),
      };
    });
  };

  /** The account for a user route, or an error already sent (400 / 404 / 409 for the platform owner) */
  const editableUser = (req: express.Request, res: express.Response) => {
    const id = userParam(req.params.id);
    if (!id) {
      res.status(400).json({ error: "invalid_params" });
      return undefined;
    }
    const user = getUserById(db, id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return undefined;
    }
    if (user.platformOwner) {
      res.status(409).json({ error: "platform_owner" });
      return undefined;
    }
    return user;
  };

  router.get("/admin/users", ...guard, (_req, res) => {
    res.json(describeUsers());
  });

  router.patch("/admin/users/:id", ...guard, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const disabled = body.disabled;
    const username =
      body.username === undefined
        ? undefined
        : normalizeUsername(body.username);
    const maxRooms = body.maxRooms;
    const validMax =
      maxRooms === undefined ||
      maxRooms === null ||
      (typeof maxRooms === "number" &&
        Number.isInteger(maxRooms) &&
        maxRooms >= 0 &&
        maxRooms <= MAX_ROOMS_OVERRIDE);
    if (
      (disabled === undefined &&
        body.username === undefined &&
        maxRooms === undefined) ||
      (disabled !== undefined && typeof disabled !== "boolean") ||
      (body.username !== undefined && !username) ||
      !validMax
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user = editableUser(req, res);
    if (!user) {
      return;
    }
    const log = audit(req, res);
    if (username !== undefined && username !== user.username) {
      const renamed = renameUser(db, user.id, username);
      if (renamed === "taken") {
        res.status(409).json({ error: "username_taken" });
        return;
      }
      log({
        kind: "user.renamed",
        targetUserId: user.id,
        detail: `${user.username} → ${username}`,
      });
    }
    if (maxRooms !== undefined && maxRooms !== user.maxRooms) {
      setUserMaxRooms(db, user.id, maxRooms as number | null);
      log({
        kind: "user.roomLimit",
        targetUserId: user.id,
        detail:
          maxRooms === null
            ? "default"
            : maxRooms === 0
              ? "no limit"
              : String(maxRooms),
      });
    }
    if (typeof disabled === "boolean" && disabled !== user.disabled) {
      setUserDisabled(db, user.id, disabled);
      log({
        kind: disabled ? "user.disabled" : "user.enabled",
        targetUserId: user.id,
      });
      if (disabled) {
        disconnectUser(user.id);
      }
    }
    res.json(describeUsers().find((u) => u.id === user.id));
  });

  router.post("/admin/users/:id/signout", ...guard, (req, res) => {
    const user = editableUser(req, res);
    if (!user) {
      return;
    }
    bumpSessionEpoch(db, user.id);
    const disconnected = disconnectUser(user.id);
    audit(req, res)({ kind: "user.signedOut", targetUserId: user.id });
    res.json({ disconnected });
  });

  router.delete("/admin/users/:id", ...guard, (req, res) => {
    const user = editableUser(req, res);
    if (!user) {
      return;
    }
    const id = user.id;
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
      deleteUserSeriesProgress(db, id);
      deleteUserWatchlist(db, id);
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
    // The username, since the account (and its name in joins) is gone
    audit(
      req,
      res,
    )({
      kind: "user.deleted",
      targetUserId: id,
      detail: user.username,
    });
    res.json({ roomsMoved });
  });

  router.post("/admin/users/:id/reset", ...guard, (req, res) => {
    // The platform owner's password is ADMIN_PASSWORD
    const user = editableUser(req, res);
    if (!user) {
      return;
    }
    const reset = createPasswordReset(db, user.id, now());
    audit(req, res)({ kind: "user.resetLink", targetUserId: user.id });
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
    const since = parseRange("7d", t)!.since!;
    const totals = usageTotals(db, since, t + 1);
    const prev = usageTotals(db, since - (t + 1 - since), since);
    res.json({
      accounts: listUsers(db).length,
      accountsOnline: usage.onlineUserIds().size,
      peopleNow,
      rooms: roomIds.length,
      liveRooms,
      watchHours7d: totals.watchHours,
      watchHoursPrev7d: prev.watchHours,
      pendingInvites: listInvites(db).filter(
        (i) => i.usedAt === null && i.expiresAt > t,
      ).length,
      roomLimit,
      ghostSpectate: opts.ghostSpectate?.() ?? false,
      ...(opts.storage?.() ?? { dbBytes: 0, lastBackupAt: null }),
      maxIdleDays,
    });
  });

  // --- Rooms ---

  router.get("/admin/rooms", ...guard, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT r.roomId, r.hostUserId, r.lastUpdateTime, r.createdAt, r.pinned, u.username AS hostUsername
         FROM rooms r LEFT JOIN users u ON u.id = r.hostUserId`,
      )
      .all() as {
      roomId: string;
      hostUserId: string | null;
      lastUpdateTime: number;
      createdAt: number;
      pinned: number;
      hostUsername: string | null;
    }[];
    const titles = roomTitles(db);
    const plays = playsByRoom(db);
    const list = rows.map((r) => {
      const loaded = rooms.get(r.roomId);
      const people = usage.present(r.roomId).map((p) => p.name);
      const snapshot = loaded?.adminSnapshot();
      const lastUpdateTime = Number(loaded?.lastUpdateTime ?? r.lastUpdateTime);
      const pinned = Boolean(r.pinned);
      return {
        roomId: r.roomId.replace(/^\//, ""),
        // A loaded room's settings may be newer than its last save
        title: loaded?.roomSettings.title ?? titles.get(r.roomId) ?? "",
        hostUserId: r.hostUserId,
        hostUsername: r.hostUsername,
        peopleNow: people.length,
        people,
        members: snapshot?.members ?? [],
        inCall: snapshot?.inCall ?? 0,
        passwordEnabled: snapshot?.passwordEnabled ?? null,
        position: snapshot?.position ?? null,
        duration: snapshot?.duration ?? null,
        lastUpdateTime,
        createdAt: Number(r.createdAt),
        videosPlayed: plays.get(r.roomId) ?? 0,
        // A readable title only (describePlay), never the video's URL
        nowPlaying: loaded?.video
          ? (describePlay(loaded.video, loaded.videoMeta) ?? null)
          : null,
        playing: Boolean(loaded?.video) && !loaded?.paused,
        pinned,
        expiresAt:
          pinned || !(maxIdleDays > 0)
            ? null
            : lastUpdateTime + maxIdleDays * 24 * 60 * 60 * 1000,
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

  /** Deletes a room (by namespace id) for the admin page; "not_found" / "failed" / true */
  const deleteOne = (
    roomId: string,
    actorId: string | null,
  ): true | "not_found" | "failed" => {
    const room = loadRoom(roomId);
    if (!room) {
      // Unknown, or its saved data is corrupt: that one can still be deleted
      try {
        return deleteStoredRoom(db, roomId, { actorId }) || "not_found";
      } catch (e) {
        console.warn("[admin] deleting a room failed:", e);
        return "failed";
      }
    }
    return room.deleteRoom(null, { actorId }) ? true : "failed";
  };

  router.delete("/admin/rooms/:roomId", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    if (!roomId) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const result = deleteOne(roomId, res.locals.user?.id ?? null);
    if (result === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result === "failed") {
      res.status(500).json({ error: "delete_failed" });
      return;
    }
    res.status(204).end();
  });

  router.post("/admin/rooms/delete", ...guard, (req, res) => {
    const raw: unknown = req.body?.roomIds;
    const ids = Array.isArray(raw) ? raw.map(roomParam) : [];
    if (
      !Array.isArray(raw) ||
      raw.length === 0 ||
      raw.length > 200 ||
      ids.some((id) => !id)
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    let deleted = 0;
    let failed = 0;
    for (const id of new Set(ids as string[])) {
      const result = deleteOne(id, res.locals.user?.id ?? null);
      if (result === true) {
        deleted++;
      } else if (result === "failed") {
        failed++;
      }
    }
    res.json({ deleted, failed });
  });

  router.post("/admin/rooms/:roomId/pin", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    const pinned: unknown = req.body?.pinned;
    if (!roomId || typeof pinned !== "boolean") {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    if (!setRoomPinned(db, roomId, pinned)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    audit(
      req,
      res,
    )({
      kind: "room.pinned",
      roomId,
      detail: pinned ? "pinned" : "unpinned",
    });
    res.json({ pinned });
  });

  router.post("/admin/rooms/:roomId/kick", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    const clientId: unknown = req.body?.clientId;
    if (
      !roomId ||
      typeof clientId !== "string" ||
      clientId.length === 0 ||
      clientId.length > 100
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    // Only a loaded room has people in it
    const room = rooms.get(roomId);
    if (!room?.kick(clientId, res.locals.user?.id ?? null)) {
      res.status(404).json({ error: "not_in_room" });
      return;
    }
    res.status(204).end();
  });

  router.post("/admin/rooms/:roomId/password", ...guard, (req, res) => {
    const roomId = roomParam(req.params.roomId);
    const enabled: unknown = req.body?.enabled;
    if (!roomId || typeof enabled !== "boolean") {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const room = loadRoom(roomId);
    if (!room) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    room.applyPassword(
      { action: "enable", enabled },
      "",
      res.locals.user?.id ?? null,
    );
    res.json({ enabled: room.access.enabled });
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
    audit(
      req,
      res,
    )({
      kind: "room.host",
      roomId,
      targetUserId: userId,
      detail: force ? "over the limit" : null,
    });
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

  router.get("/admin/usage/summary", ...guard, (req, res) => {
    const range = parseRange(req.query.range, now());
    if (!range) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    usage.flush();
    res.json({
      range: range.range,
      ...usageSummary(db, range.since, now(), parseTzOffset(req.query.tz)),
    });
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
    const tz = parseTzOffset(req.query.tz);
    res.json({
      range: range.range,
      roomId: roomId.slice(1),
      title: titles.get(roomId) ?? null,
      deleted: !titles.has(roomId),
      ...usageDetail(db, { roomId }, range.since, now()),
      heatmap: presenceHeatmap(db, { roomId }, range.since, now(), tz),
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
    const tz = parseTzOffset(req.query.tz);
    res.json({
      range: range.range,
      userId,
      username: user?.username ?? null,
      deleted: userId !== null && !user,
      ...usageDetail(db, { userId }, range.since, now()),
      heatmap: presenceHeatmap(db, { userId }, range.since, now(), tz),
    });
  });

  // --- Activity ---

  router.get("/admin/activity", ...guard, (req, res) => {
    const limitRaw = req.query.limit ?? "100";
    const limit = Number(limitRaw);
    const beforeRaw = req.query.before;
    const before = beforeRaw === undefined ? undefined : Number(beforeRaw);
    const kindsRaw = req.query.kinds;
    const kinds =
      typeof kindsRaw === "string" && kindsRaw !== ""
        ? kindsRaw.split(",")
        : [];
    if (
      typeof limitRaw !== "string" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 500 ||
      (before !== undefined && !Number.isSafeInteger(before)) ||
      (kindsRaw !== undefined && typeof kindsRaw !== "string") ||
      !kinds.every(isAuditKind)
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const events = listAudit(db, {
      limit: limit + 1,
      before,
      kinds: kinds.filter(isAuditKind),
    });
    res.json({
      events: events.slice(0, limit),
      more: events.length > limit,
    });
  });

  router.get("/admin/activity/failures", ...guard, (req, res) => {
    const range = req.query.range ?? "7d";
    const ms =
      range === "24h"
        ? 24 * 60 * 60 * 1000
        : range === "7d"
          ? 7 * 24 * 60 * 60 * 1000
          : range === "30d"
            ? 30 * 24 * 60 * 60 * 1000
            : null;
    if (ms === null) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    res.json({ range, rows: failuresByIp(db, now() - ms, now()) });
  });

  // --- Server ---

  router.get("/admin/health", ...guard, (_req, res) => {
    if (!opts.health) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(opts.health.info());
  });

  router.post("/admin/health/test/:id", ...guard, async (req, res) => {
    const id = req.params.id;
    const result =
      opts.health && typeof id === "string" && /^[a-z]{1,32}$/.test(id)
        ? await opts.health.test(id)
        : undefined;
    if (!result) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json(result);
  });
}

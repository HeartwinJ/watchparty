/**
 * /history routes, all behind requireAuth (a signed-in account, in res.locals.user). Everyone, the platform owner
 * included, only sees and uses the history of rooms they host (rooms.hostUserId).
 * - GET /history?limit= → HistoryItem[] (newest first, never any URL)
 * - DELETE /history/:id → 204 (404 when unknown)
 * - POST /history/:id/resume [{roomId}] → {roomId}: a new room hosting the stored video (+ metadata), paused at the
 *   saved position, hosted by the caller (403 {error:"room_limit", limit} when they host too many), or with `roomId`
 *   one of the caller's rooms (they host it, or are the platform owner; 403 forbidden otherwise, 404 room_not_found),
 *   which switches to it there (see openRoom in app.ts). The entry moves to that room. Finished items restart from
 *   the beginning. A room whose people are playing that video already is left alone, and so is the entry.
 * Series progress (utils/seriesProgress.ts), only ever the caller's own:
 * - GET /history/series → SeriesProgressItem[] (newest first; `next` = the episode after a finished one, from the
 *   catalog; never any URL)
 * - DELETE /history/series/:seriesId → 204 (404 when unknown): forgets the progress, and the series' entries in the
 *   rooms the caller hosts, so it leaves Continue watching
 * - POST /history/series/:seriesId/resume [{roomId}] → {roomId}: a new room (or one of the caller's, like above) on
 *   the episode the caller is in (where they left off) or, when it's finished, on the next one (a stream picked like
 *   the room's next-episode card; 503 aiostreams_not_configured without AIOStreams, 404 no_next_episode, 502
 *   no_stream). 403 room_limit like above.
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import {
  deleteHistory,
  getHistoryEntry,
  listHistory,
  upsertHistory,
} from "./history.ts";
import { getRoomHost } from "./db.ts";
import type { Account } from "./users.ts";
import {
  deleteSeriesProgress,
  getSeriesProgress,
  isSeriesId,
  listSeriesProgress,
  toProgressItem,
} from "./seriesProgress.ts";
import type { NextEpisodeResolver } from "../addons/nextEpisode.ts";

/** How long GET /history/series waits for a catalog lookup of the next episode */
const NEXT_LOOKUP_TIMEOUT_MS = 4000;

export const HISTORY_LIST_DEFAULT = 50;
export const HISTORY_LIST_MAX = 200;

/**
 * Where Home opened something: the room's id ("/name"), `{limit}` when a new room is over the caller's room limit,
 * `{status, error}` when the chosen room can't be used (400 invalid_params, 404 room_not_found, 403 forbidden), or
 * undefined when no room name could be allocated.
 */
export type OpenRoomResult =
  | string
  | { limit: number }
  | { status: 400 | 403 | 404; error: string }
  | undefined;

/** Answers an OpenRoomResult that isn't a room id; returns the room id ("/name") otherwise */
export function answerOpenRoom(
  res: express.Response,
  result: OpenRoomResult,
): string | undefined {
  if (result && typeof result === "object") {
    if ("limit" in result) {
      res.status(403).json({ error: "room_limit", limit: result.limit });
    } else {
      res.status(result.status).json({ error: result.error });
    }
    return undefined;
  }
  if (!result) {
    res.status(503).json({ error: "could not allocate a room name" });
    return undefined;
  }
  return result;
}

/** The optional `{roomId}` body of an open/resume request: undefined = a new room */
export const chosenRoomOf = (req: express.Request): unknown =>
  req.body && typeof req.body === "object" ? req.body.roomId : undefined;

export type HistoryRouterOptions = {
  db: DatabaseSync;
  requireAuth: RequestHandler;
  /**
   * Starts a video (+ metadata) at `position`: in a new room hosted by `user` (paused), or, with `roomId` (no slash,
   * untrusted), in that room if `user` may control it. `name`/`img` are the readable title and poster for chat and
   * history (never the URL).
   */
  createRoom: (opts: {
    user: Account;
    roomId?: unknown;
    video: string;
    meta: VideoMeta | null;
    position: number;
    name?: string | null;
    img?: string | null;
  }) => OpenRoomResult;
  /** Whether people in that room (untrusted id, no slash) are playing this video already: then createRoom changes nothing */
  isWatching?: (
    roomId: unknown,
    video: string,
    meta: VideoMeta | null,
  ) => boolean;
  /** A room's history rows changed here: its open History tabs get the new list */
  onChange?: (roomId: string) => void;
  /** The episode after `meta` from the catalog (null: none, or not aired yet). Without it `next` is always null. */
  nextEpisode?: (meta: VideoMeta) => Promise<SeriesProgressItem["next"]>;
  /** Picks a stream for the next episode (Room.nextEpisodeResolver; null without AIOStreams) */
  resolveNext?: () => NextEpisodeResolver | null;
};

/** Positive integer ids only */
function parseId(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !/^[1-9]\d{0,15}$/.test(raw)) {
    return undefined;
  }
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function parseLimit(raw: unknown): number {
  if (typeof raw !== "string" || !/^\d{1,4}$/.test(raw)) {
    return HISTORY_LIST_DEFAULT;
  }
  return Math.min(HISTORY_LIST_MAX, Math.max(1, Number(raw)));
}

export function createHistoryRouter(opts: HistoryRouterOptions) {
  const { db, requireAuth } = opts;
  const router = express.Router();
  /** The host whose rooms the caller may see: always their own, also for the platform owner (id "owner") */
  const scopeOf = (user: Account): string => user.id;
  const canUse = (user: Account, roomId: string) =>
    getRoomHost(db, roomId) === scopeOf(user);

  /** Starts a video in a new room (or the chosen one), or answers with the error */
  const startRoom = (
    req: express.Request,
    res: express.Response,
    video: string,
    meta: VideoMeta | null,
    position: number,
    name: string | null,
  ): string | undefined => {
    const roomId = chosenRoomOf(req);
    const started = answerOpenRoom(
      res,
      opts.createRoom({
        user: res.locals.user,
        ...(roomId === undefined ? {} : { roomId }),
        video,
        meta,
        position,
        name,
      }),
    );
    if (started) {
      opts.onChange?.(started);
    }
    return started;
  };

  const lookupNext = async (
    meta: VideoMeta,
  ): Promise<SeriesProgressItem["next"]> => {
    if (!opts.nextEpisode) {
      return null;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        opts.nextEpisode(meta),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), NEXT_LOOKUP_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  router.get("/history/series", requireAuth, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const entries = listSeriesProgress(db, res.locals.user.id);
      const items = await Promise.all(
        entries.map(async (e) =>
          toProgressItem(e, e.finished ? await lookupNext(e.meta) : null),
        ),
      );
      res.json(items);
    } catch (e) {
      console.warn("[history] series failed:", e);
      res.status(500).json({ error: "history_unavailable" });
    }
  });

  router.delete("/history/series/:seriesId", requireAuth, (req, res) => {
    const seriesId = req.params.seriesId;
    if (!isSeriesId(seriesId)) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user: Account = res.locals.user;
    const found = deleteSeriesProgress(db, user.id, seriesId);
    // Its entries in the caller's rooms would bring it back to Continue watching
    const hosted = db
      .prepare(
        `DELETE FROM history WHERE groupKey = ? AND roomId IN (SELECT roomId FROM rooms WHERE hostUserId = ?)
           RETURNING roomId`,
      )
      .all(seriesId, scopeOf(user)) as { roomId: string }[];
    for (const roomId of new Set(hosted.map((row) => row.roomId))) {
      opts.onChange?.(roomId);
    }
    if (!found && !hosted.length) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.status(204).end();
  });

  router.post(
    "/history/series/:seriesId/resume",
    requireAuth,
    async (req, res) => {
      const seriesId = req.params.seriesId;
      if (!isSeriesId(seriesId)) {
        res.status(400).json({ error: "invalid_params" });
        return;
      }
      const entry = getSeriesProgress(db, res.locals.user.id, seriesId);
      if (!entry) {
        res.status(404).json({ error: "not_found" });
        return;
      }
      if (!entry.finished) {
        const roomId = startRoom(
          req,
          res,
          entry.url,
          entry.meta,
          Math.max(0, entry.position),
          entry.title,
        );
        if (roomId) {
          res.json({ roomId: roomId.replace(/^\//, "") });
        }
        return;
      }
      const resolve = opts.resolveNext?.();
      if (!resolve) {
        res.status(503).json({ error: "aiostreams_not_configured" });
        return;
      }
      const next = await resolve(entry.meta).catch(() => null);
      if (!next || next.kind === "failed") {
        res.status(502).json({ error: "no_stream" });
        return;
      }
      if (next.kind === "none") {
        res.status(404).json({ error: "no_next_episode" });
        return;
      }
      const roomId = startRoom(req, res, next.url, next.meta, 0, entry.title);
      if (roomId) {
        res.json({ roomId: roomId.replace(/^\//, "") });
      }
    },
  );

  router.get("/history", requireAuth, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(
        listHistory(db, parseLimit(req.query.limit), scopeOf(res.locals.user)),
      );
    } catch (e) {
      console.warn("[history] list failed:", e);
      res.status(500).json({ error: "history_unavailable" });
    }
  });

  router.delete("/history/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const entry = getHistoryEntry(db, id);
    if (!entry || !canUse(res.locals.user, entry.roomId)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    deleteHistory(db, id);
    opts.onChange?.(entry.roomId);
    res.status(204).end();
  });

  router.post("/history/:id/resume", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (id === undefined) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const entry = getHistoryEntry(db, id);
    if (!entry || !canUse(res.locals.user, entry.roomId)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const position = entry.finished ? 0 : Math.max(0, entry.position);
    const name = [entry.title, entry.subtitle].filter(Boolean).join(" · ");
    const watching = opts.isWatching?.(
      chosenRoomOf(req),
      entry.url,
      entry.meta,
    );
    const roomId = startRoom(req, res, entry.url, entry.meta, position, name);
    if (!roomId) {
      return;
    }
    if (watching) {
      // Nothing started there, so the room's own entry stays right and this one stays where it is
      res.json({ roomId: roomId.replace(/^\//, "") });
      return;
    }
    // Move the entry to the new room, so Home shows one card and the new room keeps the known duration
    try {
      upsertHistory(db, {
        roomId,
        itemKey: entry.itemKey,
        groupKey: entry.group,
        kind: entry.kind,
        title: entry.title,
        subtitle: entry.subtitle,
        poster: entry.poster,
        url: entry.url,
        meta: entry.meta,
        position,
        duration: entry.duration,
        finished: false,
      });
      if (roomId !== entry.roomId) {
        deleteHistory(db, entry.id);
        opts.onChange?.(entry.roomId);
      }
    } catch (e) {
      console.warn("[history] failed to move the entry:", e);
    }
    res.json({ roomId: roomId.replace(/^\//, "") });
  });

  return router;
}

/**
 * Home's Watch later routes, all behind requireAccount (a signed-in account, in res.locals.user): only ever the
 * caller's own list (utils/watchlistStore.ts). Never any URL.
 * - GET /watchlist → WatchlistItem[] (in order)
 * - POST /watchlist {item: WatchlistTitleInput} → WatchlistItem: Home's Watch later toggle adds a catalog title (200
 *   with the saved item when it's there already; 400 invalid_params, 409 watchlist_full)
 * - DELETE /watchlist/:id → 204 (404 when it isn't on the caller's list)
 * - POST /watchlist/:id/open [{roomId}] → WatchlistOpenRoom {roomId, open}: a new room hosted by the caller (403
 *   {error:"room_limit", limit} when they host too many), or with `roomId` one of the caller's rooms (they host it, or
 *   are the platform owner; 403 forbidden otherwise, 404 room_not_found). A saved title changes nothing there and
 *   `open: true` tells the client to open the source picker on it in that room; a saved link plays there (a new room:
 *   paused at the start) and leaves the list.
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Account } from "./users.ts";
import { isWatchlistId, parseTitleInput, publicItem } from "../watchlist.ts";
import {
  answerOpenRoom,
  chosenRoomOf,
  type OpenRoomResult,
} from "./historyRoutes.ts";
import {
  addWatchlistTitle,
  getWatchlistItem,
  listWatchlist,
  removeWatchlistItem,
} from "./watchlistStore.ts";

export type WatchlistRouterOptions = {
  db: DatabaseSync;
  requireAccount: RequestHandler;
  /**
   * A new room hosted by `user`, or with `roomId` (no slash, untrusted) that room if `user` may control it, with a
   * saved link started there (a new room: paused at 0). Without a link the chosen room is only checked.
   */
  createRoom: (opts: {
    user: Account;
    roomId?: unknown;
    link: { url: string; title: string; poster: string | null } | null;
  }) => OpenRoomResult;
};

export function createWatchlistRouter(opts: WatchlistRouterOptions) {
  const { db, requireAccount } = opts;
  const router = express.Router();

  router.get("/watchlist", requireAccount, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(listWatchlist(db, res.locals.user.id).map(publicItem));
    } catch (e) {
      console.warn("[watchlist] list failed:", e);
      res.status(500).json({ error: "watchlist_unavailable" });
    }
  });

  router.post("/watchlist", requireAccount, (req, res) => {
    const input = parseTitleInput(req.body?.item);
    if (!input) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const userId: string = res.locals.user.id;
    const { result, item } = addWatchlistTitle(db, userId, input);
    if (result === "full") {
      res.status(409).json({ error: "watchlist_full" });
      return;
    }
    const saved =
      item ??
      listWatchlist(db, userId).find((i) => i.catalogId === input.catalogId);
    res.json(publicItem(saved!));
  });

  router.delete("/watchlist/:id", requireAccount, (req, res) => {
    if (!isWatchlistId(req.params.id)) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    if (!removeWatchlistItem(db, res.locals.user.id, req.params.id)) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.status(204).end();
  });

  router.post("/watchlist/:id/open", requireAccount, (req, res) => {
    if (!isWatchlistId(req.params.id)) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const user: Account = res.locals.user;
    const item = getWatchlistItem(db, user.id, req.params.id);
    if (!item) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const link = item.url
      ? { url: item.url, title: item.title, poster: item.poster }
      : null;
    const chosen = chosenRoomOf(req);
    const roomId = answerOpenRoom(
      res,
      opts.createRoom({
        user,
        ...(chosen === undefined ? {} : { roomId: chosen }),
        link,
      }),
    );
    if (!roomId) {
      return;
    }
    if (link) {
      // A saved link leaves the list once it's playing somewhere, like in a room
      removeWatchlistItem(db, user.id, item.id);
    }
    const body: WatchlistOpenRoom = {
      roomId: roomId.replace(/^\//, ""),
      open: !link,
    };
    res.json(body);
  });

  return router;
}

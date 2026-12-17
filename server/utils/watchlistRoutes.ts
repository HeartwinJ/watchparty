/**
 * Home's Watch later routes, all behind requireAccount (a signed-in account, in res.locals.user): only ever the
 * caller's own list (utils/watchlistStore.ts). Never any URL.
 * - GET /watchlist → WatchlistItem[] (in order)
 * - DELETE /watchlist/:id → 204 (404 when it isn't on the caller's list)
 * - POST /watchlist/:id/open → WatchlistOpenRoom {roomId, open}: a new room hosted by the caller (403
 *   {error:"room_limit", limit} when they host too many). A saved title opens an empty room and `open: true` tells
 *   the client to open the source picker on it there; a saved link plays there (paused at the start) and leaves the
 *   list.
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Account } from "./users.ts";
import { isWatchlistId, publicItem } from "../watchlist.ts";
import {
  getWatchlistItem,
  listWatchlist,
  removeWatchlistItem,
} from "./watchlistStore.ts";

export type WatchlistRouterOptions = {
  db: DatabaseSync;
  requireAccount: RequestHandler;
  /**
   * Creates a room hosted by `user` (with a saved link preloaded, paused at 0) and returns its id ("/name"),
   * `{limit}` when the user already hosts as many rooms as allowed, or undefined when no room name could be allocated.
   */
  createRoom: (opts: {
    user: Account;
    link: { url: string; title: string; poster: string | null } | null;
  }) => string | { limit: number } | undefined;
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
    const roomId = opts.createRoom({ user, link });
    if (roomId && typeof roomId === "object") {
      res.status(403).json({ error: "room_limit", limit: roomId.limit });
      return;
    }
    if (!roomId) {
      res.status(503).json({ error: "could not allocate a room name" });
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

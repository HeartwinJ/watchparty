/**
 * /admin/* routes, all for the platform owner only (requirePlatformOwner):
 * - POST /admin/invites → {id, token, url, expiresAt}: a single-use invite link, valid 7 days. The token is only
 *   returned here (the database keeps a hash).
 * - GET /admin/invites → [{id, createdAt, expiresAt, usedAt, usedBy}] (newest first, no tokens)
 * - DELETE /admin/invites/:id → 204 (404 when unknown): revokes the invite
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import { createInvite, deleteInvite, listInvites } from "./users.ts";

export type AdminRouterOptions = {
  db: DatabaseSync;
  requirePlatformOwner: RequestHandler;
  /** False in open mode: invites make no sense when everyone is the platform owner */
  authRequired: boolean;
  now?: () => number;
};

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

  return router;
}

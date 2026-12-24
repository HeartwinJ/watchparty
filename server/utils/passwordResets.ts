/**
 * Single-use password-reset links (table password_resets, migration 6), made by the platform owner on the admin page
 * (POST /admin/users/:id/reset) and redeemed on the public /reset/:token page:
 * - GET /passwordReset/:token → {state: "valid", username, expiresAt} | 404 {state: "not_found"|"used"|"expired"}
 * - POST /passwordReset/:token {password} → {ok: true}: sets the password and logs the account out everywhere.
 *   400 invalid_password (8+ characters), 404 invalid_link, 429 rate_limited after 20 bad tokens per IP in 10 min.
 *
 * Only a hash of the token is stored. A new link for an account replaces its unused ones. Links last 24 hours.
 * The platform owner's password comes from ADMIN_PASSWORD, so it never gets a link.
 */
import { recordAudit } from "../audit.ts";
import crypto from "node:crypto";
import express from "express";
import type { DatabaseSync } from "node:sqlite";
import { createRateLimiter, limitKey } from "./session.ts";
import { hashPassword } from "./passwords.ts";
import { isValidNewPassword } from "./users.ts";

export const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

const hashToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");

/** A new link for an account (its older unused links stop working). The token is only returned here. */
export function createPasswordReset(
  db: DatabaseSync,
  userId: string,
  now = Date.now(),
  ttlMs = RESET_TTL_MS,
): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(24).toString("base64url");
  const expiresAt = now + ttlMs;
  db.exec("BEGIN");
  try {
    db.prepare(
      "DELETE FROM password_resets WHERE userId = ? AND usedAt IS NULL",
    ).run(userId);
    db.prepare(
      "INSERT INTO password_resets (tokenHash, userId, createdAt, expiresAt) VALUES (?, ?, ?, ?)",
    ).run(hashToken(token), userId, now, expiresAt);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { token, expiresAt };
}

/** Cancels the account's unused reset links (after it changed its own password, an old link must not undo that) */
export function cancelPendingPasswordResets(db: DatabaseSync, userId: string) {
  db.prepare(
    "DELETE FROM password_resets WHERE userId = ? AND usedAt IS NULL",
  ).run(userId);
}

export function deletePasswordResets(db: DatabaseSync, userId: string) {
  db.prepare("DELETE FROM password_resets WHERE userId = ?").run(userId);
}

export type ResetState = "valid" | "not_found" | "used" | "expired";

export function passwordResetState(
  db: DatabaseSync,
  token: unknown,
  now = Date.now(),
): {
  state: ResetState;
  userId?: string;
  username?: string;
  expiresAt?: number;
} {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) {
    return { state: "not_found" };
  }
  const row = db
    .prepare(
      `SELECT r.userId, r.expiresAt, r.usedAt, u.username FROM password_resets r
       JOIN users u ON u.id = r.userId WHERE r.tokenHash = ?`,
    )
    .get(hashToken(token)) as
    | {
        userId: string;
        expiresAt: number;
        usedAt: number | null;
        username: string;
      }
    | undefined;
  if (!row) {
    return { state: "not_found" };
  }
  if (row.usedAt != null) {
    return { state: "used" };
  }
  if (Number(row.expiresAt) <= now) {
    return { state: "expired" };
  }
  return {
    state: "valid",
    userId: row.userId,
    username: row.username,
    expiresAt: Number(row.expiresAt),
  };
}

/**
 * Sets the account's password from a valid link, marks the link used and bumps the session epoch (every session
 * ends), in one transaction. False when the link isn't valid (anymore).
 */
export function redeemPasswordReset(
  db: DatabaseSync,
  token: string,
  passwordHash: string,
  now = Date.now(),
): boolean {
  const { state, userId } = passwordResetState(db, token, now);
  if (state !== "valid" || !userId) {
    return false;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const marked = Number(
      db
        .prepare(
          "UPDATE password_resets SET usedAt = ? WHERE tokenHash = ? AND usedAt IS NULL AND expiresAt > ?",
        )
        .run(now, hashToken(token), now).changes,
    );
    if (!marked) {
      db.exec("ROLLBACK");
      return false;
    }
    db.prepare(
      "UPDATE users SET passwordHash = ?, sessionEpoch = sessionEpoch + 1 WHERE id = ?",
    ).run(passwordHash, userId);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return true;
}

export function createPasswordResetRouter(opts: {
  db: DatabaseSync;
  now?: () => number;
  /** Bad tokens per IP per 10 minutes */
  maxFailures?: number;
  /** After a reset, which ends every session of the account: drops its open sockets too */
  onReset?: (userId: string) => void;
}) {
  const { db } = opts;
  const now = opts.now ?? Date.now;
  const limiter = createRateLimiter({
    max: opts.maxFailures ?? 20,
    windowMs: 10 * 60 * 1000,
  });
  const router = express.Router();

  const blocked = (req: express.Request, res: express.Response) => {
    const wait = limiter.blockedSec(limitKey(req.ip), now());
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "rate_limited", retryAfter: wait });
      return true;
    }
    return false;
  };

  router.get("/passwordReset/:token", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (blocked(req, res)) {
      return;
    }
    const info = passwordResetState(db, req.params.token, now());
    if (info.state !== "valid") {
      limiter.hit(limitKey(req.ip), now());
      res.status(404).json({ state: info.state });
      return;
    }
    res.json({
      state: info.state,
      username: info.username,
      expiresAt: info.expiresAt,
    });
  });

  router.post("/passwordReset/:token", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (blocked(req, res)) {
      return;
    }
    const password: unknown = req.body?.password;
    if (!isValidNewPassword(password)) {
      res.status(400).json({ error: "invalid_password" });
      return;
    }
    const token = req.params.token;
    if (passwordResetState(db, token, now()).state !== "valid") {
      limiter.hit(limitKey(req.ip), now());
      res.status(404).json({ error: "invalid_link" });
      return;
    }
    const { userId } = passwordResetState(db, token, now());
    const hash = await hashPassword(password);
    // Checked again after hashing (async): a second request with the same link may have won meanwhile
    if (!redeemPasswordReset(db, token, hash, now())) {
      res.status(404).json({ error: "invalid_link" });
      return;
    }
    if (userId) {
      opts.onReset?.(userId);
    }
    recordAudit(
      db,
      {
        kind: "user.passwordReset",
        targetUserId: userId ?? null,
        ip: req.ip ?? null,
      },
      now(),
    );
    res.json({ ok: true });
  });

  return router;
}

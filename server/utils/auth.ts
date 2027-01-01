import { recordAudit } from "../audit.ts";
import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Express,
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  createRateLimiter,
  limitKey,
  parseCookies,
  signSession,
  verifySession,
} from "./session.ts";
import { deriveGuestKey } from "./guestToken.ts";
import { getDummyHash, hashPassword, verifyPassword } from "./passwords.ts";
import { cancelPendingPasswordResets } from "./passwordResets.ts";
import { endSession, isSessionEnded } from "./endedSessions.ts";
import {
  PLATFORM_OWNER_ID,
  getUserById,
  getUserByUsername,
  inviteState,
  isValidNewPassword,
  normalizeUsername,
  bumpSessionEpoch,
  redeemInvite,
  seedPlatformOwner,
  setUserPassword,
  USERNAME_RE,
  type Account,
} from "./users.ts";

export type { Account };

/** Everyone is this account while ADMIN_PASSWORD is blank ("open mode") */
export const openModeOwner = (username: string): Account => ({
  id: PLATFORM_OWNER_ID,
  username: username || "owner",
  platformOwner: true,
});

/**
 * Startup checks of the auth settings: `errors` stop the server, `warnings` are logged. APP_PASSWORD (the old
 * instance password) without ADMIN_PASSWORD is an error, so an upgrade never silently turns into an open instance.
 */
export function authConfigProblems(config: {
  ADMIN_USERNAME?: unknown;
  ADMIN_PASSWORD?: unknown;
  APP_PASSWORD?: unknown;
  SESSION_SECRET?: unknown;
}): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (config.APP_PASSWORD && !config.ADMIN_PASSWORD) {
    errors.push(
      "[auth] APP_PASSWORD is no longer used: set ADMIN_USERNAME and ADMIN_PASSWORD instead (see DEPLOY.md)",
    );
  } else if (config.APP_PASSWORD) {
    warnings.push(
      "[auth] APP_PASSWORD is no longer used and can be removed (ADMIN_PASSWORD is set)",
    );
  }
  if (!config.ADMIN_PASSWORD) {
    warnings.push(
      "[auth] ADMIN_PASSWORD is not set: authentication is DISABLED and anyone who can reach this server is the platform owner",
    );
  } else {
    if (!USERNAME_RE.test(String(config.ADMIN_USERNAME ?? ""))) {
      errors.push(
        "[auth] ADMIN_USERNAME must be 3–32 characters: letters, digits, _ . -",
      );
    }
    if (!config.SESSION_SECRET) {
      warnings.push(
        "[auth] SESSION_SECRET is not set: using a random secret, so sessions reset when the server restarts",
      );
    }
  }
  return { errors, warnings };
}

/**
 * Accounts and sessions. With ADMIN_PASSWORD blank everything is open and everyone is the platform owner.
 * Otherwise the platform owner is seeded from ADMIN_USERNAME / ADMIN_PASSWORD (see seedPlatformOwner) and members
 * come from invites (POST /invites/:token/accept).
 */
export function createAuth(opts: {
  db: DatabaseSync;
  adminUsername: string;
  adminPassword: string;
  sessionSecret: string;
  loginMax?: number;
  loginWindowMs?: number;
  now?: () => number;
}) {
  const { db } = opts;
  const now = opts.now ?? Date.now;
  const authRequired = Boolean(opts.adminPassword);
  const secret = opts.sessionSecret || crypto.randomBytes(32).toString("hex");
  // Room guest grants are signed with a separate key derived from the same secret (utils/guestToken.ts)
  const guestKey = deriveGuestKey(secret);
  const windowMs = opts.loginWindowMs ?? 10 * 60 * 1000;
  const limiter = createRateLimiter({ max: opts.loginMax ?? 10, windowMs });
  // Wrong/unknown invite tokens per IP
  const inviteLimiter = createRateLimiter({ max: 20, windowMs });
  // Wrong current passwords on POST /account/password, per account and per IP
  const accountLimiter = createRateLimiter({
    max: opts.loginMax ?? 10,
    windowMs,
  });
  const openOwner = openModeOwner(opts.adminUsername);

  if (authRequired) {
    const seeded = seedPlatformOwner(db, {
      username: opts.adminUsername,
      password: opts.adminPassword,
    });
    if (seeded === "username_taken") {
      console.warn(
        "[auth] ADMIN_USERNAME %s already belongs to a member: the platform owner keeps its old username",
        opts.adminUsername,
      );
    }
  }

  /** The signed-in account for a request/socket cookie header, or null. Checks disabled and the session epoch. */
  const getUser = (cookieHeader: string | undefined): Account | null => {
    if (!authRequired) {
      return openOwner;
    }
    const claims = verifySession(
      secret,
      parseCookies(cookieHeader)[SESSION_COOKIE],
      now(),
    );
    if (!claims || isSessionEnded(db, claims.sid)) {
      return null;
    }
    const user = getUserById(db, claims.userId);
    if (!user || user.disabled || user.sessionEpoch !== claims.epoch) {
      return null;
    }
    return {
      id: user.id,
      username: user.username,
      platformOwner: user.platformOwner,
    };
  };

  const guard =
    (allow: (user: Account) => boolean, status = 403): RequestHandler =>
    (req: Request, res: Response, next: NextFunction) => {
      const user = getUser(req.headers.cookie);
      if (!user) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }
      if (!allow(user)) {
        res.status(status).json({ error: "forbidden" });
        return;
      }
      res.locals.user = user;
      next();
    };
  /** Any signed-in account (sets res.locals.user) */
  const requireAccount = guard(() => true);
  /** The platform owner only (sets res.locals.user) */
  const requirePlatformOwner = guard((u) => u.platformOwner);

  const setSessionCookie = (
    req: Request,
    res: Response,
    user: { id: string; sessionEpoch: number },
  ): string => {
    const token = signSession(
      secret,
      { userId: user.id, epoch: user.sessionEpoch },
      now(),
    );
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      // req.secure honors X-Forwarded-Proto from a trusted proxy (cloudflared)
      secure: req.secure,
      maxAge: SESSION_TTL_MS,
      path: "/",
    });
    return token;
  };

  /** Answers 429 with the wait when `key` is over the limit; returns whether the request may go on */
  const checkLimit = (
    l: ReturnType<typeof createRateLimiter>,
    key: string,
    res: Response,
    record: boolean,
  ) => {
    const t = now();
    const wait = record
      ? l.hit(key, t)
        ? 0
        : Math.max(1, l.retryAfterSec(key, t))
      : l.blockedSec(key, t);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "rate_limited", retryAfter: wait });
      return false;
    }
    return true;
  };

  /**
   * `guestRooms` (from roomAuth.ts) lists the rooms the request is a guest of, so GET /session can say
   * "signed in", "guest of these rooms", or neither.
   */
  const register = (
    app: Express,
    extra: {
      guestRooms?: (cookieHeader: string | undefined) => string[];
      /**
       * Drops the account's open sockets except those of `keepToken` (this browser's session cookie), so "sign out
       * other devices" also ends rooms they're in right now. The kept ones belong to `newToken` from now on.
       */
      disconnectOtherSessions?: (
        userId: string,
        keepToken: string | undefined,
        newToken: string,
      ) => void;
      /** Drops the sockets of this session cookie (it logged out) */
      disconnectSession?: (userId: string, token: string) => void;
    } = {},
  ) => {
    app.get("/session", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const user = getUser(req.headers.cookie);
      res.json({
        authenticated: Boolean(user),
        authRequired,
        user,
        guestRooms:
          user || !extra.guestRooms ? [] : extra.guestRooms(req.headers.cookie),
      });
    });

    app.post("/login", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const ip = req.ip ?? "unknown";
      const key = limitKey(ip);
      const wasBlocked = limiter.retryAfterSec(key, now()) > 0;
      // Counted before checking the password, so parallel attempts can't slip through
      if (!checkLimit(limiter, key, res, true)) {
        if (!wasBlocked && authRequired) {
          recordAudit(db, { kind: "login.locked", ip }, now());
        }
        return;
      }
      if (!authRequired) {
        limiter.refund(key);
        res.status(204).end();
        return;
      }
      const username = normalizeUsername(req.body?.username);
      const user = username ? getUserByUsername(db, username) : undefined;
      // Always run scrypt, so unknown usernames take as long as wrong passwords
      const ok = await verifyPassword(
        req.body?.password,
        user?.passwordHash ?? getDummyHash(),
      );
      if (!user || !ok) {
        // The username only when it's an account's (a mistyped password in the username field isn't stored)
        recordAudit(
          db,
          { kind: "login.failed", ip, targetUserId: user?.id ?? null },
          now(),
        );
        res.status(401).json({ error: "invalid_credentials" });
        return;
      }
      // Only failures count: friends behind one address may log in as often as they like
      limiter.refund(key);
      if (user.disabled) {
        // Only said to someone who knows the password
        res.status(403).json({ error: "account_disabled" });
        return;
      }
      setSessionCookie(req, res, user);
      res.status(204).end();
    });

    /** The account routes refuse open mode (no logins) before the guard, which would let everyone through */
    const refuseOpenMode: RequestHandler = (_req, res, next) => {
      res.setHeader("Cache-Control", "no-store");
      if (!authRequired) {
        res.status(409).json({ error: "open_mode" });
        return;
      }
      next();
    };

    /**
     * Ends every other session of the account (the epoch moves on) and gives this browser a fresh cookie with the
     * new epoch, so the caller stays signed in.
     */
    const keepOnlyThisSession = (
      req: Request,
      res: Response,
      userId: string,
    ) => {
      const token = setSessionCookie(req, res, getUserById(db, userId)!);
      extra.disconnectOtherSessions?.(
        userId,
        parseCookies(req.headers.cookie)[SESSION_COOKIE],
        token,
      );
    };

    // The Account dialog: who am I, and since when
    app.get("/account", refuseOpenMode, requireAccount, (_req, res) => {
      // requireAccount just found the row
      const user = getUserById(db, (res.locals.user as Account).id)!;
      res.json({
        id: user.id,
        username: user.username,
        platformOwner: user.platformOwner,
        createdAt: user.createdAt,
      });
    });

    // Change your own password (members only: the platform owner's comes from ADMIN_PASSWORD)
    app.post(
      "/account/password",
      refuseOpenMode,
      requireAccount,
      async (req, res) => {
        const account = res.locals.user as Account;
        if (account.platformOwner) {
          res.status(409).json({ error: "platform_owner" });
          return;
        }
        const userKey = `user:${account.id}`;
        const ipKey = `ip:${limitKey(req.ip)}`;
        const t = now();
        const wait = Math.max(
          accountLimiter.blockedSec(userKey, t),
          accountLimiter.blockedSec(ipKey, t),
        );
        if (wait > 0) {
          res.setHeader("Retry-After", String(wait));
          res.status(429).json({ error: "rate_limited", retryAfter: wait });
          return;
        }
        const newPassword: unknown = req.body?.newPassword;
        if (!isValidNewPassword(newPassword)) {
          res.status(400).json({ error: "invalid_password" });
          return;
        }
        // Counted before checking the password, so parallel attempts can't slip through
        accountLimiter.hit(userKey, t);
        accountLimiter.hit(ipKey, t);
        const user = getUserById(db, account.id)!;
        // scrypt + timingSafeEqual: a constant-time check
        const ok = await verifyPassword(
          req.body?.currentPassword,
          user.passwordHash,
        );
        if (!ok) {
          recordAudit(
            db,
            {
              kind: "login.failed",
              ip: req.ip ?? "unknown",
              targetUserId: user.id,
            },
            now(),
          );
          res.status(401).json({ error: "invalid_credentials" });
          return;
        }
        // Only wrong passwords count
        accountLimiter.refund(userKey);
        accountLimiter.refund(ipKey);
        const hash = await hashPassword(newPassword);
        // Logged out, disabled, deleted or given another password while we were hashing
        if (
          getUser(req.headers.cookie)?.id !== user.id ||
          setUserPassword(db, user.id, hash) == null
        ) {
          res.status(401).json({ error: "unauthorized" });
          return;
        }
        cancelPendingPasswordResets(db, user.id);
        accountLimiter.reset(userKey);
        recordAudit(
          db,
          {
            kind: "user.passwordChanged",
            actorId: user.id,
            targetUserId: user.id,
            ip: req.ip ?? null,
          },
          now(),
        );
        keepOnlyThisSession(req, res, user.id);
        res.status(204).end();
      },
    );

    // Sign out every other device (this browser stays signed in)
    app.post(
      "/account/signOutOthers",
      refuseOpenMode,
      requireAccount,
      (req, res) => {
        const { id } = res.locals.user as Account;
        if (!bumpSessionEpoch(db, id)) {
          res.status(401).json({ error: "unauthorized" });
          return;
        }
        recordAudit(
          db,
          {
            kind: "user.signedOut",
            actorId: id,
            targetUserId: id,
            ip: req.ip ?? null,
            detail: "others",
          },
          now(),
        );
        keepOnlyThisSession(req, res, id);
        res.status(204).end();
      },
    );

    app.post("/logout", (req, res) => {
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const session = authRequired ? verifySession(secret, token, now()) : null;
      if (session) {
        // On the server too, so a copy of the cookie stops working
        endSession(db, session);
        extra.disconnectSession?.(session.userId, token);
      }
      res.clearCookie(SESSION_COOKIE, {
        httpOnly: true,
        sameSite: "lax",
        secure: req.secure,
        path: "/",
      });
      res.status(204).end();
    });

    // The invite page: is this link still good?
    app.get("/invites/:token", (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const ipKey = limitKey(req.ip);
      if (!checkLimit(inviteLimiter, ipKey, res, false)) {
        return;
      }
      const { state, expiresAt } = inviteState(db, req.params.token, now());
      if (state === "valid") {
        res.json({ valid: true, expiresAt });
        return;
      }
      if (state === "not_found") {
        inviteLimiter.hit(ipKey, now());
      }
      res
        .status(state === "not_found" ? 404 : 410)
        .json({ error: `invite_${state}` });
    });

    // Create the account for an invite and sign it in
    app.post("/invites/:token/accept", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const ipKey = limitKey(req.ip);
      if (!checkLimit(inviteLimiter, ipKey, res, false)) {
        return;
      }
      if (!authRequired) {
        res.status(409).json({ error: "open_mode" });
        return;
      }
      const username = normalizeUsername(req.body?.username);
      if (!username) {
        res.status(400).json({ error: "invalid_username" });
        return;
      }
      const password: unknown = req.body?.password;
      if (!isValidNewPassword(password)) {
        res.status(400).json({ error: "invalid_password" });
        return;
      }
      if (inviteState(db, req.params.token, now()).state === "not_found") {
        inviteLimiter.hit(ipKey, now());
        res.status(404).json({ error: "invite_not_found" });
        return;
      }
      const passwordHash = await hashPassword(password);
      // Synchronous from here: the invite is checked and used in one transaction
      const result = redeemInvite(
        db,
        req.params.token,
        { username, passwordHash },
        now(),
      );
      if (!result.ok) {
        const status =
          result.error === "username_taken"
            ? 409
            : result.error === "invite_not_found"
              ? 404
              : 410;
        res.status(status).json({ error: result.error });
        return;
      }
      recordAudit(
        db,
        { kind: "invite.used", actorId: result.user.id, ip: req.ip ?? null },
        now(),
      );
      setSessionCookie(req, res, result.user);
      res.json({
        user: {
          id: result.user.id,
          username: result.user.username,
          platformOwner: false,
        },
      });
    });
  };

  return {
    authRequired,
    getUser,
    requireAccount,
    requirePlatformOwner,
    register,
    guestKey,
  };
}

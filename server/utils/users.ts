import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PLATFORM_OWNER_ID } from "./db.ts";
import {
  hashPasswordSync,
  PASSWORD_INPUT_MAX,
  verifyPasswordSync,
} from "./passwords.ts";

/**
 * Accounts (tables `users` and `invites`, migration 5 in db.ts).
 * - The platform owner is seeded from ADMIN_USERNAME / ADMIN_PASSWORD at startup and has the fixed id "owner".
 * - Members only come from single-use invites (7 days). There's no open sign-up.
 * - `sessionEpoch` is part of every session token: bumping it (or disabling the account) logs it out everywhere.
 */

export { PLATFORM_OWNER_ID };

export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 8;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface UserRow {
  id: string;
  username: string;
  passwordHash: string;
  platformOwner: boolean;
  disabled: boolean;
  sessionEpoch: number;
  createdAt: number;
  /** This account's own room limit (0 = none), null = MAX_ROOMS_PER_USER */
  maxRooms: number | null;
}

/** What the rest of the server (and GET /session) knows about a signed-in account */
export interface Account {
  id: string;
  username: string;
  platformOwner: boolean;
}

/** A valid username (3–32 of letters, digits, _ . -), or undefined. Usernames are unique ignoring case. */
export function normalizeUsername(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const name = raw.trim();
  return USERNAME_RE.test(name) ? name : undefined;
}

/** A new password: at least 8 characters (and not absurdly long) */
export function isValidNewPassword(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    Array.from(raw).length >= PASSWORD_MIN &&
    raw.length <= PASSWORD_INPUT_MAX
  );
}

export const DEFAULT_MAX_ROOMS_PER_USER = 3;

/** MAX_ROOMS_PER_USER: a whole number ≥ 0 (0 = no limit); anything else means the default */
export function parseRoomLimit(raw: unknown): number {
  const n = Number(raw);
  return raw !== "" && Number.isSafeInteger(n) && n >= 0
    ? n
    : DEFAULT_MAX_ROOMS_PER_USER;
}

export function newUserId(): string {
  return crypto.randomBytes(12).toString("base64url");
}

const toUser = (row: Record<string, unknown>): UserRow => ({
  id: String(row.id),
  username: String(row.username),
  passwordHash: String(row.passwordHash),
  platformOwner: Boolean(row.platformOwner),
  disabled: Boolean(row.disabled),
  sessionEpoch: Number(row.sessionEpoch),
  createdAt: Number(row.createdAt),
  maxRooms: row.maxRooms == null ? null : Number(row.maxRooms),
});

/** The room limit that applies to an account: its own, else `fallback` (MAX_ROOMS_PER_USER); 0 = no limit */
export const effectiveRoomLimit = (
  user: { maxRooms?: number | null } | undefined,
  fallback: number,
): number => user?.maxRooms ?? fallback;

/** Largest per-account room limit the admin page accepts */
export const MAX_ROOMS_OVERRIDE = 1000;

/** Sets an account's own room limit (null = back to MAX_ROOMS_PER_USER). False for an unknown account. */
export function setUserMaxRooms(
  db: DatabaseSync,
  id: string,
  maxRooms: number | null,
): boolean {
  return (
    Number(
      db.prepare("UPDATE users SET maxRooms = ? WHERE id = ?").run(maxRooms, id)
        .changes,
    ) > 0
  );
}

/** Renames an account. "taken" when another account has that name (any case). */
export function renameUser(
  db: DatabaseSync,
  id: string,
  username: string,
): "ok" | "taken" | "not_found" {
  const other = getUserByUsername(db, username);
  if (other && other.id !== id) {
    return "taken";
  }
  try {
    const changes = Number(
      db.prepare("UPDATE users SET username = ? WHERE id = ?").run(username, id)
        .changes,
    );
    return changes > 0 ? "ok" : "not_found";
  } catch {
    // The UNIQUE NOCASE index, if another rename won meanwhile
    return "taken";
  }
}

export function getUserById(db: DatabaseSync, id: string): UserRow | undefined {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  return row ? toUser(row) : undefined;
}

/** Every account (without password hashes), oldest first */
export function listUsers(db: DatabaseSync): Omit<UserRow, "passwordHash">[] {
  const rows = db
    .prepare("SELECT * FROM users ORDER BY createdAt, id")
    .all() as Record<string, unknown>[];
  return rows.map((r) => {
    const { passwordHash: _hash, ...rest } = toUser(r);
    return rest;
  });
}

/** Case-insensitive */
export function getUserByUsername(
  db: DatabaseSync,
  username: string,
): UserRow | undefined {
  const row = db
    .prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
    .get(username);
  return row ? toUser(row) : undefined;
}

/** Inserts an account. Returns false when the username is taken (any case). */
export function insertUser(
  db: DatabaseSync,
  user: {
    id: string;
    username: string;
    passwordHash: string;
    platformOwner?: boolean;
  },
  now = Date.now(),
): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, passwordHash, platformOwner, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      user.id,
      user.username,
      user.passwordHash,
      user.platformOwner ? 1 : 0,
      now,
    );
  return Number(result.changes) > 0;
}

/** Logs an account out everywhere (every session token carries the old epoch) */
export function bumpSessionEpoch(db: DatabaseSync, id: string): boolean {
  return (
    Number(
      db
        .prepare(
          "UPDATE users SET sessionEpoch = sessionEpoch + 1 WHERE id = ?",
        )
        .run(id).changes,
    ) > 0
  );
}

/**
 * Sets a member's password and bumps its session epoch (every session ends; the caller re-issues its own cookie).
 * Returns the new epoch, or null for an unknown account or the platform owner (ADMIN_PASSWORD is its password).
 */
export function setUserPassword(
  db: DatabaseSync,
  id: string,
  passwordHash: string,
): number | null {
  const row = db
    .prepare(
      "UPDATE users SET passwordHash = ?, sessionEpoch = sessionEpoch + 1 WHERE id = ? AND platformOwner = 0 RETURNING sessionEpoch",
    )
    .get(passwordHash, id) as { sessionEpoch: number } | undefined;
  return row ? Number(row.sessionEpoch) : null;
}

/**
 * Disables (or re-enables) an account. Disabling also bumps the session epoch, so it stays logged out after being
 * enabled again. The platform owner can't be disabled.
 */
export function setUserDisabled(
  db: DatabaseSync,
  id: string,
  disabled: boolean,
): boolean {
  const result = db
    .prepare(
      `UPDATE users SET disabled = ?, sessionEpoch = sessionEpoch + ? WHERE id = ? AND platformOwner = 0`,
    )
    .run(disabled ? 1 : 0, disabled ? 1 : 0, id);
  return Number(result.changes) > 0;
}

export type SeedResult = "created" | "updated" | "unchanged" | "username_taken";

/**
 * Makes sure the platform owner account exists and matches the environment. ADMIN_USERNAME / ADMIN_PASSWORD are the
 * source of truth on every start: a changed password is re-hashed (and logs the owner out everywhere), a changed
 * username is applied unless a member already has it ("username_taken": the old one stays).
 */
export function seedPlatformOwner(
  db: DatabaseSync,
  opts: { username: string; password: string },
  now = Date.now(),
): SeedResult {
  const existing = getUserById(db, PLATFORM_OWNER_ID);
  if (!existing) {
    const holder = getUserByUsername(db, opts.username);
    if (holder) {
      return "username_taken";
    }
    insertUser(
      db,
      {
        id: PLATFORM_OWNER_ID,
        username: opts.username,
        passwordHash: hashPasswordSync(opts.password),
        platformOwner: true,
      },
      now,
    );
    return "created";
  }
  let result: SeedResult = "unchanged";
  if (existing.username !== opts.username) {
    const holder = getUserByUsername(db, opts.username);
    if (holder && holder.id !== PLATFORM_OWNER_ID) {
      result = "username_taken";
    } else {
      db.prepare("UPDATE users SET username = ? WHERE id = ?").run(
        opts.username,
        PLATFORM_OWNER_ID,
      );
      result = "updated";
    }
  }
  if (!verifyPasswordSync(opts.password, existing.passwordHash)) {
    db.prepare(
      "UPDATE users SET passwordHash = ?, sessionEpoch = sessionEpoch + 1 WHERE id = ?",
    ).run(hashPasswordSync(opts.password), PLATFORM_OWNER_ID);
    if (result === "unchanged") {
      result = "updated";
    }
  }
  // Always the platform owner and never disabled
  db.prepare(
    "UPDATE users SET platformOwner = 1, disabled = 0 WHERE id = ?",
  ).run(PLATFORM_OWNER_ID);
  return result;
}

// --- Invites ---

export interface InviteInfo {
  id: number;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  /** Username of the account created with it */
  usedBy: string | null;
  /** Who it's for, written by the platform owner ("for Sam") */
  note: string | null;
}

/** Invite notes: trimmed, control characters stripped, at most this long */
export const INVITE_NOTE_MAX = 60;

/** A valid invite note ("" → null), or undefined when it isn't a string */
export function normalizeInviteNote(raw: unknown): string | null | undefined {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  const note = raw
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim();
  return note ? Array.from(note).slice(0, INVITE_NOTE_MAX).join("") : null;
}

const hashToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("hex");

/** Invite tokens in URLs: 32 base64url characters */
export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

/** A new single-use invite. The token is only returned here (the database keeps its hash). */
export function createInvite(
  db: DatabaseSync,
  createdBy: string,
  now = Date.now(),
  ttlMs = INVITE_TTL_MS,
  note: string | null = null,
): { id: number; token: string; expiresAt: number } {
  const token = crypto.randomBytes(24).toString("base64url");
  const expiresAt = now + ttlMs;
  const result = db
    .prepare(
      "INSERT INTO invites (tokenHash, createdBy, createdAt, expiresAt, note) VALUES (?, ?, ?, ?, ?)",
    )
    .run(hashToken(token), createdBy, now, expiresAt, note);
  return { id: Number(result.lastInsertRowid), token, expiresAt };
}

/** Every invite, newest first (without tokens) */
export function listInvites(db: DatabaseSync): InviteInfo[] {
  const rows = db
    .prepare(
      `SELECT i.id, i.createdAt, i.expiresAt, i.usedAt, i.note, u.username AS usedBy
       FROM invites i LEFT JOIN users u ON u.id = i.usedBy ORDER BY i.createdAt DESC, i.id DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    createdAt: Number(r.createdAt),
    expiresAt: Number(r.expiresAt),
    usedAt: r.usedAt == null ? null : Number(r.usedAt),
    usedBy: r.usedBy == null ? null : String(r.usedBy),
    note: r.note == null ? null : String(r.note),
  }));
}

/** Revokes (deletes) an invite. False when unknown. */
export function deleteInvite(db: DatabaseSync, id: number): boolean {
  return (
    Number(db.prepare("DELETE FROM invites WHERE id = ?").run(id).changes) > 0
  );
}

export type InviteState = "valid" | "not_found" | "used" | "expired";

export function inviteState(
  db: DatabaseSync,
  token: unknown,
  now = Date.now(),
): { state: InviteState; expiresAt?: number } {
  if (typeof token !== "string" || !INVITE_TOKEN_RE.test(token)) {
    return { state: "not_found" };
  }
  const row = db
    .prepare("SELECT expiresAt, usedAt FROM invites WHERE tokenHash = ?")
    .get(hashToken(token)) as
    { expiresAt: number; usedAt: number | null } | undefined;
  if (!row) {
    return { state: "not_found" };
  }
  if (row.usedAt != null) {
    return { state: "used" };
  }
  if (Number(row.expiresAt) <= now) {
    return { state: "expired" };
  }
  return { state: "valid", expiresAt: Number(row.expiresAt) };
}

export type RedeemResult =
  | { ok: true; user: UserRow }
  | {
      ok: false;
      error:
        | "invite_not_found"
        | "invite_used"
        | "invite_expired"
        | "username_taken";
    };

/**
 * Creates the account for an invite, atomically: the invite is marked used and the user inserted in one transaction
 * (node:sqlite is synchronous, so two redemptions can't interleave; the second sees `usedAt` set). A taken username
 * leaves the invite unused.
 */
export function redeemInvite(
  db: DatabaseSync,
  token: string,
  user: { username: string; passwordHash: string },
  now = Date.now(),
): RedeemResult {
  const { state } = inviteState(db, token, now);
  if (state !== "valid") {
    return { ok: false, error: `invite_${state}` };
  }
  const id = newUserId();
  db.exec("BEGIN IMMEDIATE");
  try {
    const marked = Number(
      db
        .prepare(
          "UPDATE invites SET usedAt = ?, usedBy = ? WHERE tokenHash = ? AND usedAt IS NULL AND expiresAt > ?",
        )
        .run(now, id, hashToken(token), now).changes,
    );
    if (!marked) {
      db.exec("ROLLBACK");
      return { ok: false, error: "invite_used" };
    }
    if (!insertUser(db, { id, ...user }, now)) {
      db.exec("ROLLBACK");
      return { ok: false, error: "username_taken" };
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { ok: true, user: getUserById(db, id)! };
}

/**
 * The audit log (table audit_events, migration 9) for the admin page's Activity tab: who changed what, and failed
 * logins / room passwords per IP. Writes never throw (a failing log must not break the action it describes).
 *
 * Never put a password, token, invite/reset link or video URL in `detail`: it's a short fixed word or a readable
 * name (a username, a room title) at most.
 */
import type { DatabaseSync } from "node:sqlite";

export const AUDIT_KINDS = [
  // Rooms (socket room controls and the admin page)
  "room.host",
  "room.password",
  "room.kick",
  "room.deleted",
  "room.pinned",
  // "Download video" (server/videoDownload.ts), detail = the readable title
  "room.download",
  // Invites and accounts
  "invite.created",
  "invite.used",
  "invite.revoked",
  "user.disabled",
  "user.enabled",
  "user.deleted",
  "user.renamed",
  "user.roomLimit",
  "user.signedOut",
  "user.resetLink",
  "user.passwordReset",
  "user.passwordChanged",
  // Failures (per IP)
  "login.failed",
  "login.locked",
  "join.failed",
  "join.locked",
] as const;

export type AuditKind = (typeof AUDIT_KINDS)[number];

export const isAuditKind = (raw: unknown): raw is AuditKind =>
  typeof raw === "string" && (AUDIT_KINDS as readonly string[]).includes(raw);

/** Failure kinds: counted per IP in failuresByIp */
export const FAILURE_KINDS: AuditKind[] = [
  "login.failed",
  "login.locked",
  "join.failed",
  "join.locked",
];

export interface AuditInput {
  kind: AuditKind;
  /** Account id of who did it (null = the server itself, an anonymous visitor or a guest) */
  actorId?: string | null;
  /** Namespace id ("/name") */
  roomId?: string | null;
  targetUserId?: string | null;
  ip?: string | null;
  /** A short fixed word or readable name; never a secret or a URL */
  detail?: string | null;
}

/** Newest rows kept at most (on top of the retention in days) */
export const AUDIT_MAX_ROWS = 20_000;
const DETAIL_MAX = 120;

export function recordAudit(
  db: DatabaseSync,
  event: AuditInput,
  now = Date.now(),
): void {
  try {
    db.prepare(
      "INSERT INTO audit_events (at, kind, actorId, roomId, targetUserId, ip, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      now,
      event.kind,
      event.actorId ?? null,
      event.roomId ?? null,
      event.targetUserId ?? null,
      event.ip ? event.ip.slice(0, 64) : null,
      event.detail ? event.detail.slice(0, DETAIL_MAX) : null,
    );
  } catch (e) {
    console.warn("[audit] couldn't record %s:", event.kind, e);
  }
}

export interface AuditEvent {
  id: number;
  at: number;
  kind: AuditKind;
  actor: { id: string; username: string | null } | null;
  /** Without the leading slash, like room URLs */
  roomId: string | null;
  target: { id: string; username: string | null } | null;
  ip: string | null;
  detail: string | null;
}

/**
 * Newest first. `before` (an event id) pages back; `kinds` filters. Usernames are joined in (null for a deleted
 * account).
 */
export function listAudit(
  db: DatabaseSync,
  opts: { limit?: number; before?: number; kinds?: AuditKind[] } = {},
): AuditEvent[] {
  const limit = Math.min(500, Math.max(1, opts.limit ?? 100));
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.before !== undefined) {
    where.push("e.id < ?");
    params.push(opts.before);
  }
  if (opts.kinds?.length) {
    where.push(`e.kind IN (${opts.kinds.map(() => "?").join(", ")})`);
    params.push(...opts.kinds);
  }
  const rows = db
    .prepare(
      `SELECT e.*, a.username AS actorName, t.username AS targetName
       FROM audit_events e
       LEFT JOIN users a ON a.id = e.actorId
       LEFT JOIN users t ON t.id = e.targetUserId
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY e.id DESC LIMIT ?`,
    )
    .all(...params, limit) as Record<string, unknown>[];
  const str = (v: unknown) => (v == null ? null : String(v));
  return rows.map((r) => ({
    id: Number(r.id),
    at: Number(r.at),
    kind: String(r.kind) as AuditKind,
    actor: r.actorId
      ? { id: String(r.actorId), username: str(r.actorName) }
      : null,
    roomId: r.roomId ? String(r.roomId).replace(/^\//, "") : null,
    target: r.targetUserId
      ? { id: String(r.targetUserId), username: str(r.targetName) }
      : null,
    ip: str(r.ip),
    detail: str(r.detail),
  }));
}

export interface IpFailures {
  ip: string;
  /** Wrong logins + wrong room passwords */
  failures: number;
  logins: number;
  joins: number;
  /** Times it hit a lockout */
  lockouts: number;
  firstAt: number;
  lastAt: number;
  /** Locked out in the last 10 minutes (the rate limiters' window), so probably still blocked */
  lockedNow: boolean;
}

const LOCK_WINDOW_MS = 10 * 60 * 1000;

/** Failed logins and room passwords per IP since `since`, the most first */
export function failuresByIp(
  db: DatabaseSync,
  since: number,
  now = Date.now(),
): IpFailures[] {
  const rows = db
    .prepare(
      `SELECT ip,
         SUM(kind = 'login.failed') AS logins,
         SUM(kind = 'join.failed') AS joins,
         SUM(kind IN ('login.locked', 'join.locked')) AS lockouts,
         MAX(CASE WHEN kind IN ('login.locked', 'join.locked') THEN at END) AS lastLock,
         MIN(at) AS firstAt, MAX(at) AS lastAt
       FROM audit_events
       WHERE at >= ? AND ip IS NOT NULL AND kind IN ('login.failed', 'login.locked', 'join.failed', 'join.locked')
       GROUP BY ip`,
    )
    .all(since) as Record<string, unknown>[];
  return rows
    .map((r) => {
      const logins = Number(r.logins) || 0;
      const joins = Number(r.joins) || 0;
      return {
        ip: String(r.ip),
        failures: logins + joins,
        logins,
        joins,
        lockouts: Number(r.lockouts) || 0,
        firstAt: Number(r.firstAt),
        lastAt: Number(r.lastAt),
        lockedNow:
          r.lastLock != null && Number(r.lastLock) > now - LOCK_WINDOW_MS,
      };
    })
    .sort(
      (a, b) =>
        b.failures - a.failures ||
        b.lockouts - a.lockouts ||
        b.lastAt - a.lastAt,
    );
}

/** Deletes events older than `retentionDays` (0 = keep by age) and everything past the newest AUDIT_MAX_ROWS */
export function pruneAudit(
  db: DatabaseSync,
  retentionDays: number,
  now = Date.now(),
  maxRows = AUDIT_MAX_ROWS,
): number {
  let deleted = 0;
  if (retentionDays > 0) {
    deleted += Number(
      db
        .prepare("DELETE FROM audit_events WHERE at < ?")
        .run(now - retentionDays * 24 * 60 * 60 * 1000).changes,
    );
  }
  deleted += Number(
    db
      .prepare(
        `DELETE FROM audit_events WHERE id <= (
           SELECT id FROM audit_events ORDER BY id DESC LIMIT 1 OFFSET ?
         )`,
      )
      .run(maxRows).changes,
  );
  return deleted;
}

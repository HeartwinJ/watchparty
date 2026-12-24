import type { DatabaseSync } from "node:sqlite";

// Sessions that logged out before they expired. Session tokens are signed, not stored, so this is what makes a copy
// of the cookie stop working. Rows are dropped once the token would have expired anyway.

export function endSession(
  db: DatabaseSync,
  session: { sid: string; expiresAt: number },
) {
  db.prepare(
    "INSERT OR IGNORE INTO ended_sessions (sid, expiresAt) VALUES (?, ?)",
  ).run(session.sid, session.expiresAt);
}

export const isSessionEnded = (db: DatabaseSync, sid: string): boolean =>
  db.prepare("SELECT 1 FROM ended_sessions WHERE sid = ?").get(sid) !==
  undefined;

export function pruneEndedSessions(db: DatabaseSync, now = Date.now()) {
  db.prepare("DELETE FROM ended_sessions WHERE expiresAt <= ?").run(now);
}

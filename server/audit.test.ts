import { describe, expect, it, vi } from "vitest";
import { openDatabase } from "./utils/db.ts";
import {
  failuresByIp,
  isAuditKind,
  listAudit,
  pruneAudit,
  recordAudit,
} from "./audit.ts";
import { insertUser } from "./utils/users.ts";

describe("audit log", () => {
  it("records, lists newest first with usernames, and filters", () => {
    const db = openDatabase(":memory:");
    insertUser(db, { id: "u1", username: "alex", passwordHash: "h" });
    recordAudit(db, { kind: "invite.created", actorId: "u1" }, 1);
    recordAudit(
      db,
      {
        kind: "room.kick",
        actorId: "gone",
        roomId: "/den",
        targetUserId: "u1",
        ip: "1".repeat(100),
        detail: "x".repeat(500),
      },
      2,
    );
    const [kick, invite] = listAudit(db);
    expect(kick).toMatchObject({
      at: 2,
      kind: "room.kick",
      actor: { id: "gone", username: null },
      roomId: "den",
      target: { id: "u1", username: "alex" },
    });
    expect(kick.ip).toHaveLength(64);
    expect(kick.detail).toHaveLength(120);
    expect(invite).toMatchObject({
      actor: { id: "u1", username: "alex" },
      roomId: null,
      target: null,
      ip: null,
      detail: null,
    });
    expect(listAudit(db, { kinds: ["invite.created"] })).toHaveLength(1);
    expect(listAudit(db, { before: kick.id })).toEqual([invite]);
    expect(listAudit(db, { limit: 0 })).toHaveLength(1);
    expect(isAuditKind("room.kick")).toBe(true);
    expect(isAuditKind("nope")).toBe(false);
    expect(isAuditKind(3)).toBe(false);
  });

  it("never throws when writing fails", () => {
    const db = openDatabase(":memory:");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.close();
    expect(() => recordAudit(db, { kind: "login.failed" })).not.toThrow();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("counts failures per IP and whether it's locked now", () => {
    const db = openDatabase(":memory:");
    const now = 100 * 60_000;
    recordAudit(db, { kind: "login.failed", ip: "a" }, now - 1000);
    recordAudit(db, { kind: "login.locked", ip: "a" }, now - 1000);
    recordAudit(db, { kind: "join.failed", ip: "b" }, now - 2000);
    recordAudit(db, { kind: "join.failed", ip: "b" }, now - 3000);
    recordAudit(db, { kind: "join.locked", ip: "b" }, now - 20 * 60_000);
    recordAudit(db, { kind: "login.failed", ip: "old" }, 0);
    recordAudit(db, { kind: "login.failed" }, now);
    recordAudit(db, { kind: "invite.used", ip: "a" }, now);
    expect(failuresByIp(db, 1, now)).toEqual([
      {
        ip: "b",
        failures: 2,
        logins: 0,
        joins: 2,
        lockouts: 1,
        firstAt: now - 20 * 60_000,
        lastAt: now - 2000,
        lockedNow: false,
      },
      {
        ip: "a",
        failures: 1,
        logins: 1,
        joins: 0,
        lockouts: 1,
        firstAt: now - 1000,
        lastAt: now - 1000,
        lockedNow: true,
      },
    ]);
  });

  it("prunes by age and keeps at most the newest rows", () => {
    const db = openDatabase(":memory:");
    const day = 24 * 60 * 60 * 1000;
    for (let i = 0; i < 5; i++) {
      recordAudit(db, { kind: "login.failed" }, i * day);
    }
    expect(pruneAudit(db, 0, 4 * day, 10)).toBe(0);
    expect(pruneAudit(db, 2, 4 * day, 10)).toBe(2);
    expect(listAudit(db).map((e) => e.at)).toEqual([4 * day, 3 * day, 2 * day]);
    expect(pruneAudit(db, 0, 4 * day, 1)).toBe(2);
    expect(listAudit(db).map((e) => e.at)).toEqual([4 * day]);
  });
});

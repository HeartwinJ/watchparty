import { describe, expect, it } from "vitest";
import { openDatabase } from "./db.ts";
import { verifyPasswordSync } from "./passwords.ts";
import {
  DEFAULT_MAX_ROOMS_PER_USER,
  bumpSessionEpoch,
  createInvite,
  deleteInvite,
  getUserById,
  getUserByUsername,
  insertUser,
  inviteState,
  isValidNewPassword,
  listInvites,
  listUsers,
  normalizeUsername,
  parseRoomLimit,
  redeemInvite,
  seedPlatformOwner,
  setUserDisabled,
} from "./users.ts";

describe("validation", () => {
  it("usernames: 3–32 of letters, digits, _ . -", () => {
    expect(normalizeUsername("  sam.s_1-x ")).toBe("sam.s_1-x");
    expect(normalizeUsername("abc")).toBe("abc");
    expect(normalizeUsername("x".repeat(32))).toBe("x".repeat(32));
    for (const bad of ["ab", "x".repeat(33), "a b", "a@b", "ünï", 3, null]) {
      expect(normalizeUsername(bad)).toBeUndefined();
    }
  });

  it("passwords: at least 8 characters", () => {
    expect(isValidNewPassword("12345678")).toBe(true);
    expect(isValidNewPassword("1234567")).toBe(false);
    expect(isValidNewPassword("x".repeat(1001))).toBe(false);
    expect(isValidNewPassword(12345678)).toBe(false);
  });

  it("parses the room limit", () => {
    expect(parseRoomLimit("5")).toBe(5);
    expect(parseRoomLimit(0)).toBe(0);
    for (const bad of ["", "-1", "1.5", "lots", undefined]) {
      expect(parseRoomLimit(bad)).toBe(DEFAULT_MAX_ROOMS_PER_USER);
    }
  });
});

describe("users", () => {
  it("stores accounts with case-insensitive unique usernames", () => {
    const db = openDatabase(":memory:");
    expect(
      insertUser(db, { id: "u1", username: "Sam", passwordHash: "h" }, 5),
    ).toBe(true);
    expect(
      insertUser(db, { id: "u2", username: "sam", passwordHash: "h" }),
    ).toBe(false);
    expect(getUserByUsername(db, "SAM")).toEqual({
      id: "u1",
      username: "Sam",
      passwordHash: "h",
      platformOwner: false,
      disabled: false,
      sessionEpoch: 0,
      createdAt: 5,
      maxRooms: null,
    });
    expect(getUserById(db, "nope")).toBeUndefined();
    expect(listUsers(db)).toEqual([
      {
        id: "u1",
        username: "Sam",
        platformOwner: false,
        disabled: false,
        sessionEpoch: 0,
        createdAt: 5,
        maxRooms: null,
      },
    ]);
  });

  it("bumps epochs and disables members (never the platform owner)", () => {
    const db = openDatabase(":memory:");
    insertUser(db, { id: "u1", username: "sam", passwordHash: "h" });
    seedPlatformOwner(db, { username: "admin", password: "pw" });
    expect(bumpSessionEpoch(db, "u1")).toBe(true);
    expect(bumpSessionEpoch(db, "ghost")).toBe(false);
    expect(getUserById(db, "u1")!.sessionEpoch).toBe(1);
    expect(setUserDisabled(db, "u1", true)).toBe(true);
    expect(getUserById(db, "u1")).toMatchObject({
      disabled: true,
      sessionEpoch: 2,
    });
    expect(setUserDisabled(db, "u1", false)).toBe(true);
    expect(getUserById(db, "u1")).toMatchObject({
      disabled: false,
      sessionEpoch: 2,
    });
    expect(setUserDisabled(db, "owner", true)).toBe(false);
  });
});

describe("seedPlatformOwner", () => {
  it("creates the owner once, then follows the environment", () => {
    const db = openDatabase(":memory:");
    expect(seedPlatformOwner(db, { username: "admin", password: "one" })).toBe(
      "created",
    );
    const first = getUserById(db, "owner")!;
    expect(first).toMatchObject({ username: "admin", platformOwner: true });
    expect(seedPlatformOwner(db, { username: "admin", password: "one" })).toBe(
      "unchanged",
    );
    // A new password is re-hashed and logs the owner out everywhere
    expect(seedPlatformOwner(db, { username: "admin", password: "two" })).toBe(
      "updated",
    );
    const second = getUserById(db, "owner")!;
    expect(verifyPasswordSync("two", second.passwordHash)).toBe(true);
    expect(second.sessionEpoch).toBe(first.sessionEpoch + 1);
    // Renamed
    expect(seedPlatformOwner(db, { username: "boss", password: "two" })).toBe(
      "updated",
    );
    expect(getUserById(db, "owner")!.username).toBe("boss");
    // Same name in another case is fine
    expect(seedPlatformOwner(db, { username: "Boss", password: "two" })).toBe(
      "updated",
    );
  });

  it("doesn't take a member's username", () => {
    const db = openDatabase(":memory:");
    insertUser(db, { id: "u1", username: "sam", passwordHash: "h" });
    expect(seedPlatformOwner(db, { username: "SAM", password: "pw" })).toBe(
      "username_taken",
    );
    expect(getUserById(db, "owner")).toBeUndefined();
    seedPlatformOwner(db, { username: "admin", password: "pw" });
    expect(seedPlatformOwner(db, { username: "sam", password: "pw" })).toBe(
      "username_taken",
    );
    expect(getUserById(db, "owner")!.username).toBe("admin");
  });
});

describe("invites", () => {
  it("are single use, expire and can be revoked", () => {
    const db = openDatabase(":memory:");
    const a = createInvite(db, "owner", 1000, 500);
    expect(inviteState(db, a.token, 1000)).toEqual({
      state: "valid",
      expiresAt: 1500,
    });
    expect(inviteState(db, a.token, 1500)).toEqual({ state: "expired" });
    expect(
      redeemInvite(db, a.token, { username: "x1x", passwordHash: "h" }, 1500),
    ).toEqual({
      ok: false,
      error: "invite_expired",
    });
    expect(inviteState(db, "nope", 0)).toEqual({ state: "not_found" });
    expect(inviteState(db, undefined, 0)).toEqual({ state: "not_found" });

    const b = createInvite(db, "owner", 2000);
    const ok = redeemInvite(
      db,
      b.token,
      { username: "sam", passwordHash: "h" },
      2001,
    );
    expect(ok).toMatchObject({ ok: true, user: { username: "sam" } });
    expect(
      redeemInvite(db, b.token, { username: "kim", passwordHash: "h" }, 2002),
    ).toEqual({ ok: false, error: "invite_used" });
    expect(inviteState(db, b.token, 2002)).toEqual({ state: "used" });

    // A taken username leaves the invite unused
    const c = createInvite(db, "owner", 3000);
    expect(
      redeemInvite(db, c.token, { username: "SAM", passwordHash: "h" }, 3001),
    ).toEqual({ ok: false, error: "username_taken" });
    expect(inviteState(db, c.token, 3001).state).toBe("valid");

    expect(listInvites(db).map((i) => [i.id, i.usedBy])).toEqual([
      [c.id, null],
      [b.id, "sam"],
      [a.id, null],
    ]);
    expect(deleteInvite(db, c.id)).toBe(true);
    expect(deleteInvite(db, c.id)).toBe(false);
    expect(inviteState(db, c.token, 3001).state).toBe("not_found");
  });

  it("a redemption that loses the race to mark the invite is refused", () => {
    const db = openDatabase(":memory:");
    const inv = createInvite(db, "owner", 1000);
    // Someone used it between the check and the update (simulated by marking it in the same tick)
    const prepare = db.prepare.bind(db);
    let first = true;
    (db as any).prepare = (sql: string) => {
      if (first && sql.startsWith("UPDATE invites")) {
        first = false;
        prepare("UPDATE invites SET usedAt = 1").run();
      }
      return prepare(sql);
    };
    expect(
      redeemInvite(db, inv.token, { username: "sam", passwordHash: "h" }, 1001),
    ).toEqual({ ok: false, error: "invite_used" });
    expect(getUserByUsername(db, "sam")).toBeUndefined();
  });

  it("rolls back when the database fails", () => {
    const db = openDatabase(":memory:");
    const inv = createInvite(db, "owner", 1000);
    const prepare = db.prepare.bind(db);
    (db as any).prepare = (sql: string) => {
      if (sql.startsWith("INSERT OR IGNORE INTO users")) {
        throw new Error("disk full");
      }
      return prepare(sql);
    };
    expect(() =>
      redeemInvite(db, inv.token, { username: "sam", passwordHash: "h" }, 1001),
    ).toThrow("disk full");
    (db as any).prepare = prepare;
    expect(inviteState(db, inv.token, 1001).state).toBe("valid");
  });
});

describe("admin account edits", () => {
  it("renames, sets per-account limits and normalizes invite notes", async () => {
    const {
      renameUser,
      setUserMaxRooms,
      effectiveRoomLimit,
      normalizeInviteNote,
    } = await import("./users.ts");
    const db = openDatabase(":memory:");
    insertUser(db, { id: "u1", username: "alex", passwordHash: "h" });
    insertUser(db, { id: "u2", username: "blake", passwordHash: "h" });
    expect(renameUser(db, "u1", "Blake")).toBe("taken");
    expect(renameUser(db, "u1", "ALEX")).toBe("ok");
    expect(renameUser(db, "nope", "casey")).toBe("not_found");
    expect(getUserById(db, "u1")!.username).toBe("ALEX");
    expect(setUserMaxRooms(db, "u1", 7)).toBe(true);
    expect(setUserMaxRooms(db, "nope", 7)).toBe(false);
    expect(effectiveRoomLimit(getUserById(db, "u1"), 3)).toBe(7);
    expect(effectiveRoomLimit(getUserById(db, "u2"), 3)).toBe(3);
    expect(effectiveRoomLimit(undefined, 3)).toBe(3);
    expect(normalizeInviteNote(undefined)).toBeNull();
    expect(normalizeInviteNote("   ")).toBeNull();
    expect(normalizeInviteNote(4)).toBeUndefined();
    expect(normalizeInviteNote("a\u0007b")).toBe("ab");
    expect(normalizeInviteNote("é".repeat(80))).toBe("é".repeat(60));
  });
});

// A cookie from before the account was disabled, deleted, signed out or given another password: refused everywhere.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listAudit } from "./audit.ts";
import { createPasswordReset } from "./utils/passwordResets.ts";
import * as passwords from "./utils/passwords.ts";
import { getUserById, getUserByUsername } from "./utils/users.ts";
import {
  MEMBER_PASSWORD,
  startApp,
  stopApps,
  type Browser,
  type Reply,
  type TestApp,
} from "./test/harness.ts";

/** Lets a test do something while a new password is being hashed */
const hashing = vi.hoisted(() => ({
  during: null as null | (() => Promise<void>),
}));
vi.mock("./utils/passwords.ts", async (orig) => {
  const real = await orig<typeof passwords>();
  return {
    ...real,
    hashPassword: async (password: string) => {
      const hash = await real.hashPassword(password);
      await hashing.during?.();
      return hash;
    },
  };
});

const NEW_PASSWORD = "brand-new-password";
type Member = Browser & { userId: string };

let app: TestApp;
let owner: Browser;
let sam: Member;
let roomId: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  owner = await app.owner();
  sam = await app.member("sam");
  roomId = await app.createRoom(owner);
  hashing.during = null;
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** A copy of someone's cookies, as another device or a thief would have */
const copyOf = (browser: Browser) => {
  const copy = app.browser();
  browser.cookies.forEach((v, k) => copy.cookies.set(k, v));
  return copy;
};
const changePassword = (b: Browser) =>
  b.post("/account/password", {
    currentPassword: MEMBER_PASSWORD,
    newPassword: NEW_PASSWORD,
  });

async function expectRefused(browser: Browser) {
  expect((await browser.get("/session")).json.authenticated).toBe(false);
  expect((await browser.get("/rooms/mine")).status).toBe(401);
  expect((await browser.post("/createRoom")).status).toBe(401);
  expect((await browser.get("/generateName")).status).toBe(401);
  for (const nsp of ["/", roomId]) {
    await expect(app.connect(browser, nsp)).rejects.toThrow("unauthorized");
  }
}

const endings: [string, () => Promise<unknown>][] = [
  [
    "disabled",
    () => owner.patch(`/admin/users/${sam.userId}`, { disabled: true }),
  ],
  // Even if only the column changed: the epoch isn't the only thing checked
  [
    "disabled in the database",
    async () =>
      app.db
        .prepare("UPDATE users SET disabled = 1 WHERE id = ?")
        .run(sam.userId),
  ],
  ["deleted", () => owner.delete(`/admin/users/${sam.userId}`)],
  ["signed out", () => owner.post(`/admin/users/${sam.userId}/signout`)],
  [
    "given a new password by a reset link",
    () =>
      app
        .browser()
        .post(
          `/passwordReset/${createPasswordReset(app.db, sam.userId).token}`,
          {
            password: NEW_PASSWORD,
          },
        ),
  ],
  ["given a new password elsewhere", async () => changePassword(copyOf(sam))],
  [
    "signed out elsewhere",
    async () => copyOf(sam).post("/account/signOutOthers"),
  ],
  ["logged out", async () => copyOf(sam).post("/logout")],
];

it.each(endings)("an old cookie of an account that was %s", async (_n, end) => {
  const old = copyOf(sam);
  expect((await old.get("/session")).json.authenticated).toBe(true);
  await end();
  await expectRefused(old);
});

describe("rooms someone has open when the admin page", () => {
  it.each<[string, () => Promise<Reply>]>([
    [
      "logs them out everywhere",
      () => owner.post(`/admin/users/${sam.userId}/signout`),
    ],
    [
      "disables them",
      () => owner.patch(`/admin/users/${sam.userId}`, { disabled: true }),
    ],
    ["deletes them", () => owner.delete(`/admin/users/${sam.userId}`)],
  ])(
    "%s lose them at once, on every device and in every room",
    async (_n, end) => {
      const room2 = await app.createRoom(owner);
      const phone = await app.signIn("sam");
      const gone = [
        await app.connect(sam, roomId),
        await app.connect(phone, roomId),
        await app.connect(phone, room2),
      ];
      const guest = await app.connect(await app.guest(roomId), roomId);
      const kim = await app.connect(await app.member("kim"), roomId);
      const reasons: string[] = [];
      gone.forEach((p) =>
        p.socket.on("disconnect", (why) => reasons.push(why)),
      );

      expect((await end()).status).toBeLessThan(300);
      await app.settle();
      expect(gone.map((p) => p.socket.connected)).toEqual([
        false,
        false,
        false,
      ]);
      // For good: the page doesn't try again by itself
      expect(reasons).toEqual(Array(3).fill("io server disconnect"));
      expect([guest, kim].map((p) => p.socket.connected)).toEqual([true, true]);
      expect(kim.last("roster").map((u: User) => u.id)).toEqual([
        guest.clientId,
        kim.clientId,
      ]);
      expect(app.room(room2).roster).toEqual([]);
    },
  );
});

it("enabling an account again doesn't revive its old cookies", async () => {
  const old = copyOf(sam);
  await owner.patch(`/admin/users/${sam.userId}`, { disabled: true });
  await owner.patch(`/admin/users/${sam.userId}`, { disabled: false });
  await expectRefused(old);
  await app.signIn("sam");
});

it("a cookie can't be changed into another account's or a newer one", async () => {
  const other = await app.member("kim");
  const [v, , epoch, ...rest] = sam.cookies.get("wp_session")!.split(".");
  for (const forged of [
    [v, "owner", epoch, ...rest],
    [v, other.userId, epoch, ...rest],
    [v, sam.userId, Number(epoch) + 1, ...rest],
  ]) {
    const browser = app.browser();
    browser.cookies.set("wp_session", forged.join("."));
    expect((await browser.get("/session")).json.authenticated).toBe(false);
  }
});

describe("while the new password is being hashed", () => {
  it.each(endings.filter(([name]) => name !== "deleted"))(
    "the change is refused when the account is %s",
    async (name, end) => {
      const before = getUserById(app.db, sam.userId)!.passwordHash;
      hashing.during = async () => {
        hashing.during = null;
        await end();
      };
      const r = await changePassword(sam);
      expect(r.status).toBe(401);
      expect(r.json).toEqual({ error: "unauthorized" });
      expect(r.headers.getSetCookie()).toEqual([]);
      if (!name.includes("new password")) {
        expect(getUserById(app.db, sam.userId)!.passwordHash).toBe(before);
        expect(listAudit(app.db, { kinds: ["user.passwordChanged"] })).toEqual(
          [],
        );
      }
    },
  );

  it("an invite that is revoked meanwhile makes no account", async () => {
    const { id, token } = (await owner.post("/admin/invites")).json;
    hashing.during = async () => {
      await owner.delete(`/admin/invites/${id}`);
    };
    const r = await app.browser().post(`/invites/${token}/accept`, {
      username: "kim",
      password: MEMBER_PASSWORD,
    });
    expect(r.status).toBe(404);
    expect(r.headers.getSetCookie()).toEqual([]);
    expect(getUserByUsername(app.db, "kim")).toBeUndefined();
  });
});

describe("links", () => {
  it("an invite can't ask for more than a member account", async () => {
    const { token } = (await owner.post("/admin/invites")).json;
    const browser = app.browser();
    const r = await browser.post(`/invites/${token}/accept`, {
      username: "kim",
      password: MEMBER_PASSWORD,
      platformOwner: true,
      id: "owner",
      maxRooms: 1000,
    });
    expect(r.json.user.platformOwner).toBe(false);
    expect(getUserByUsername(app.db, "kim")).toMatchObject({
      platformOwner: false,
      maxRooms: null,
    });
    expect((await browser.get("/admin/users")).status).toBe(403);
  });

  it("a reset link used twice at the same time works once", async () => {
    const { token } = createPasswordReset(app.db, sam.userId);
    const replies = await Promise.all(
      ["first-password", "second-password"].map((password) =>
        app.browser().post(`/passwordReset/${token}`, { password }),
      ),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 404]);
    await app.signIn(
      "sam",
      replies[0].status === 200 ? "first-password" : "second-password",
    );
  });

  it("a reset link doesn't enable a disabled account, and dies with a deleted one", async () => {
    const { token } = createPasswordReset(app.db, sam.userId);
    await owner.patch(`/admin/users/${sam.userId}`, { disabled: true });
    await app
      .browser()
      .post(`/passwordReset/${token}`, { password: NEW_PASSWORD });
    const login = await app
      .browser()
      .post("/login", { username: "sam", password: NEW_PASSWORD });
    expect(login.json).toEqual({ error: "account_disabled" });
    const again = createPasswordReset(app.db, sam.userId);
    await owner.delete(`/admin/users/${sam.userId}`);
    expect(
      (await app.browser().get(`/passwordReset/${again.token}`)).status,
    ).toBe(404);
  });
});

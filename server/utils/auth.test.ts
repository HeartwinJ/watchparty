import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authConfigProblems, createAuth } from "./auth.ts";
import { listAudit } from "../audit.ts";
import { createPasswordReset, passwordResetState } from "./passwordResets.ts";
import { openDatabase } from "./db.ts";
import { pruneEndedSessions } from "./endedSessions.ts";
import { createAdminRouter } from "./adminRoutes.ts";
import {
  bumpSessionEpoch,
  createInvite,
  getUserByUsername,
  setUserDisabled,
} from "./users.ts";

const ADMIN = { username: "Admin", password: "admin-password" };

async function startApp(
  opts: {
    adminPassword?: string;
    loginMax?: number;
    now?: () => number;
    guestRooms?: (cookie: string | undefined) => string[];
    disconnectOtherSessions?: (
      userId: string,
      keep: string | undefined,
    ) => void;
    disconnectSession?: (userId: string, token: string) => void;
  } = {},
) {
  const db = openDatabase(":memory:");
  const auth = createAuth({
    db,
    adminUsername: ADMIN.username,
    adminPassword: opts.adminPassword ?? ADMIN.password,
    sessionSecret: "s",
    loginMax: opts.loginMax,
    now: opts.now,
  });
  const app = express();
  app.set("trust proxy", "loopback");
  app.use(express.json());
  auth.register(app, {
    guestRooms: opts.guestRooms,
    disconnectOtherSessions: opts.disconnectOtherSessions,
    disconnectSession: opts.disconnectSession,
  });
  app.use(
    createAdminRouter({
      db,
      requirePlatformOwner: auth.requirePlatformOwner,
      authRequired: auth.authRequired,
      now: opts.now,
    }),
  );
  app.get("/protected", auth.requireAccount, (_req, res) => {
    res.json({ user: res.locals.user });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  servers.push(server);
  const post = (path: string, body: unknown, cookie?: string) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const get = (path: string, cookie?: string) =>
    fetch(base + path, { headers: cookie ? { cookie } : {} });
  const login = async (username: string, password: unknown) => {
    const resp = await post("/login", { username, password });
    const cookie = (resp.headers.get("set-cookie") ?? "").split(";")[0];
    return { resp, cookie };
  };
  return { db, auth, base, post, get, login };
}

const servers: http.Server[] = [];
afterEach(() => {
  servers.splice(0).forEach((s) => s.close());
});

describe("login and sessions", () => {
  it("reports session state and protects routes", async () => {
    const t = await startApp();
    expect(await (await t.get("/session")).json()).toEqual({
      authenticated: false,
      authRequired: true,
      user: null,
      guestRooms: [],
    });
    const resp = await t.get("/protected");
    expect(resp.status).toBe(401);
    expect(await resp.json()).toEqual({ error: "unauthorized" });
  });

  it("lists guest rooms for visitors without an account", async () => {
    const t = await startApp({ guestRooms: () => ["movie-night"] });
    expect((await (await t.get("/session")).json()).guestRooms).toEqual([
      "movie-night",
    ]);
  });

  it("logs the platform owner in (username in any case), sets an httpOnly cookie and logs out", async () => {
    const t = await startApp();
    const { resp, cookie } = await t.login("admin", ADMIN.password);
    expect(resp.status).toBe(204);
    const setCookie = resp.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^wp_session=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    // Plain http, so not Secure
    expect(setCookie).not.toMatch(/Secure/i);
    expect(await (await t.get("/session", cookie)).json()).toEqual({
      authenticated: true,
      authRequired: true,
      user: { id: "owner", username: "Admin", platformOwner: true },
      guestRooms: [],
    });
    expect((await t.get("/protected", cookie)).status).toBe(200);

    const out = await t.post("/logout", {}, cookie);
    expect(out.status).toBe(204);
    expect(out.headers.get("set-cookie")).toMatch(/^wp_session=;/);
  });

  it("refuses wrong passwords and unknown users alike, then rate limits", async () => {
    const t = await startApp({ loginMax: 4 });
    for (const [u, p] of [
      ["admin", "wrong-password"],
      ["nobody", ADMIN.password],
      ["a", ADMIN.password],
      ["admin", 42],
    ] as const) {
      const { resp } = await t.login(u, p);
      expect(resp.status).toBe(401);
      expect(await resp.json()).toEqual({ error: "invalid_credentials" });
    }
    const { resp } = await t.login("admin", ADMIN.password);
    expect(resp.status).toBe(429);
    const body = await resp.json();
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(resp.headers.get("retry-after")).toBe(String(body.retryAfter));
  });

  it("bumping the session epoch or disabling an account logs it out everywhere", async () => {
    const t = await startApp();
    const { cookie } = await t.login("admin", ADMIN.password);
    expect((await t.get("/protected", cookie)).status).toBe(200);
    bumpSessionEpoch(t.db, "owner");
    expect((await t.get("/protected", cookie)).status).toBe(401);

    // A member: disabled accounts can't use old sessions or log in again
    const { token } = createInvite(t.db, "owner");
    const accepted = await t.post(`/invites/${token}/accept`, {
      username: "sam",
      password: "sam-password",
    });
    const samCookie = (accepted.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await t.get("/protected", samCookie)).status).toBe(200);
    const sam = getUserByUsername(t.db, "sam")!;
    expect(setUserDisabled(t.db, sam.id, true)).toBe(true);
    expect((await t.get("/protected", samCookie)).status).toBe(401);
    const again = await t.login("sam", "sam-password");
    expect(again.resp.status).toBe(403);
    expect(await again.resp.json()).toEqual({ error: "account_disabled" });
    // Re-enabled: the old session stays dead (the epoch moved), a new login works
    setUserDisabled(t.db, sam.id, false);
    expect((await t.get("/protected", samCookie)).status).toBe(401);
    const fresh = await t.login("SAM", "sam-password");
    expect(fresh.resp.status).toBe(204);
    expect(await (await t.get("/protected", fresh.cookie)).json()).toEqual({
      user: { id: sam.id, username: "sam", platformOwner: false },
    });
  });

  it("platform-owner routes refuse members", async () => {
    const t = await startApp();
    const { token } = createInvite(t.db, "owner");
    const accepted = await t.post(`/invites/${token}/accept`, {
      username: "sam",
      password: "sam-password",
    });
    const samCookie = (accepted.headers.get("set-cookie") ?? "").split(";")[0];
    const resp = await t.get("/admin/invites", samCookie);
    expect(resp.status).toBe(403);
    expect(await resp.json()).toEqual({ error: "forbidden" });
    expect((await t.get("/admin/invites")).status).toBe(401);
  });
});

describe("invites", () => {
  it("the platform owner creates, lists and revokes single-use invite links", async () => {
    let now = 1_000_000;
    const t = await startApp({ now: () => now });
    const { cookie } = await t.login("admin", ADMIN.password);
    const created = await t.post("/admin/invites", {}, cookie);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const invite = await created.json();
    expect(invite.token).toMatch(/^[\w-]{32}$/);
    expect(invite.url).toBe(`${t.base}/invite/${invite.token}`);
    expect(invite.expiresAt).toBe(now + 7 * 24 * 60 * 60 * 1000);

    const listed = await (await t.get("/admin/invites", cookie)).json();
    expect(listed).toEqual([
      {
        id: invite.id,
        createdAt: now,
        expiresAt: invite.expiresAt,
        usedAt: null,
        usedBy: null,
        note: null,
      },
    ]);
    // Tokens are never listed
    expect(JSON.stringify(listed)).not.toContain(invite.token);

    expect(
      (
        await fetch(`${t.base}/admin/invites/${invite.id}`, {
          method: "DELETE",
          headers: { cookie },
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await fetch(`${t.base}/admin/invites/${invite.id}`, {
          method: "DELETE",
          headers: { cookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${t.base}/admin/invites/x`, {
          method: "DELETE",
          headers: { cookie },
        })
      ).status,
    ).toBe(400);
    // A revoked invite doesn't work
    expect((await t.get(`/invites/${invite.token}`)).status).toBe(404);
  });

  it("an invitee picks a username and password and is signed in; the link then counts as used", async () => {
    const t = await startApp();
    const { token, expiresAt } = createInvite(t.db, "owner");
    expect(await (await t.get(`/invites/${token}`)).json()).toEqual({
      valid: true,
      expiresAt,
    });
    const resp = await t.post(`/invites/${token}/accept`, {
      username: " Sam.Smith ",
      password: "long-enough",
    });
    expect(resp.status).toBe(200);
    const body = await resp.json();
    expect(body.user).toMatchObject({
      username: "Sam.Smith",
      platformOwner: false,
    });
    const cookie = (resp.headers.get("set-cookie") ?? "").split(";")[0];
    expect((await (await t.get("/session", cookie)).json()).user).toEqual(
      body.user,
    );

    const used = await t.get(`/invites/${token}`);
    expect(used.status).toBe(410);
    expect(await used.json()).toEqual({ error: "invite_used" });
    const again = await t.post(`/invites/${token}/accept`, {
      username: "other",
      password: "long-enough",
    });
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual({ error: "invite_used" });

    const { cookie: owner } = await t.login("admin", ADMIN.password);
    const [entry] = await (await t.get("/admin/invites", owner)).json();
    expect(entry.usedBy).toBe("Sam.Smith");
    expect(entry.usedAt).toEqual(expect.any(Number));
  });

  it("validates usernames and passwords, and refuses taken usernames (any case) without using the invite", async () => {
    const t = await startApp();
    const { token } = createInvite(t.db, "owner");
    const accept = (username: unknown, password: unknown) =>
      t.post(`/invites/${token}/accept`, { username, password });
    for (const bad of ["ab", "x".repeat(33), "has space", "émile", 5]) {
      const r = await accept(bad, "long-enough");
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "invalid_username" });
    }
    for (const bad of ["short", "", null, "x".repeat(1001)]) {
      const r = await accept("sam", bad);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "invalid_password" });
    }
    const taken = await accept("ADMIN", "long-enough");
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "username_taken" });
    expect((await t.get(`/invites/${token}`)).status).toBe(200);
    expect((await accept("sam", "long-enough")).status).toBe(200);
  });

  it("expired and unknown invites are refused (unknown ones count against the IP)", async () => {
    let now = 1_000_000;
    const t = await startApp({ now: () => now });
    const { token } = createInvite(t.db, "owner", now);
    now += 7 * 24 * 60 * 60 * 1000;
    const expired = await t.get(`/invites/${token}`);
    expect(expired.status).toBe(410);
    expect(await expired.json()).toEqual({ error: "invite_expired" });
    const acc = await t.post(`/invites/${token}/accept`, {
      username: "sam",
      password: "long-enough",
    });
    expect(acc.status).toBe(410);
    expect(await acc.json()).toEqual({ error: "invite_expired" });

    const unknown = "A".repeat(32);
    expect((await t.get(`/invites/${unknown}`)).status).toBe(404);
    expect((await t.get(`/invites/short`)).status).toBe(404);
    const notFound = await t.post(`/invites/${unknown}/accept`, {
      username: "sam",
      password: "long-enough",
    });
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "invite_not_found" });
    for (let i = 0; i < 20; i++) {
      await t.get(`/invites/${unknown}`);
    }
    const limited = await t.get(`/invites/${unknown}`);
    expect(limited.status).toBe(429);
    expect(
      (
        await t.post(`/invites/${unknown}/accept`, {
          username: "sam",
          password: "long-enough",
        })
      ).status,
    ).toBe(429);
  });

  it("can only be used once, even by two requests at the same time", async () => {
    const t = await startApp();
    const { token } = createInvite(t.db, "owner");
    const results = await Promise.all(
      ["first", "second", "third"].map((username) =>
        t.post(`/invites/${token}/accept`, {
          username,
          password: "long-enough",
        }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 410, 410]);
    const users = t.db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE platformOwner = 0")
      .get() as { n: number };
    expect(Number(users.n)).toBe(1);
  });
});

describe("account settings", () => {
  /** A signed-in member "sam" (password sam-password); returns its cookie */
  async function sam(t: Awaited<ReturnType<typeof startApp>>) {
    const { token } = createInvite(t.db, "owner");
    const accepted = await t.post(`/invites/${token}/accept`, {
      username: "sam",
      password: "sam-password",
    });
    return (accepted.headers.get("set-cookie") ?? "").split(";")[0];
  }
  const cookieOf = (resp: Response) =>
    (resp.headers.get("set-cookie") ?? "").split(";")[0];

  it("shows your own account", async () => {
    let t0 = 5_000;
    const t = await startApp({ now: () => t0 });
    const cookie = await sam(t);
    const resp = await t.get("/account", cookie);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("cache-control")).toBe("no-store");
    expect(await resp.json()).toEqual({
      id: getUserByUsername(t.db, "sam")!.id,
      username: "sam",
      platformOwner: false,
      createdAt: 5_000,
    });
    t0 += 1;
    const { cookie: ownerCookie } = await t.login("admin", ADMIN.password);
    expect(
      (await (await t.get("/account", ownerCookie)).json()).platformOwner,
    ).toBe(true);
  });

  it("changes the password: other sessions end, this browser stays signed in", async () => {
    const disconnects: [string, string | undefined][] = [];
    const t = await startApp({
      disconnectOtherSessions: (id, keep) => disconnects.push([id, keep]),
    });
    const cookie = await sam(t);
    const other = (await t.login("sam", "sam-password")).cookie;
    const resp = await t.post(
      "/account/password",
      { currentPassword: "sam-password", newPassword: "brand-new-pw" },
      cookie,
    );
    expect(resp.status).toBe(204);
    const fresh = cookieOf(resp);
    expect(fresh).toMatch(/^wp_session=v2\./);
    expect((await t.get("/protected", fresh)).status).toBe(200);
    expect((await t.get("/protected", cookie)).status).toBe(401);
    expect((await t.get("/protected", other)).status).toBe(401);
    const id = getUserByUsername(t.db, "sam")!.id;
    expect(disconnects).toEqual([[id, cookie.slice("wp_session=".length)]]);
    expect(
      listAudit(t.db, { kinds: ["user.passwordChanged"] }).map((e) => [
        e.actor?.id,
        e.target?.id,
      ]),
    ).toEqual([[id, id]]);
    // Only the new password logs in
    expect((await t.login("sam", "sam-password")).resp.status).toBe(401);
    expect((await t.login("sam", "brand-new-pw")).resp.status).toBe(204);
  });

  it("cancels the account's unused reset links when it changes its password", async () => {
    const t = await startApp();
    const cookie = await sam(t);
    const id = getUserByUsername(t.db, "sam")!.id;
    const { token } = createPasswordReset(t.db, id);
    expect(passwordResetState(t.db, token).state).toBe("valid");
    const resp = await t.post(
      "/account/password",
      { currentPassword: "sam-password", newPassword: "brand-new-pw" },
      cookie,
    );
    expect(resp.status).toBe(204);
    expect(passwordResetState(t.db, token).state).toBe("not_found");
  });

  it("refuses a wrong current password or a short new one, and rate limits failures per account and per IP", async () => {
    const t = await startApp({ loginMax: 3 });
    const cookie = await sam(t);
    const short = await t.post(
      "/account/password",
      { currentPassword: "sam-password", newPassword: "short" },
      cookie,
    );
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({ error: "invalid_password" });
    for (const currentPassword of ["nope-nope", 42, undefined]) {
      const resp = await t.post(
        "/account/password",
        { currentPassword, newPassword: "brand-new-pw" },
        cookie,
      );
      expect(resp.status).toBe(401);
      expect(await resp.json()).toEqual({ error: "invalid_credentials" });
    }
    // Each one counts as a failed password for the account in the activity log
    expect(listAudit(t.db, { kinds: ["login.failed"] })).toHaveLength(3);
    // Still signed in (a wrong password isn't a dead session)
    expect((await t.get("/protected", cookie)).status).toBe(200);
    const blocked = await t.post(
      "/account/password",
      { currentPassword: "sam-password", newPassword: "brand-new-pw" },
      cookie,
    );
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(body.error).toBe("rate_limited");
    expect(blocked.headers.get("retry-after")).toBe(String(body.retryAfter));
    // The IP is blocked too, also for another account on it
    const { token } = createInvite(t.db, "owner");
    const kim = cookieOf(
      await t.post(`/invites/${token}/accept`, {
        username: "kim",
        password: "kim-password",
      }),
    );
    expect(
      (
        await t.post(
          "/account/password",
          { currentPassword: "kim-password", newPassword: "brand-new-pw" },
          kim,
        )
      ).status,
    ).toBe(429);
  });

  it("the window passes, and the account limit holds from another IP", async () => {
    let t0 = 1_000_000;
    const t = await startApp({ loginMax: 2, now: () => t0 });
    const cookie = await sam(t);
    for (let i = 0; i < 2; i++) {
      await t.post(
        "/account/password",
        { currentPassword: "wrong-one", newPassword: "brand-new-pw" },
        cookie,
      );
    }
    const ok = { currentPassword: "sam-password", newPassword: "brand-new-pw" };
    expect((await t.post("/account/password", ok, cookie)).status).toBe(429);
    t0 += 11 * 60 * 1000;
    // The session cookie was issued at the old time, still valid for 30 days
    expect((await t.post("/account/password", ok, cookie)).status).toBe(204);
  });

  it("the platform owner's password comes from ADMIN_PASSWORD", async () => {
    const t = await startApp();
    const { cookie } = await t.login("admin", ADMIN.password);
    const resp = await t.post(
      "/account/password",
      { currentPassword: ADMIN.password, newPassword: "brand-new-pw" },
      cookie,
    );
    expect(resp.status).toBe(409);
    expect(await resp.json()).toEqual({ error: "platform_owner" });
    expect((await t.login("admin", ADMIN.password)).resp.status).toBe(204);
  });

  it("signs out every other device and keeps this one", async () => {
    const disconnects: string[] = [];
    const t = await startApp({
      disconnectOtherSessions: (id) => disconnects.push(id),
    });
    const { cookie } = await t.login("admin", ADMIN.password);
    const other = (await t.login("admin", ADMIN.password)).cookie;
    const resp = await t.post("/account/signOutOthers", {}, cookie);
    expect(resp.status).toBe(204);
    const fresh = cookieOf(resp);
    expect((await t.get("/protected", fresh)).status).toBe(200);
    expect((await t.get("/protected", other)).status).toBe(401);
    expect((await t.get("/protected", cookie)).status).toBe(401);
    expect(disconnects).toEqual(["owner"]);
    expect(
      listAudit(t.db, { kinds: ["user.signedOut"] }).map((e) => e.detail),
    ).toEqual(["others"]);
    // The password itself didn't change
    expect((await t.login("admin", ADMIN.password)).resp.status).toBe(204);
  });

  it("needs an account: anonymous visitors and guests get 401", async () => {
    const t = await startApp({ guestRooms: () => ["movie-night"] });
    expect((await t.get("/account")).status).toBe(401);
    expect(
      (
        await t.post("/account/password", {
          currentPassword: "x",
          newPassword: "brand-new-pw",
        })
      ).status,
    ).toBe(401);
    expect((await t.post("/account/signOutOthers", {})).status).toBe(401);
  });

  it("is refused in open mode (no logins)", async () => {
    const t = await startApp({ adminPassword: "" });
    for (const resp of [
      await t.get("/account"),
      await t.post("/account/password", {
        currentPassword: "x",
        newPassword: "brand-new-pw",
      }),
      await t.post("/account/signOutOthers", {}),
    ]) {
      expect(resp.status).toBe(409);
      expect(await resp.json()).toEqual({ error: "open_mode" });
    }
  });
});

describe("open mode (no ADMIN_PASSWORD)", () => {
  it("treats everyone as the platform owner and has no invites", async () => {
    const t = await startApp({ adminPassword: "" });
    expect(await (await t.get("/session")).json()).toEqual({
      authenticated: true,
      authRequired: false,
      user: { id: "owner", username: "Admin", platformOwner: true },
      guestRooms: [],
    });
    expect((await t.get("/protected")).status).toBe(200);
    expect((await t.post("/login", {})).status).toBe(204);
    const created = await t.post("/admin/invites", {});
    expect(created.status).toBe(409);
    expect(await created.json()).toEqual({ error: "open_mode" });
    const { token } = createInvite(t.db, "owner");
    expect(
      (
        await t.post(`/invites/${token}/accept`, {
          username: "sam",
          password: "long-enough",
        })
      ).status,
    ).toBe(409);
    // No account was seeded
    expect(getUserByUsername(t.db, "Admin")).toBeUndefined();
  });
});

describe("seeding the platform owner", () => {
  it("warns when ADMIN_USERNAME belongs to a member", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = openDatabase(":memory:");
    db.prepare(
      "INSERT INTO users (id, username, passwordHash, createdAt) VALUES ('m1', 'admin', 'x', 0)",
    ).run();
    createAuth({
      db,
      adminUsername: "Admin",
      adminPassword: "pw-pw-pw-pw",
      sessionSecret: "",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("already belongs to a member"),
      "Admin",
    );
    warn.mockRestore();
  });
});

describe("authConfigProblems", () => {
  it("refuses a leftover APP_PASSWORD without ADMIN_PASSWORD", () => {
    expect(authConfigProblems({ APP_PASSWORD: "old" }).errors).toEqual([
      expect.stringContaining("APP_PASSWORD is no longer used"),
    ]);
  });

  it("warns about open mode, a missing session secret and a leftover APP_PASSWORD", () => {
    expect(authConfigProblems({})).toEqual({
      errors: [],
      warnings: [expect.stringContaining("authentication is DISABLED")],
    });
    expect(
      authConfigProblems({
        ADMIN_USERNAME: "admin",
        ADMIN_PASSWORD: "pw",
        APP_PASSWORD: "old",
      }),
    ).toEqual({
      errors: [],
      warnings: [
        expect.stringContaining("can be removed"),
        expect.stringContaining("SESSION_SECRET is not set"),
      ],
    });
    expect(
      authConfigProblems({
        ADMIN_USERNAME: "admin",
        ADMIN_PASSWORD: "pw",
        SESSION_SECRET: "s",
      }),
    ).toEqual({ errors: [], warnings: [] });
  });

  it("refuses an invalid ADMIN_USERNAME", () => {
    expect(
      authConfigProblems({
        ADMIN_USERNAME: "a b",
        ADMIN_PASSWORD: "pw",
        SESSION_SECRET: "s",
      }).errors,
    ).toEqual([expect.stringContaining("ADMIN_USERNAME")]);
  });
});

describe("logging out and login limits", () => {
  it("ends that session on the server, not the account's others", async () => {
    const disconnectSession = vi.fn();
    const t = await startApp({ disconnectSession });
    const a = await t.login("admin", ADMIN.password);
    const b = await t.login("admin", ADMIN.password);
    await t.post("/logout", {}, a.cookie);
    expect((await t.get("/protected", a.cookie)).status).toBe(401);
    expect((await t.get("/protected", b.cookie)).status).toBe(200);
    expect(disconnectSession.mock.calls).toEqual([
      ["owner", decodeURIComponent(a.cookie.split("=")[1])],
    ]);
    // Twice, or without a session, is fine
    expect((await t.post("/logout", {}, a.cookie)).status).toBe(204);
    expect((await t.post("/logout", {})).status).toBe(204);
  });

  it("forgets ended sessions once they'd have expired", async () => {
    const t = await startApp();
    const { cookie } = await t.login("admin", ADMIN.password);
    await t.post("/logout", {}, cookie);
    const count = () =>
      Number(t.db.prepare("SELECT COUNT(*) AS n FROM ended_sessions").get()!.n);
    pruneEndedSessions(t.db);
    expect(count()).toBe(1);
    pruneEndedSessions(t.db, Date.now() + 40 * 24 * 60 * 60 * 1000);
    expect(count()).toBe(0);
  });

  it("only failed logins count towards the lockout", async () => {
    const t = await startApp({ loginMax: 2 });
    for (let i = 0; i < 4; i++) {
      expect((await t.login("admin", ADMIN.password)).resp.status).toBe(204);
    }
    expect((await t.login("admin", "wrong")).resp.status).toBe(401);
    expect((await t.login("admin", ADMIN.password)).resp.status).toBe(204);
    // A success doesn't clear earlier failures
    expect((await t.login("admin", "wrong")).resp.status).toBe(401);
    expect((await t.login("admin", "wrong")).resp.status).toBe(429);
  });

  it("logs a lockout once, however often they go on trying", async () => {
    let now = Date.now();
    const t = await startApp({ loginMax: 2, now: () => now });
    const locked = () =>
      Number(
        t.db
          .prepare(
            "SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'login.locked'",
          )
          .get()!.n,
      );
    const fail = async (times: number) => {
      const statuses = [];
      for (let i = 0; i < times; i++) {
        statuses.push((await t.login("admin", "wrong")).resp.status);
      }
      return statuses;
    };
    expect(await fail(5)).toEqual([401, 401, 429, 429, 429]);
    expect(locked()).toBe(1);
    // The next lockout is a new line
    now += 24 * 60 * 60 * 1000;
    expect(await fail(4)).toEqual([401, 401, 429, 429]);
    expect(locked()).toBe(2);
  });

  it("counts a whole IPv6 /64 as one address", async () => {
    const t = await startApp({ loginMax: 2 });
    const statuses = [];
    for (const ip of ["2001:db8::1", "2001:db8::2", "2001:db8::3"]) {
      const r = await fetch(t.base + "/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
        body: JSON.stringify({ username: "admin", password: "nope" }),
      });
      statuses.push(r.status);
    }
    expect(statuses).toEqual([401, 401, 429]);
  });
});

// The admin page's API (utils/adminRoutes.ts, `manage`) on the real app (createApp), signed in as the seeded platform
// owner: users, rooms, usage, and the public password-reset routes behind the reset links.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import defaultConfig from "./config.ts";
import { createApp, type AppConfig } from "./app.ts";
import { getRoom, openDatabase } from "./utils/db.ts";
import { getUserById, insertUser } from "./utils/users.ts";
import { Room } from "./room.ts";
import { hashPasswordSync } from "./utils/passwords.ts";
import { usageFor } from "./usage.ts";
import { listTasteSwipes, recordTasteSwipe } from "./taste.ts";
import {
  listSeriesProgress,
  recordSeriesProgress,
} from "./utils/seriesProgress.ts";

let buildDir: string;
/** $DATA_DIR for the overview's storage numbers (the database itself is in memory) */
let dataDir: string;
let ctx: ReturnType<typeof createApp> | undefined;
let base = "";
/** The platform owner's session cookie (start() logs in) */
let owner = "";
const clients: ClientSocket[] = [];

beforeEach(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-build-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-data-"));
  fs.writeFileSync(path.join(buildDir, "index.html"), "<!doctype html>SPA");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  clients.splice(0).forEach((c) => c.disconnect());
  if (ctx) {
    for (const room of ctx.rooms.values()) {
      room.destroy();
    }
    ctx.server.closeAllConnections();
    await new Promise<void>((r) => ctx!.io.close(() => r()));
    try {
      ctx.db.close();
    } catch {
      // already closed
    }
  }
  ctx = undefined;
  Room.onDeleted = null;
  Room.nextEpisodeResolver = null;
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function login(username: string, password: string) {
  const resp = await fetch(base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(resp.status).toBe(204);
  return resp.headers.getSetCookie()[0].split(";")[0];
}

async function start(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = {
    ...defaultConfig,
    SPONSORBLOCK_URL: "off",
    INTRODB_URL: "off",
    THEINTRODB_URL: "off",
    ANISKIP_URL: "off",
    APP_PASSWORD: "",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "hunter22",
    MAX_ROOMS_PER_USER: 3,
    SESSION_SECRET: "s".repeat(32),
    AIOSTREAMS_MANIFEST_URL: "",
    NODE_ENV: "test",
    BUILD_DIRECTORY: buildDir,
    DATA_DIR: dataDir,
    ...overrides,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  owner = await login("admin", "hunter22");
  return ctx;
}

async function call(
  method: string,
  p: string,
  opts: { body?: unknown; cookie?: string | null } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  // The platform owner by default, `cookie: null` for nobody
  const cookie = opts.cookie === undefined ? owner : opts.cookie;
  if (cookie) {
    headers.Cookie = cookie;
  }
  const resp = await fetch(base + p, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await resp.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: resp.status, json, headers: resp.headers };
}

/** A member account (password: "<username>-password") */
function addUser(id: string, username: string) {
  insertUser(
    ctx!.db,
    { id, username, passwordHash: hashPasswordSync(username + "-password") },
    1000,
  );
}

async function createRoom() {
  const r = await call("POST", "/createRoom");
  return r.json.name as string;
}

/** Joins as the platform owner, or whoever `cookie` belongs to */
async function joinRoom(roomId: string, cookie = owner) {
  const socket = connect(`${base}${roomId}`, {
    transports: ["websocket"],
    query: { clientId: randomUUID(), roomId: roomId.slice(1) },
    auth: { sessionId: randomUUID() + randomUUID() },
    extraHeaders: { Cookie: cookie },
    forceNew: true,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  return socket;
}

/** Until the server handled everything the sockets sent so far */
const settle = () =>
  Promise.all(
    clients
      .filter((c) => c.connected)
      .map(
        (c) =>
          new Promise<void>((resolve) => {
            c.once("REC:host", () => resolve());
            c.once("disconnect", () => resolve());
            c.emit("CMD:askHost");
          }),
      ),
  );

describe("access", () => {
  it("needs the platform owner's session", async () => {
    await start();
    addUser("u1", "alex");
    const member = await login("alex", "alex-password");
    for (const [method, p] of [
      ["GET", "/admin/users"],
      ["PATCH", "/admin/users/u1"],
      ["DELETE", "/admin/users/u1"],
      ["POST", "/admin/users/u1/reset"],
      ["GET", "/admin/rooms"],
      ["GET", "/admin/overview"],
      ["DELETE", "/admin/rooms/x"],
      ["POST", "/admin/rooms/x/host"],
      ["GET", "/admin/usage"],
      ["GET", "/admin/usage/room/x"],
      ["GET", "/admin/usage/user/x"],
    ]) {
      expect((await call(method, p, { cookie: null })).status, p).toBe(401);
      expect((await call(method, p, { cookie: member })).status, p).toBe(403);
    }
    const r = await call("GET", "/admin/users");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    // The /admin page itself is the SPA for everyone (the client decides what to show)
    const page = await fetch(base + "/admin");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("SPA");
  });
});

describe("overview", () => {
  it("counts accounts, rooms, people now, invites and the last 7 days", async () => {
    await start({ GHOST_SPECTATE: "true" });
    addUser("u1", "alex");
    const empty = await call("GET", "/admin/overview");
    expect(empty.json).toEqual({
      accounts: 2,
      accountsOnline: 0,
      peopleNow: 0,
      rooms: 0,
      liveRooms: 0,
      watchHours7d: 0,
      watchHoursPrev7d: 0,
      pendingInvites: 0,
      roomLimit: 3,
      ghostSpectate: true,
      dbBytes: 0,
      lastBackupAt: null,
      maxIdleDays: 60,
    });
    await call("POST", "/admin/invites");
    const used = await call("POST", "/admin/invites");
    await call("POST", `/invites/${used.json.token}/accept`, {
      body: { username: "sam", password: "sam-password" },
      cookie: null,
    });
    const busy = await createRoom();
    await createRoom();
    const socket = await joinRoom(busy);
    socket.emit("CMD:host", "https://x.example/a/film.mp4");
    await settle();
    const r = await call("GET", "/admin/overview");
    expect(r.json).toMatchObject({
      accounts: 3,
      accountsOnline: 1,
      peopleNow: 1,
      rooms: 2,
      liveRooms: 1,
      pendingInvites: 1,
    });
  });

  it("has no room limit or ghost spectate when they're off", async () => {
    await start({ MAX_ROOMS_PER_USER: 0, GHOST_SPECTATE: "" });
    const r = await call("GET", "/admin/overview");
    expect(r.json).toMatchObject({ roomLimit: null, ghostSpectate: false });
  });

  it("reports the database size and the newest backup", async () => {
    await start();
    fs.writeFileSync(path.join(dataDir, "watchparty.db"), Buffer.alloc(3000));
    fs.writeFileSync(path.join(dataDir, "watchparty.db-wal"), Buffer.alloc(72));
    fs.mkdirSync(path.join(dataDir, "backups"));
    for (const [name, at] of [
      ["watchparty-20261210-030000.db", 1_700_000_000_000],
      ["watchparty-20261211-030000.db", 1_700_086_400_000],
      // The sidecar's unfinished copy isn't a backup
      [".watchparty-20261212-030000.db.partial", 1_700_172_800_000],
    ] as const) {
      const file = path.join(dataDir, "backups", name);
      fs.writeFileSync(file, "x");
      fs.utimesSync(file, at / 1000, at / 1000);
    }
    const r = await call("GET", "/admin/overview");
    expect(r.json).toMatchObject({
      dbBytes: 3072,
      lastBackupAt: 1_700_086_400_000,
    });
  });
});

describe("users", () => {
  it("lists accounts with rooms hosted and last seen", async () => {
    await start();
    addUser("u1", "alex");
    await createRoom();
    usageFor(ctx!.db).join("/elsewhere", { id: "s", data: { userId: "u1" } });
    const r = await call("GET", "/admin/users");
    expect(r.json).toEqual([
      expect.objectContaining({
        id: "u1",
        username: "alex",
        platformOwner: false,
        disabled: false,
        createdAt: 1000,
        roomsHosted: 0,
        online: true,
        lastSeen: expect.any(Number),
      }),
      expect.objectContaining({
        id: "owner",
        platformOwner: true,
        roomsHosted: 1,
        lastSeen: null,
        online: false,
      }),
    ]);
    usageFor(ctx!.db).leave("s");
    const after = await call("GET", "/admin/users");
    expect(after.json[0]).toMatchObject({ online: false });
    expect(after.json[0].lastSeen).toEqual(expect.any(Number));
    expect(JSON.stringify(after.json)).not.toContain("passwordHash");
  });

  it("disables and enables accounts, disconnecting their sockets", async () => {
    await start();
    addUser("u1", "alex");
    const roomId = await createRoom();
    const cookie = await login("alex", "alex-password");
    const socket = await joinRoom(roomId, cookie);
    const mine = await joinRoom(roomId);
    const disconnected = new Promise((r) => socket.once("disconnect", r));
    const r = await call("PATCH", "/admin/users/u1", {
      body: { disabled: true },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: "u1", disabled: true });
    await disconnected;
    expect(mine.connected).toBe(true);
    await expect(joinRoom(roomId, cookie)).rejects.toThrow("unauthorized");
    const epoch = getUserById(ctx!.db, "u1")!.sessionEpoch;
    expect(epoch).toBe(1);
    const back = await call("PATCH", "/admin/users/u1", {
      body: { disabled: false },
    });
    expect(back.json.disabled).toBe(false);
  });

  it("validates and protects the platform owner", async () => {
    await start();
    expect(
      (await call("PATCH", "/admin/users/u1", { body: { disabled: "yes" } }))
        .status,
    ).toBe(400);
    expect(
      (
        await call("PATCH", "/admin/users/bad%20id", {
          body: { disabled: true },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call("PATCH", "/admin/users/nobody", { body: { disabled: true } }))
        .status,
    ).toBe(404);
    const self = await call("PATCH", "/admin/users/owner", {
      body: { disabled: true },
    });
    expect(self.status).toBe(409);
    expect(self.json).toEqual({ error: "platform_owner" });
    expect((await call("DELETE", "/admin/users/owner")).status).toBe(409);
    expect((await call("DELETE", "/admin/users/nobody")).status).toBe(404);
    expect((await call("DELETE", "/admin/users/a%20b")).status).toBe(400);
    expect((await call("POST", "/admin/users/owner/reset")).status).toBe(409);
    expect((await call("POST", "/admin/users/nobody/reset")).status).toBe(404);
    expect((await call("POST", "/admin/users/a%20b/reset")).status).toBe(400);
  });

  it("deletes an account and moves its rooms to the platform owner", async () => {
    await start();
    addUser("u1", "alex");
    const loaded = await createRoom();
    const stored = await createRoom();
    ctx!.rooms.get(loaded)!.hostUserId = "u1";
    ctx!.rooms.get(loaded)!.saveRoom();
    ctx!.db
      .prepare("UPDATE rooms SET hostUserId = 'u1' WHERE roomId = ?")
      .run(stored);
    ctx!.rooms.get(stored)!.destroy();
    ctx!.rooms.delete(stored);
    await call("POST", "/admin/users/u1/reset");
    recordTasteSwipe(ctx!.db, "u1", {
      itemId: "tt1",
      type: "movie",
      vote: "yes",
      genres: ["Drama"],
    });
    recordSeriesProgress(ctx!.db, ["u1"], {
      meta: {
        source: "aiostreams",
        type: "series",
        id: "tt1:1:1",
        imdbId: "tt1",
        season: 1,
        episode: 1,
        title: "Show",
        episodeTitle: null,
        poster: null,
        bingeGroup: null,
      },
      url: "https://aio.example.com/x",
      title: "Show",
      poster: null,
      position: 100,
      duration: null,
      finished: false,
    });
    const r = await call("DELETE", "/admin/users/u1");
    expect(r.json).toEqual({ roomsMoved: 2 });
    // Their Pick together taste goes with them
    expect(listTasteSwipes(ctx!.db, "u1")).toEqual([]);
    // And their series progress
    expect(listSeriesProgress(ctx!.db, "u1")).toEqual([]);
    expect(getUserById(ctx!.db, "u1")).toBeUndefined();
    expect(ctx!.rooms.get(loaded)!.hostUserId).toBe("owner");
    expect(getRoom(ctx!.db, stored)!.hostUserId).toBe("owner");
    expect(
      ctx!.db.prepare("SELECT COUNT(*) AS n FROM password_resets").get(),
    ).toEqual({ n: 0 });
  });

  it("deleting an account disconnects its sockets, in every room", async () => {
    await start();
    addUser("u1", "alex");
    const cookie = await login("alex", "alex-password");
    const sockets = [
      await joinRoom(await createRoom(), cookie),
      await joinRoom(await createRoom(), cookie),
    ];
    const gone = sockets.map(
      (s) => new Promise((resolve) => s.once("disconnect", resolve)),
    );
    expect((await call("DELETE", "/admin/users/u1")).status).toBe(200);
    await Promise.all(gone);
  });

  it("answers 500 when deleting fails", async () => {
    await start();
    addUser("u1", "alex");
    ctx!.db.exec("DROP TABLE password_resets");
    const r = await call("DELETE", "/admin/users/u1");
    expect(r.status).toBe(500);
    expect(getUserById(ctx!.db, "u1")).toBeDefined();
  });
});

describe("password reset links", () => {
  it("makes a single-use link that sets the password and logs out everywhere", async () => {
    await start();
    addUser("u1", "alex");
    const made = await call("POST", "/admin/users/u1/reset");
    expect(made.json.url).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/reset\/[\w-]{32}$/,
    );
    const token = made.json.url.split("/").pop();
    const info = await call("GET", `/passwordReset/${token}`);
    expect(info.json).toMatchObject({ state: "valid", username: "alex" });

    const short = await call("POST", `/passwordReset/${token}`, {
      body: { password: "short" },
    });
    expect(short.status).toBe(400);
    const ok = await call("POST", `/passwordReset/${token}`, {
      body: { password: "a much better password" },
    });
    expect(ok.json).toEqual({ ok: true });
    const user = getUserById(ctx!.db, "u1")!;
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    expect(user.sessionEpoch).toBe(1);

    const again = await call("POST", `/passwordReset/${token}`, {
      body: { password: "another password" },
    });
    expect(again.status).toBe(404);
    expect((await call("GET", `/passwordReset/${token}`)).json).toEqual({
      state: "used",
    });
  });
});

describe("rooms", () => {
  it("lists rooms with their host, people now and videos played", async () => {
    await start();
    const busy = await createRoom();
    const quiet = await createRoom();
    const socket = await joinRoom(busy);
    socket.emit("CMD:name", "Alex");
    socket.emit("CMD:host", "https://x.example/a/film.mp4");
    await settle();
    const r = await call("GET", "/admin/rooms");
    expect(r.json).toEqual([
      expect.objectContaining({
        roomId: busy.slice(1),
        title: "",
        hostUserId: "owner",
        hostUsername: "admin",
        peopleNow: 1,
        people: ["Alex"],
        videosPlayed: 1,
        createdAt: expect.any(Number),
        lastUpdateTime: expect.any(Number),
        nowPlaying: { title: "film.mp4", episode: null },
        playing: true,
      }),
      expect.objectContaining({
        roomId: quiet.slice(1),
        peopleNow: 0,
        people: [],
        videosPlayed: 0,
        nowPlaying: null,
        playing: false,
      }),
    ]);
    // Never the URL
    expect(JSON.stringify(r.json)).not.toContain("x.example");
    socket.emit("CMD:pause");
    await settle();
    const paused = await call("GET", "/admin/rooms");
    expect(paused.json[0]).toMatchObject({
      nowPlaying: { title: "film.mp4" },
      playing: false,
    });
  });

  it("deletes a room and keeps its usage", async () => {
    await start();
    const roomId = await createRoom();
    const socket = await joinRoom(roomId);
    const deleted = new Promise((r) => socket.once("REC:roomDeleted", r));
    expect((await call("DELETE", `/admin/rooms${roomId}`)).status).toBe(204);
    await deleted;
    expect(getRoom(ctx!.db, roomId)).toBeUndefined();
    expect((await call("DELETE", `/admin/rooms${roomId}`)).status).toBe(404);
    expect((await call("DELETE", "/admin/rooms/a%20b")).status).toBe(400);
    const usage = await call("GET", "/admin/usage?range=all");
    expect(usage.json.rows).toEqual([
      expect.objectContaining({
        roomId: roomId.slice(1),
        deleted: true,
        sessions: 1,
      }),
    ]);
  });

  it("answers 500 when the room can't be deleted", async () => {
    await start();
    const roomId = await createRoom();
    vi.spyOn(ctx!.rooms.get(roomId)!, "deleteRoom").mockReturnValue(false);
    expect((await call("DELETE", `/admin/rooms${roomId}`)).status).toBe(500);
  });

  it("transfers the host within the room limit unless forced", async () => {
    await start();
    addUser("u1", "alex");
    addUser("u2", "sam");
    ctx!.db.prepare("UPDATE users SET disabled = 1 WHERE id = 'u2'").run();
    const rooms: string[] = [];
    for (let i = 0; i < 4; i++) {
      rooms.push(await createRoom());
    }
    const host = (roomId: string, body: unknown) =>
      call("POST", `/admin/rooms${roomId}/host`, { body });
    // People in the room see the new host right away
    const watcher = await joinRoom(rooms[0]);
    await settle();
    const hostInfo = new Promise((r) => watcher.once("REC:roomHost", r));
    const access = new Promise((r) => watcher.once("REC:roomAccess", r));
    for (const roomId of rooms.slice(0, 3)) {
      expect((await host(roomId, { userId: "u1" })).json).toEqual({
        hostUserId: "u1",
      });
    }
    expect(getRoom(ctx!.db, rooms[0])!.hostUserId).toBe("u1");
    expect(await hostInfo).toEqual({ isHost: false, canControl: true });
    expect(await access).toMatchObject({ enabled: true });
    // Same host again is fine
    expect((await host(rooms[0], { userId: "u1" })).status).toBe(200);
    const limit = await host(rooms[3], { userId: "u1" });
    expect(limit.status).toBe(409);
    expect(limit.json).toEqual({ error: "room_limit", limit: 3 });
    expect((await host(rooms[3], { userId: "u1", force: true })).status).toBe(
      200,
    );
    expect(ctx!.rooms.get(rooms[3])!.hostUserId).toBe("u1");
    // The platform owner has no limit
    expect((await host(rooms[3], { userId: "owner" })).status).toBe(200);

    expect((await host(rooms[0], { userId: "u2" })).json).toEqual({
      error: "user_disabled",
    });
    expect((await host(rooms[0], { userId: "nobody" })).status).toBe(404);
    expect((await host("/nowhere", { userId: "u1" })).status).toBe(404);
    expect((await host(rooms[0], { userId: 5 })).status).toBe(400);
    expect((await host(rooms[0], { userId: "u1", force: "y" })).status).toBe(
      400,
    );
  });
});

describe("usage", () => {
  it("reports per room and per user, with details", async () => {
    await start();
    addUser("u1", "alex");
    const roomId = await createRoom();
    const socket = await joinRoom(roomId, await login("alex", "alex-password"));
    socket.emit("CMD:host", "https://x.example/a/film.mp4");
    await settle();

    const byRoom = await call("GET", "/admin/usage");
    expect(byRoom.json).toMatchObject({
      range: "7d",
      by: "room",
      rows: [{ roomId: roomId.slice(1), sessions: 1, videosPlayed: 1 }],
    });
    const byUser = await call("GET", "/admin/usage?by=user&range=30d");
    expect(byUser.json).toMatchObject({ range: "30d", by: "user" });
    expect(byUser.json.rows).toMatchObject([
      { userId: "u1", sessions: 1, videosPlayed: 1 },
    ]);

    const room = await call("GET", `/admin/usage/room${roomId}?range=7d`);
    expect(room.json).toMatchObject({
      range: "7d",
      roomId: roomId.slice(1),
      title: "",
      deleted: false,
      topTitles: [{ title: "film.mp4", plays: 1 }],
    });
    expect(room.json.days).toHaveLength(7);
    const user = await call("GET", "/admin/usage/user/u1?range=all");
    expect(user.json).toMatchObject({
      userId: "u1",
      username: "alex",
      deleted: false,
      topTitles: [{ title: "film.mp4", plays: 1 }],
    });
    const anon = await call("GET", "/admin/usage/user/anonymous");
    expect(anon.json).toMatchObject({ userId: null, deleted: false });
    const gone = await call("GET", "/admin/usage/user/removed");
    expect(gone.json).toMatchObject({ username: null, deleted: true });
  });

  it("validates the range and grouping", async () => {
    await start();
    expect((await call("GET", "/admin/usage?range=1y")).status).toBe(400);
    expect((await call("GET", "/admin/usage?by=day")).status).toBe(400);
    expect((await call("GET", "/admin/usage/room/x?range=1y")).status).toBe(
      400,
    );
    expect((await call("GET", "/admin/usage/room/a%20b")).status).toBe(400);
    expect((await call("GET", "/admin/usage/user/u?range=1y")).status).toBe(
      400,
    );
  });

  it("prunes old usage and closes sessions at shutdown", async () => {
    await start();
    const roomId = await createRoom();
    await joinRoom(roomId);
    await settle();
    ctx!.db
      .prepare(
        "INSERT INTO usage_plays (roomId, title, startedAt) VALUES ('/x', 'Old', 1)",
      )
      .run();
    ctx!.pruneUsageData(30);
    ctx!.pruneUsageData(0);
    expect(
      ctx!.db.prepare("SELECT COUNT(*) AS n FROM usage_plays").get(),
    ).toEqual({ n: 0 });
    const db = ctx!.db;
    const tracker = usageFor(db);
    const closeAll = vi.spyOn(tracker, "closeAll");
    expect(tracker.present(roomId)).toHaveLength(1);
    ctx!.saveAndClose();
    expect(closeAll).toHaveBeenCalled();
    expect(tracker.present(roomId)).toHaveLength(0);
    expect(() => db.prepare("SELECT 1").get()).toThrow();
  });

  it("logs a failed prune", async () => {
    await start();
    ctx!.db.exec("DROP TABLE usage_plays");
    ctx!.pruneUsageData(30);
    expect(console.warn).toHaveBeenCalledWith(
      "[pruneUsage] failed:",
      expect.anything(),
    );
  });
});

describe("invites with a note and expiry", () => {
  it("stores the note, honours the expiry and logs both", async () => {
    await start();
    const made = await call("POST", "/admin/invites", {
      body: { note: "  for Sam‮ ", expiresInDays: 2 },
    });
    expect(made.status).toBe(200);
    const list = await call("GET", "/admin/invites");
    expect(list.json[0]).toMatchObject({ note: "for Sam" });
    expect(list.json[0].expiresAt - list.json[0].createdAt).toBe(
      2 * 24 * 60 * 60 * 1000,
    );
    for (const body of [
      { expiresInDays: 0 },
      { expiresInDays: 31 },
      { expiresInDays: 1.5 },
      { note: 5 },
    ]) {
      expect((await call("POST", "/admin/invites", { body })).status).toBe(400);
    }
    await call("DELETE", `/admin/invites/${list.json[0].id}`);
    const activity = await call("GET", "/admin/activity");
    expect(activity.json.events.map((e: any) => [e.kind, e.detail])).toEqual([
      ["invite.revoked", "for Sam"],
      ["invite.created", "for Sam"],
    ]);
    expect(activity.json.events[0].actor).toEqual({
      id: "owner",
      username: "admin",
    });
  });
});

describe("account management", () => {
  it("renames, sets a room limit and signs out, all logged", async () => {
    await start();
    addUser("u1", "alex");
    addUser("u2", "blake");
    const renamed = await call("PATCH", "/admin/users/u1", {
      body: { username: "alexis" },
    });
    expect(renamed.json).toMatchObject({ username: "alexis", roomLimit: 3 });
    expect(
      (await call("PATCH", "/admin/users/u1", { body: { username: "BLAKE" } }))
        .json,
    ).toEqual({ error: "username_taken" });
    // Same name again is a no-op
    expect(
      (await call("PATCH", "/admin/users/u1", { body: { username: "alexis" } }))
        .status,
    ).toBe(200);
    const unlimited = await call("PATCH", "/admin/users/u1", {
      body: { maxRooms: 0 },
    });
    expect(unlimited.json).toMatchObject({ maxRooms: 0, roomLimit: null });
    const five = await call("PATCH", "/admin/users/u1", {
      body: { maxRooms: 5 },
    });
    expect(five.json).toMatchObject({ maxRooms: 5, roomLimit: 5 });
    const back = await call("PATCH", "/admin/users/u1", {
      body: { maxRooms: null },
    });
    expect(back.json).toMatchObject({ maxRooms: null, roomLimit: 3 });
    for (const body of [
      {},
      { maxRooms: -1 },
      { maxRooms: 1001 },
      { maxRooms: "3" },
      { username: "a" },
      { disabled: "yes" },
    ]) {
      expect(
        (await call("PATCH", "/admin/users/u1", { body })).status,
        JSON.stringify(body),
      ).toBe(400);
    }
    expect(
      (
        await call("PATCH", "/admin/users/owner", {
          body: { username: "boss" },
        })
      ).status,
    ).toBe(409);

    const cookie = await login("alexis", "alex-password");
    const out = await call("POST", "/admin/users/u1/signout");
    expect(out.json).toEqual({ disconnected: 0 });
    expect((await call("GET", "/history", { cookie })).status).toBe(401);
    expect((await call("POST", "/admin/users/owner/signout")).status).toBe(409);
    expect((await call("POST", "/admin/users/nope/signout")).status).toBe(404);
    expect((await call("POST", "/admin/users/b%20d/signout")).status).toBe(400);

    const kinds = (await call("GET", "/admin/activity")).json.events.map(
      (e: any) => [e.kind, e.detail, e.target?.username],
    );
    expect(kinds).toEqual([
      ["user.signedOut", null, "alexis"],
      ["user.roomLimit", "default", "alexis"],
      ["user.roomLimit", "5", "alexis"],
      ["user.roomLimit", "no limit", "alexis"],
      ["user.renamed", "alex → alexis", "alexis"],
    ]);
  });

  it("uses an account's own room limit for new rooms", async () => {
    await start({ MAX_ROOMS_PER_USER: 1 });
    addUser("u1", "alex");
    const cookie = await login("alex", "alex-password");
    expect((await call("POST", "/createRoom", { cookie })).status).toBe(200);
    expect((await call("POST", "/createRoom", { cookie })).json).toEqual({
      error: "room_limit",
      limit: 1,
    });
    await call("PATCH", "/admin/users/u1", { body: { maxRooms: 2 } });
    expect((await call("POST", "/createRoom", { cookie })).status).toBe(200);
    expect((await call("POST", "/createRoom", { cookie })).json).toEqual({
      error: "room_limit",
      limit: 2,
    });
    await call("PATCH", "/admin/users/u1", { body: { maxRooms: 0 } });
    expect((await call("POST", "/createRoom", { cookie })).status).toBe(200);
  });
});

describe("room management", () => {
  it("shows who is in a room, the call, the password and the position", async () => {
    await start();
    const roomId = await createRoom();
    const socket = await joinRoom(roomId);
    socket.emit("CMD:name", "Alex");
    socket.emit("CMD:host", "https://x.example/a/film.mp4");
    socket.emit("CMD:duration", 600);
    socket.emit("CMD:seek", 42);
    socket.emit("CMD:call", {
      action: "join",
      session: "session-1234",
      muted: true,
    });
    await settle();
    const [room] = (await call("GET", "/admin/rooms")).json;
    expect(room).toMatchObject({
      members: [
        {
          clientId: expect.any(String),
          name: "Alex",
          account: true,
          host: true,
        },
      ],
      inCall: 1,
      passwordEnabled: true,
      position: 42,
      duration: 600,
      pinned: false,
      expiresAt: room.lastUpdateTime + 60 * 24 * 60 * 60 * 1000,
    });
    expect(JSON.stringify(room)).not.toMatch(/x\.example|password":"/);
  });

  it("turns the password off and on, kicks people and pins rooms", async () => {
    await start({ ROOM_MAX_IDLE_DAYS: 0 });
    const roomId = await createRoom();
    const socket = await joinRoom(roomId);
    await settle();
    const id = roomId.slice(1);
    const off = await call("POST", `/admin/rooms/${id}/password`, {
      body: { enabled: false },
    });
    expect(off.json).toEqual({ enabled: false });
    const on = await call("POST", `/admin/rooms/${id}/password`, {
      body: { enabled: true },
    });
    expect(on.json).toEqual({ enabled: true });
    expect(
      (
        await call("POST", `/admin/rooms/${id}/password`, {
          body: { enabled: "no" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/admin/rooms/missing/password", {
          body: { enabled: true },
        })
      ).status,
    ).toBe(404);

    const [room] = (await call("GET", "/admin/rooms")).json;
    expect(room.expiresAt).toBeNull();
    const kicked = new Promise<void>((r) => socket.once("kicked", () => r()));
    const kick = await call("POST", `/admin/rooms/${id}/kick`, {
      body: { clientId: room.members[0].clientId },
    });
    expect(kick.status).toBe(204);
    await kicked;
    expect(
      (
        await call("POST", `/admin/rooms/${id}/kick`, {
          body: { clientId: "nobody" },
        })
      ).json,
    ).toEqual({ error: "not_in_room" });
    expect(
      (await call("POST", `/admin/rooms/${id}/kick`, { body: {} })).status,
    ).toBe(400);

    const pinned = await call("POST", `/admin/rooms/${id}/pin`, {
      body: { pinned: true },
    });
    expect(pinned.json).toEqual({ pinned: true });
    expect((await call("GET", "/admin/rooms")).json[0].pinned).toBe(true);
    expect(
      (
        await call("POST", "/admin/rooms/missing/pin", {
          body: { pinned: true },
        })
      ).status,
    ).toBe(404);
    expect(
      (await call("POST", `/admin/rooms/${id}/pin`, { body: {} })).status,
    ).toBe(400);

    const kinds = (await call("GET", "/admin/activity")).json.events.map(
      (e: any) => [e.kind, e.detail],
    );
    expect(kinds).toEqual([
      ["room.pinned", "pinned"],
      ["room.kick", null],
      ["room.password", "on"],
      ["room.password", "off"],
    ]);
  });

  it("gives a pinned room no date it's deleted on, until it's unpinned", async () => {
    await start({ ROOM_MAX_IDLE_DAYS: 30 });
    const id = (await createRoom()).slice(1);
    const listed = async (pinned: boolean) => {
      await call("POST", `/admin/rooms/${id}/pin`, { body: { pinned } });
      return (await call("GET", "/admin/rooms")).json[0];
    };
    expect(await listed(true)).toMatchObject({ pinned: true, expiresAt: null });
    const room = await listed(false);
    expect(room.expiresAt).toBe(room.lastUpdateTime + 30 * 24 * 60 * 60 * 1000);
  });

  it("never sweeps a pinned room", async () => {
    await start({ ROOM_MAX_IDLE_DAYS: 1 });
    const a = await createRoom();
    const b = await createRoom();
    await call("POST", `/admin/rooms${a}/pin`, { body: { pinned: true } });
    for (const room of ctx!.rooms.values()) {
      room.destroy();
    }
    ctx!.rooms.clear();
    ctx!.db.prepare("UPDATE rooms SET lastUpdateTime = 1").run();
    ctx!.sweepRooms(1);
    expect(getRoom(ctx!.db, a)).toBeDefined();
    expect(getRoom(ctx!.db, b)).toBeUndefined();
    const events = (await call("GET", "/admin/activity?kinds=room.deleted"))
      .json.events;
    expect(events).toEqual([
      expect.objectContaining({ roomId: b.slice(1), detail: "inactive" }),
    ]);
  });

  it("deletes several rooms at once", async () => {
    await start();
    const a = await createRoom();
    const b = await createRoom();
    const r = await call("POST", "/admin/rooms/delete", {
      body: { roomIds: [a.slice(1), b.slice(1), "missing", a.slice(1)] },
    });
    expect(r.json).toEqual({ deleted: 2, failed: 0 });
    expect((await call("GET", "/admin/rooms")).json).toEqual([]);
    for (const body of [
      {},
      { roomIds: [] },
      { roomIds: ["bad id"] },
      { roomIds: Array(201).fill("x") },
    ]) {
      expect((await call("POST", "/admin/rooms/delete", { body })).status).toBe(
        400,
      );
    }
    const c = await createRoom();
    ctx!.rooms.get(c)!.deleteRoom = () => false;
    expect(
      (
        await call("POST", "/admin/rooms/delete", {
          body: { roomIds: [c.slice(1)] },
        })
      ).json,
    ).toEqual({ deleted: 0, failed: 1 });
  });

  it("logs room controls used from the room itself", async () => {
    await start();
    addUser("u1", "alex");
    const roomId = await createRoom();
    const host = await joinRoom(roomId);
    const guest = await joinRoom(roomId, await login("alex", "alex-password"));
    await settle();
    host.emit("CMD:roomPassword", { action: "enable", enabled: false });
    host.emit("CMD:transferHost", {
      clientId: guest.io.opts.query!.clientId,
    });
    await settle();
    host.emit("CMD:kickUser", {
      userToBeKicked: guest.io.opts.query!.clientId,
    });
    await settle();
    host.emit("CMD:deleteRoom");
    await settle();
    const events = (await call("GET", "/admin/activity")).json.events.map(
      (e: any) => [e.kind, e.actor?.id ?? null, e.target?.id ?? null],
    );
    expect(events).toEqual([
      ["room.deleted", "owner", null],
      ["room.kick", "owner", "u1"],
      ["room.host", "owner", "u1"],
      ["room.password", "owner", null],
    ]);
  });
});

describe("usage summary", () => {
  it("compares with the previous period and maps the hours people are in", async () => {
    await start();
    const db = ctx!.db;
    const now = Date.now();
    const insert = db.prepare(
      "INSERT INTO usage_sessions (roomId, userId, guestId, joinedAt, leftAt, updatedAt, watchedSeconds) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    insert.run(
      "/r",
      "owner",
      null,
      now - 2 * 3600_000,
      now - 3600_000,
      now,
      3600,
    );
    insert.run(
      "/r",
      null,
      "g1",
      now - 9 * 86400_000,
      now - 9 * 86400_000 + 1800_000,
      now,
      1800,
    );
    const r = await call("GET", "/admin/usage/summary?range=7d&tz=-60");
    expect(r.json).toMatchObject({
      range: "7d",
      totals: { watchHours: 1, sessions: 1, viewers: 1, videosPlayed: 0 },
      previous: { watchHours: 0.5, sessions: 1 },
    });
    expect(r.json.heatmap).toHaveLength(7);
    const cells = r.json.heatmap.flat() as number[];
    expect(cells).toHaveLength(7 * 24);
    expect(cells.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    const all = await call("GET", "/admin/usage/summary?range=all");
    expect(all.json.previous).toBeNull();
    expect(all.json.totals.sessions).toBe(2);
    expect((await call("GET", "/admin/usage/summary?range=1y")).status).toBe(
      400,
    );
    const room = await call("GET", "/admin/usage/room/r?range=30d&tz=x");
    expect(
      (room.json.heatmap.flat() as number[]).reduce((a, b) => a + b),
    ).toBeCloseTo(1.5);
    const user = await call("GET", "/admin/usage/user/anonymous?range=30d");
    expect(
      (user.json.heatmap.flat() as number[]).reduce((a, b) => a + b),
    ).toBeCloseTo(0.5);
    const overview = await call("GET", "/admin/overview");
    expect(overview.json).toMatchObject({
      watchHours7d: 1,
      watchHoursPrev7d: 0.5,
    });
  });
});

describe("activity", () => {
  it("logs failed logins and room passwords per IP, with lockouts", async () => {
    await start();
    addUser("u1", "alex");
    const roomId = await createRoom();
    for (let i = 0; i < 11; i++) {
      await fetch(base + "/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: i === 0 ? "alex" : "nobody",
          password: "wrong-password",
        }),
      });
    }
    for (let i = 0; i < 10; i++) {
      await fetch(base + `/rooms${roomId}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong" }),
      });
    }
    // The 11th login was refused before checking anything (the successful login before the test doesn't count)
    const events = (await call("GET", "/admin/activity?limit=500")).json
      .events as any[];
    const count = (kind: string) =>
      events.filter((e) => e.kind === kind).length;
    expect(count("login.failed")).toBe(10);
    expect(count("login.locked")).toBe(1);
    expect(count("join.failed")).toBe(10);
    expect(count("join.locked")).toBe(1);
    // Only an existing account's name is kept
    expect(events.filter((e) => e.kind === "login.failed" && e.target)).toEqual(
      [expect.objectContaining({ target: { id: "u1", username: "alex" } })],
    );
    const failures = await call("GET", "/admin/activity/failures?range=24h");
    expect(failures.json).toMatchObject({
      range: "24h",
      rows: [
        {
          ip: expect.any(String),
          failures: 20,
          logins: 10,
          joins: 10,
          lockouts: 2,
          lockedNow: true,
        },
      ],
    });
    expect(
      (await call("GET", "/admin/activity/failures?range=1y")).status,
    ).toBe(400);
    expect((await call("GET", "/admin/activity/failures")).json.range).toBe(
      "7d",
    );
  });

  it("pages back, filters by kind and validates", async () => {
    await start();
    for (let i = 0; i < 3; i++) {
      await call("POST", "/admin/invites");
    }
    const first = await call("GET", "/admin/activity?limit=2");
    expect(first.json.events).toHaveLength(2);
    expect(first.json.more).toBe(true);
    const next = await call(
      "GET",
      `/admin/activity?limit=2&before=${first.json.events[1].id}`,
    );
    expect(next.json).toMatchObject({ more: false });
    expect(next.json.events).toHaveLength(1);
    expect(
      (await call("GET", "/admin/activity?kinds=user.deleted")).json.events,
    ).toEqual([]);
    for (const q of [
      "limit=0",
      "limit=501",
      "limit=x",
      "before=x",
      "kinds=nope",
      "kinds=a&kinds=b",
    ]) {
      expect((await call("GET", `/admin/activity?${q}`)).status, q).toBe(400);
    }
  });
});

describe("server health", () => {
  it("reports the process, rooms, database and integrations without secrets", async () => {
    await start({
      AIOSTREAMS_MANIFEST_URL:
        "https://aio.example.com/stremio/u/secret/manifest.json",
      YOUTUBE_API_KEY: "yt-secret",
    });
    await createRoom();
    const r = await call("GET", "/admin/health");
    expect(r.json).toMatchObject({
      node: process.version,
      uptimeSec: expect.any(Number),
      memory: { rssBytes: expect.any(Number) },
      rooms: { loaded: 1, stored: 1, pinned: 0 },
      database: { sizeBytes: expect.any(Number), walBytes: null },
    });
    const ids = Object.fromEntries(
      r.json.integrations.map((i: any) => [i.id, i]),
    );
    expect(ids.accounts).toMatchObject({ configured: true, testable: false });
    expect(ids.aiostreams).toMatchObject({ configured: true, testable: true });
    expect(ids.turn).toMatchObject({ configured: false, detail: "STUN only" });
    expect(ids.sponsorblock).toMatchObject({
      configured: false,
      detail: null,
    });
    expect(ids.ghost).toMatchObject({ configured: false });
    expect(JSON.stringify(r.json)).not.toMatch(/secret|aio\.example/);
    const turn = await call("POST", "/admin/health/test/turn");
    expect(turn.json).toEqual({ ok: false, ms: 0, detail: "not_configured" });
    expect((await call("POST", "/admin/health/test/nope")).status).toBe(404);
    expect((await call("POST", "/admin/health/test/BAD")).status).toBe(404);
    // A failing upstream is reduced to a word
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      String(input).includes("aio.example.com")
        ? Promise.reject(new Error("https://aio.example.com/secret failed"))
        : realFetch(input, init),
    );
    const aio = await call("POST", "/admin/health/test/aiostreams");
    expect(aio.json).toMatchObject({ ok: false, detail: "failed" });
  });

  it("tests each configured integration against its service", async () => {
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("http://127.0.0.1")) {
        return realFetch(input, init);
      }
      seen.push(new URL(url).host);
      const body = (data: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(data), { status }));
      if (url.includes("aio.example.com")) return body({ streams: [] });
      if (url.includes("cloudflare.com"))
        return body({ iceServers: { urls: ["turn:turn.example.com:3478"] } });
      if (url.includes("googleapis.com")) return body({ items: [] });
      if (url.includes("opensubtitles.com")) return body({ data: [] });
      if (url.includes("sb.example.com")) return body("not found", 404);
      if (url.includes("introdb.example.com"))
        return body({
          intro: { start_sec: 30, end_sec: 90 },
          recap: null,
          outro: null,
          no_intro: false,
        });
      return body({ metas: [] });
    });
    await start({
      AIOSTREAMS_MANIFEST_URL:
        "https://aio.example.com/stremio/u/secret/manifest.json",
      YOUTUBE_API_KEY: "yt-secret",
      OPENSUBTITLES_KEY: "os-secret",
      CF_TURN_KEY_ID: "kid",
      CF_TURN_API_TOKEN: "tok",
      SPONSORBLOCK_URL: "https://sb.example.com",
      INTRODB_URL: "https://introdb.example.com",
      CINEMETA_URL: "https://cm.example.com",
      KITSU_URL: "https://kitsu.example.com",
    });
    const test = async (id: string) =>
      (await call("POST", `/admin/health/test/${id}`)).json;
    expect(await test("aiostreams")).toMatchObject({
      ok: true,
      detail: "0 streams",
    });
    expect(await test("turn")).toMatchObject({ ok: true });
    // No video found for the sample id counts as not working
    expect(await test("youtube")).toMatchObject({
      ok: false,
      detail: "failed",
    });
    expect(await test("opensubtitles")).toMatchObject({ ok: true });
    expect(await test("sponsorblock")).toMatchObject({
      ok: true,
      detail: "0 segments",
    });
    expect(await test("episodesegments")).toMatchObject({
      ok: true,
      detail: "1 segments",
    });
    expect(await test("catalog")).toMatchObject({
      ok: true,
      detail: "0 results",
    });
    expect(seen).toEqual(
      expect.arrayContaining([
        "aio.example.com",
        "rtc.live.cloudflare.com",
        "api.opensubtitles.com",
        "sb.example.com",
        "introdb.example.com",
        "cm.example.com",
      ]),
    );
    const ids = Object.fromEntries(
      (await call("GET", "/admin/health")).json.integrations.map((i: any) => [
        i.id,
        i,
      ]),
    );
    expect(ids.sponsorblock.detail).toBe("mirror");
    expect(ids.episodesegments.detail).toBe("mirror");
    expect(ids.catalog.detail).toBe("mirror");
    expect(ids.turn.detail).toBeNull();
    // A relay-less answer and a failing OpenSubtitles both fail
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
      return Promise.resolve(new Response("{}", { status: 500 }));
    });
    expect(await test("opensubtitles")).toMatchObject({ ok: false });
  });
});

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

async function joinRoom(roomId: string) {
  const socket = connect(`${base}${roomId}`, {
    transports: ["websocket"],
    query: { clientId: randomUUID(), roomId: roomId.slice(1) },
    auth: { sessionId: randomUUID() + randomUUID() },
    extraHeaders: { Cookie: owner },
    forceNew: true,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  return socket;
}

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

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
      pendingInvites: 0,
      roomLimit: 3,
      ghostSpectate: true,
      dbBytes: 0,
      lastBackupAt: null,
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
    const socket = await joinRoom(roomId);
    // The socket belongs to alex (the session sets this)
    for (const s of ctx!.io.of(roomId).sockets.values()) {
      s.data.userId = "u1";
    }
    const disconnected = new Promise((r) => socket.once("disconnect", r));
    const r = await call("PATCH", "/admin/users/u1", {
      body: { disabled: true },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: "u1", disabled: true });
    await disconnected;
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
    const r = await call("DELETE", "/admin/users/u1");
    expect(r.json).toEqual({ roomsMoved: 2 });
    // Their Pick together taste goes with them
    expect(listTasteSwipes(ctx!.db, "u1")).toEqual([]);
    expect(getUserById(ctx!.db, "u1")).toBeUndefined();
    expect(ctx!.rooms.get(loaded)!.hostUserId).toBe("owner");
    expect(getRoom(ctx!.db, stored)!.hostUserId).toBe("owner");
    expect(
      ctx!.db.prepare("SELECT COUNT(*) AS n FROM password_resets").get(),
    ).toEqual({ n: 0 });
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
    const socket = await joinRoom(roomId);
    for (const s of ctx!.io.of(roomId).sockets.values()) {
      s.data.userId = "u1";
    }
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
    // The session started before the test marked it as alex's
    expect(byUser.json.rows[0]).toMatchObject({ userId: "owner" });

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

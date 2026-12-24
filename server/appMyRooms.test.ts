// GET /rooms/mine (utils/accountRooms.ts) on the real app: Home's hosted and recently joined rooms for an account,
// the same on every device. Who may ask, ghosts, URLs that must not leak, the room limit and deleted rooms.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import defaultConfig from "./config.ts";
import { createApp, type AppConfig } from "./app.ts";
import { openDatabase } from "./utils/db.ts";
import { setUserMaxRooms, insertUser } from "./utils/users.ts";
import { hashPasswordSync } from "./utils/passwords.ts";
import { Room } from "./room.ts";

let buildDir: string;
let ctx: ReturnType<typeof createApp> | undefined;
let base = "";
let owner = "";
const clients: ClientSocket[] = [];

const SECRET_URL =
  "https://aio.example.com/api/v1/debrid/playback/SECRETBLOB123/video.mkv#wp-name=Big%20Movie";

beforeEach(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-build-"));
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
  Room.onAccountJoin = null;
  Room.hostPolicy = null;
  Room.ghostSpectate = false;
  fs.rmSync(buildDir, { recursive: true, force: true });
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
    GHOST_SPECTATE: "true",
    ...overrides,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  if (config.ADMIN_PASSWORD) {
    owner = await login("admin", "hunter22");
  }
  return ctx;
}

/** A member account, signed in; returns its cookie */
async function member(id: string, username: string) {
  insertUser(
    ctx!.db,
    { id, username, passwordHash: hashPasswordSync(username + "-password") },
    1000,
  );
  return login(username, username + "-password");
}

async function call(method: string, p: string, cookie: string | null) {
  const resp = await fetch(base + p, {
    method,
    headers: cookie ? { Cookie: cookie } : {},
  });
  const text = await resp.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: resp.status, json, text };
}

const mine = async (cookie: string) => {
  const r = await call("GET", "/rooms/mine", cookie);
  expect(r.status).toBe(200);
  return r.json as MyRooms;
};

async function createRoom(cookie: string, video = "") {
  const resp = await fetch(base + "/createRoom", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ video }),
  });
  expect(resp.status).toBe(200);
  return ((await resp.json()) as { name: string }).name;
}

async function joinRoom(roomId: string, cookie: string, visible = false) {
  const socket = connect(`${base}${roomId}`, {
    transports: ["websocket"],
    query: {
      clientId: randomUUID(),
      roomId: roomId.slice(1),
      ...(visible ? { visible: "1" } : {}),
    },
    auth: { sessionId: randomUUID() + randomUUID() },
    extraHeaders: { Cookie: cookie },
    forceNew: true,
    reconnection: false,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  // Let the connection handler run
  await new Promise((r) => setTimeout(r, 30));
  return socket;
}

/** Unloads a room from memory (it stays in SQLite), like after 8 h without anyone in it */
function unload(roomId: string) {
  const room = ctx!.rooms.get(roomId)!;
  room.saveRoom();
  room.destroy();
  ctx!.rooms.delete(roomId);
}

describe("GET /rooms/mine", () => {
  it("is for signed-in accounts only (not anonymous room guests)", async () => {
    await start();
    const roomId = await createRoom(owner);
    expect((await call("GET", "/rooms/mine", null)).status).toBe(401);
    // A guest with a valid grant for the room is still not an account
    const password = ctx!.rooms.get(roomId)!.access.password;
    const join = await fetch(base + "/rooms" + roomId + "/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    expect(join.status).toBe(200);
    const guest = join.headers.getSetCookie()[0].split(";")[0];
    expect(guest).toMatch(/^wp_guest=/);
    expect((await call("GET", "/rooms/mine", guest)).status).toBe(401);
  });

  it("lists the rooms a member hosts with the room limit, and never a URL", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    expect(await mine(sam)).toEqual({
      hosted: [],
      hostedTotal: 0,
      joined: [],
      limit: 3,
    });
    const first = await createRoom(sam, SECRET_URL);
    const second = await createRoom(sam);
    ctx!.rooms.get(second)!.roomSettings.title = "Movie night";
    // Newer activity first
    ctx!.rooms.get(first)!.lastUpdateTime = new Date(Date.now() + 60_000);

    const r = await call("GET", "/rooms/mine", sam);
    expect(r.text).not.toMatch(/aio\.example\.com|SECRETBLOB|playback/);
    const list = r.json as MyRooms;
    expect(list.limit).toBe(3);
    // Their own limit goes before MAX_ROOMS_PER_USER; 0 = none
    setUserMaxRooms(ctx!.db, "u-sam", 7);
    expect((await mine(sam)).limit).toBe(7);
    setUserMaxRooms(ctx!.db, "u-sam", 0);
    expect((await mine(sam)).limit).toBeNull();
    expect(list.hostedTotal).toBe(2);
    expect(list.hosted.map((h) => "/" + h.roomId)).toEqual([first, second]);
    expect(list.hosted[0]).toMatchObject({
      title: "",
      peopleNow: 0,
      nowPlaying: "Big Movie",
      passwordEnabled: true,
    });
    expect(list.hosted[1]).toMatchObject({
      title: "Movie night",
      nowPlaying: null,
    });
    expect(typeof list.hosted[0].createdAt).toBe("number");

    // Another member doesn't see them
    const kim = await member("u-kim", "kim");
    expect((await mine(kim)).hosted).toEqual([]);
  });

  it("reads rooms that aren't loaded from their saved data", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    const roomId = await createRoom(sam, SECRET_URL);
    const room = ctx!.rooms.get(roomId)!;
    room.roomSettings.title = "Saved title";
    room.access.enabled = false;
    const at = Date.now() + 86_400_000;
    room.schedule = { at, note: "Movie night" };
    unload(roomId);
    const r = await call("GET", "/rooms/mine", sam);
    expect(r.text).not.toMatch(/aio\.example\.com|SECRETBLOB/);
    expect((r.json as MyRooms).hosted).toEqual([
      expect.objectContaining({
        roomId: roomId.slice(1),
        title: "Saved title",
        peopleNow: 0,
        nowPlaying: "Big Movie",
        passwordEnabled: false,
        schedule: { at, note: "Movie night" },
      }),
    ]);
    // Listing it doesn't load it
    expect(ctx!.rooms.has(roomId)).toBe(false);
  });

  it("counts visible people but not ghosts, and lists rooms an account joined", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    const kim = await member("u-kim", "kim");
    const roomId = await createRoom(sam);

    // The platform owner as a ghost: not counted, not remembered
    await joinRoom(roomId, owner);
    expect((await mine(sam)).hosted[0].peopleNow).toBe(0);
    expect((await mine(owner)).joined).toEqual([]);

    await joinRoom(roomId, kim);
    await joinRoom(roomId, sam);
    const samRooms = await mine(sam);
    expect(samRooms.hosted[0].peopleNow).toBe(2);
    // Hosted rooms aren't repeated under joined
    expect(samRooms.joined).toEqual([]);
    const kimRooms = await mine(kim);
    expect(kimRooms.hosted).toEqual([]);
    expect(kimRooms.joined).toEqual([
      expect.objectContaining({ roomId: roomId.slice(1), peopleNow: 2 }),
    ]);

    // Visibly, the platform owner is remembered too (their own list, no limit)
    await joinRoom(roomId, owner, true);
    const ownerRooms = await mine(owner);
    expect(ownerRooms.limit).toBeNull();
    expect(ownerRooms.joined.map((j) => j.roomId)).toEqual([roomId.slice(1)]);
    expect(ownerRooms.hosted).toEqual([]);
  });

  it("orders joined rooms newest first, and a room that becomes yours moves to hosted", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    const kim = await member("u-kim", "kim");
    const a = await createRoom(sam);
    const b = await createRoom(sam);
    await joinRoom(a, kim);
    await new Promise((r) => setTimeout(r, 5));
    await joinRoom(b, kim);
    expect((await mine(kim)).joined.map((j) => "/" + j.roomId)).toEqual([b, a]);
    ctx!.rooms.get(a)!.setHost("u-kim");
    const kimRooms = await mine(kim);
    expect(kimRooms.hosted.map((h) => "/" + h.roomId)).toEqual([a]);
    expect(kimRooms.joined.map((j) => "/" + j.roomId)).toEqual([b]);
  });

  it("drops deleted rooms from both lists", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    const kim = await member("u-kim", "kim");
    const roomId = await createRoom(sam);
    await joinRoom(roomId, kim);
    expect((await mine(kim)).joined).toHaveLength(1);
    expect((await call("DELETE", "/rooms" + roomId, sam)).status).toBe(204);
    expect((await mine(sam)).hosted).toEqual([]);
    expect((await mine(kim)).joined).toEqual([]);
    const rows = ctx!.db
      .prepare("SELECT COUNT(*) AS n FROM account_rooms WHERE roomId = ?")
      .get(roomId) as { n: number };
    expect(Number(rows.n)).toBe(0);
  });

  it("forgets a deleted account's joins", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    const kim = await member("u-kim", "kim");
    const roomId = await createRoom(sam);
    await joinRoom(roomId, kim);
    const del = await fetch(base + "/admin/users/u-kim", {
      method: "DELETE",
      headers: { Cookie: owner },
    });
    expect(del.status).toBe(200);
    const rows = ctx!.db
      .prepare("SELECT COUNT(*) AS n FROM account_rooms WHERE userId = ?")
      .get("u-kim") as { n: number };
    expect(Number(rows.n)).toBe(0);
  });

  it("reports no limit when MAX_ROOMS_PER_USER is 0", async () => {
    await start({ MAX_ROOMS_PER_USER: 0 });
    const sam = await member("u-sam", "sam");
    expect((await mine(sam)).limit).toBeNull();
  });

  it("answers 500 when the database fails", async () => {
    await start();
    const sam = await member("u-sam", "sam");
    ctx!.db.exec("DROP TABLE account_rooms");
    const r = await call("GET", "/rooms/mine", sam);
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "internal_error" });
  });

  it("doesn't record joins in open mode (everyone is the same account)", async () => {
    await start({ ADMIN_PASSWORD: "", GHOST_SPECTATE: "" });
    expect(Room.onAccountJoin).toBeNull();
  });
});

describe("GET /explore", () => {
  it("is for signed-in accounts only, and builds rows from the configured catalogs", async () => {
    const http = await import("node:http");
    const catalogs = http.createServer((req, res) => {
      const movie = /\/catalog\/movie\/top\.json$/.test(req.url ?? "");
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          metas: movie
            ? [
                {
                  id: "tt1",
                  name: "Heat",
                  genres: ["Crime"],
                  background: "https://img.example.com/b.jpg",
                },
              ]
            : [],
        }),
      );
    });
    await new Promise<void>((r) => catalogs.listen(0, "127.0.0.1", r));
    const fake = `http://127.0.0.1:${(catalogs.address() as AddressInfo).port}`;
    try {
      await start({ CINEMETA_URL: fake + "/c", KITSU_URL: fake + "/k" });
      const roomId = await createRoom(owner);
      expect((await call("GET", "/explore", null)).status).toBe(401);
      const password = ctx!.rooms.get(roomId)!.access.password;
      const join = await fetch(base + "/rooms" + roomId + "/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const guest = join.headers.getSetCookie()[0].split(";")[0];
      expect((await call("GET", "/explore", guest)).status).toBe(401);
      expect((await call("GET", "/explore/row/rated", guest)).status).toBe(401);

      const r = await call("GET", "/explore", owner);
      expect(r.status).toBe(200);
      const body = r.json as ExploreResponse;
      // Empty lists drop their rows; the lazy rows come without items
      expect(body.rows[0]).toMatchObject({
        id: "popular:movie",
        items: [{ id: "tt1", name: "Heat" }],
      });
      expect(body.rows.find((row) => row.id === "rated")).toMatchObject({
        items: null,
        next: 0,
      });
      expect(body.hero.map((h) => h.id)).toEqual(["tt1"]);
      expect(body.personalized).toBe(false);

      const page = await call(
        "GET",
        "/explore/row/popular:movie?skip=0",
        owner,
      );
      expect(page.json).toEqual({
        items: [expect.objectContaining({ id: "tt1" })],
        next: null,
      });
      expect((await call("GET", "/explore/row/nope", owner)).status).toBe(400);
      expect(
        (await call("GET", "/explore/row/rated?skip=-1", owner)).status,
      ).toBe(400);
    } finally {
      catalogs.close();
    }
  });
});

// HTTP routes of the real app (createApp in app.ts) on a random port: auth wiring, rooms, subtitles, OpenSubtitles,
// YouTube, the HLS proxy, the SPA fallback and the lifecycle helpers. No real network: outside fetches are stubbed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import defaultConfig from "./config.ts";
import { SUBTITLE_UPLOADS_MAX, createApp, type AppConfig } from "./app.ts";
import { getRoom, openDatabase, saveSubtitle } from "./utils/db.ts";
import { Room } from "./room.ts";
import { clearPlaylistCache, setYoutubeClient } from "./utils/youtube.ts";
import { lockup, playlistPageHtml, vid } from "./test/youtubePage.ts";
import { describeHistoryItem, upsertHistory } from "./utils/history.ts";
import type { HistoryItem } from "./utils/history.ts";
import {
  addWatchlistLink,
  addWatchlistTitle,
  listWatchlist,
  removeWatchlistItem,
} from "./utils/watchlistStore.ts";
import { WATCHLIST_LIMITS } from "./watchlist.ts";

const youtube = vi.hoisted(() => ({
  searchYoutube: vi.fn(),
  youtubePlaylist: vi.fn(),
}));
vi.mock("./utils/youtube.ts", async (orig) => ({
  ...(await orig<typeof import("./utils/youtube.ts")>()),
  searchYoutube: youtube.searchYoutube,
  youtubePlaylist: youtube.youtubePlaylist,
}));
const moniker = vi.hoisted(() => ({ makeRoomName: vi.fn() }));
vi.mock("./utils/moniker.ts", async (orig) => {
  const real = await orig<typeof import("./utils/moniker.ts")>();
  moniker.makeRoomName.mockImplementation(real.makeRoomName);
  return { ...real, makeRoomName: moniker.makeRoomName };
});
const ssrf = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock("./utils/ssrf.ts", async (orig) => ({
  ...(await orig<typeof import("./utils/ssrf.ts")>()),
  safeFetch: ssrf.safeFetch,
}));

const realFetch = globalThis.fetch;
/** Outside requests made by the routes (OpenSubtitles); requests to the test server go through */
const outside = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

let buildDir: string;
let ctx: ReturnType<typeof createApp> | undefined;
let base = "";

beforeEach(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-build-"));
  fs.writeFileSync(path.join(buildDir, "index.html"), "<!doctype html>SPA");
  fs.writeFileSync(path.join(buildDir, "app.js"), "console.log(1)");
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("http://127.0.0.1:")) {
        return realFetch(input, init);
      }
      return outside(url, init);
    },
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  if (ctx) {
    for (const room of ctx.rooms.values()) {
      room.destroy();
    }
    ctx.server.closeAllConnections();
    await new Promise<void>((r) => ctx!.io.close(() => r()));
    try {
      ctx.db.close();
    } catch {
      // already closed by saveAndClose
    }
  }
  ctx = undefined;
  Room.onDeleted = null;
  Room.nextEpisodeResolver = null;
  Room.hostPolicy = null;
  fs.rmSync(buildDir, { recursive: true, force: true });
  outside.mockReset();
  youtube.searchYoutube.mockReset();
  youtube.youtubePlaylist.mockReset();
  ssrf.safeFetch.mockReset();
  const real =
    await vi.importActual<typeof import("./utils/moniker.ts")>(
      "./utils/moniker.ts",
    );
  moniker.makeRoomName.mockReset();
  moniker.makeRoomName.mockImplementation(real.makeRoomName);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = {
    ...defaultConfig,
    SPONSORBLOCK_URL: "off",
    INTRODB_URL: "off",
    THEINTRODB_URL: "off",
    ANISKIP_URL: "off",
    APP_PASSWORD: "",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "",
    MAX_ROOMS_PER_USER: 3,
    SESSION_SECRET: "",
    OPENSUBTITLES_KEY: "",
    AIOSTREAMS_MANIFEST_URL: "",
    NODE_ENV: "test",
    BUILD_DIRECTORY: buildDir,
    ...overrides,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  return ctx;
}

async function call(
  method: string,
  p: string,
  opts: { body?: unknown; text?: string; cookie?: string } = {},
) {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (opts.text !== undefined) {
    headers["Content-Type"] = "text/plain";
    body = opts.text;
  } else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  if (opts.cookie) {
    headers.Cookie = opts.cookie;
  }
  const resp = await realFetch(base + p, { method, headers, body });
  const buf = Buffer.from(await resp.arrayBuffer());
  const text = buf.toString();
  let json: any = undefined;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: resp.status, headers: resp.headers, text, json, buf };
}

describe("basics", () => {
  it("answers /ping and hides x-powered-by", async () => {
    await start();
    const r = await call("GET", "/ping");
    expect(r.json).toBe("pong");
    expect(r.headers.get("x-powered-by")).toBeNull();
  });

  it("serves static files and the SPA shell for any other path", async () => {
    await start();
    expect((await call("GET", "/app.js")).text).toBe("console.log(1)");
    const r = await call("GET", "/watch/some-room");
    expect(r.status).toBe(200);
    expect(r.text).toContain("SPA");
  });

  it("serves the PWA files uncached, hashed assets for a year, and never the shell for build files", async () => {
    fs.mkdirSync(path.join(buildDir, "assets"));
    fs.writeFileSync(path.join(buildDir, "assets", "index-abc.js"), "code");
    fs.writeFileSync(path.join(buildDir, "sw.js"), "self");
    fs.writeFileSync(path.join(buildDir, "version.json"), '{"buildId":"b"}');
    await start();
    const sw = await call("GET", "/sw.js");
    expect(sw.text).toBe("self");
    expect(sw.headers.get("cache-control")).toBe("no-cache");
    expect(sw.headers.get("content-type")).toContain("javascript");
    expect(
      (await call("GET", "/version.json")).headers.get("cache-control"),
    ).toBe("no-cache");
    expect(
      (await call("GET", "/assets/index-abc.js")).headers.get("cache-control"),
    ).toBe("public, max-age=31536000, immutable");
    const shell = await call("GET", "/watch/a");
    expect(shell.headers.get("cache-control")).toBe("no-cache");
    expect((await call("GET", "/")).headers.get("cache-control")).toBe(
      "no-cache",
    );
    // A chunk of an older build, or a build without a service worker: 404, not index.html
    for (const p of [
      "/assets/index-old.js",
      "/manifest.webmanifest",
      "/sw.js/x",
    ]) {
      const r = await call("GET", p);
      expect(r.status).toBe(404);
      expect(r.text).not.toContain("SPA");
    }
    fs.rmSync(path.join(buildDir, "sw.js"));
    expect((await call("GET", "/sw.js")).status).toBe(404);
  });

  it("reflects the origin with credentials only in development", async () => {
    await start({ NODE_ENV: "development" });
    const resp = await realFetch(base + "/ping", {
      headers: { Origin: "http://localhost:5173" },
    });
    expect(resp.headers.get("access-control-allow-origin")).toBe(
      "http://localhost:5173",
    );
    expect(resp.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("sends no CORS headers in production", async () => {
    await start();
    const resp = await realFetch(base + "/ping", {
      headers: { Origin: "http://evil.example.com" },
    });
    expect(resp.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("generates user names", async () => {
    await start();
    const r = await call("GET", "/generateName");
    expect(r.text).toMatch(/^[A-Z]\S* [A-Z]\S*$/);
  });

  it("returns STUN servers without TURN credentials", async () => {
    await start();
    const r = await call("GET", "/iceServers");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(Array.isArray(r.json)).toBe(true);
  });
});

describe("auth wiring", () => {
  async function login() {
    const resp = await realFetch(base + "/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "hunter22" }),
    });
    expect(resp.status).toBe(204);
    return resp.headers.getSetCookie()[0].split(";")[0];
  }

  it("refuses owner and member routes without a session", async () => {
    await start({ ADMIN_PASSWORD: "hunter22", SESSION_SECRET: "s".repeat(32) });
    expect((await call("POST", "/createRoom")).status).toBe(401);
    expect((await call("GET", "/history")).status).toBe(401);
    expect((await call("DELETE", "/rooms/abc")).status).toBe(401);
    for (const p of [
      "/iceServers",
      "/generateName",
      "/youtube?q=x",
      "/searchSubtitles/status",
      "/addon/status",
      "/proxy/a.m3u8?host=cdn.example.com",
      "/subtitle/" + "a".repeat(64),
    ]) {
      expect((await call("GET", p)).status, p).toBe(401);
    }
    // Public ones still work
    expect((await call("GET", "/ping")).status).toBe(200);
    const session = await call("GET", "/session");
    expect(session.json).toMatchObject({
      authenticated: false,
      authRequired: true,
    });
  });

  it("lets an owner in after logging in", async () => {
    await start({ ADMIN_PASSWORD: "hunter22", SESSION_SECRET: "s".repeat(32) });
    const cookie = await login();
    expect((await call("GET", "/session", { cookie })).json).toMatchObject({
      authenticated: true,
    });
    const created = await call("POST", "/createRoom", { cookie });
    expect(created.status).toBe(200);
    expect((await call("GET", "/generateName", { cookie })).status).toBe(200);
  });

  it("gives a guest the room's member routes but not owner routes", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
    });
    const room = app.createNewRoom()!;
    const id = room.roomId.slice(1);
    const info = await call("GET", `/rooms/${id}/info`);
    expect(info.json).toMatchObject({ passwordRequired: true });
    const resp = await realFetch(`${base}/rooms/${id}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: room.access.password }),
    });
    expect(resp.status).toBe(200);
    const cookie = resp.headers.getSetCookie()[0].split(";")[0];
    expect((await call("GET", "/generateName", { cookie })).status).toBe(200);
    expect((await call("POST", "/createRoom", { cookie })).status).toBe(401);
    expect((await call("GET", "/session", { cookie })).json).toMatchObject({
      authenticated: false,
      guestRooms: [id],
    });
  });

  it("loads stored rooms from the database for the join screen", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
    });
    const room = app.createNewRoom()!;
    room.roomSettings.title = "Movie night";
    room.saveRoom();
    room.destroy();
    app.rooms.delete(room.roomId);
    const info = await call("GET", `/rooms${room.roomId}/info`);
    expect(info.json).toEqual({
      title: "Movie night",
      passwordRequired: true,
      schedule: null,
    });
    expect(app.rooms.has(room.roomId)).toBe(true);
    expect((await call("GET", "/rooms/missing-room/info")).status).toBe(404);
  });

  /** Creates a member through an invite (as the platform owner) and returns their session cookie */
  async function invite(ownerCookie: string, username: string) {
    const created = await call("POST", "/admin/invites", {
      cookie: ownerCookie,
    });
    expect(created.status).toBe(200);
    const accepted = await realFetch(
      `${base}/invites/${created.json.token}/accept`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "member-pw-1" }),
      },
    );
    expect(accepted.status).toBe(200);
    return {
      cookie: accepted.headers.getSetCookie()[0].split(";")[0],
      id: ((await accepted.json()) as { user: { id: string } }).user.id,
    };
  }

  it("members create rooms they host, up to MAX_ROOMS_PER_USER; deleting one frees a slot", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
      MAX_ROOMS_PER_USER: 2,
    });
    const owner = await login();
    const sam = await invite(owner, "sam");
    expect(
      (await call("GET", "/session", { cookie: sam.cookie })).json,
    ).toEqual({
      authenticated: true,
      authRequired: true,
      user: { id: sam.id, username: "sam", platformOwner: false },
      guestRooms: [],
    });
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = await call("POST", "/createRoom", { cookie: sam.cookie });
      expect(r.status).toBe(200);
      names.push(r.json.name);
    }
    expect(app.rooms.get(names[0])!.hostUserId).toBe(sam.id);
    expect(getRoom(app.db, names[0])!.hostUserId).toBe(sam.id);
    const full = await call("POST", "/createRoom", { cookie: sam.cookie });
    expect(full.status).toBe(403);
    expect(full.json).toEqual({ error: "room_limit", limit: 2 });

    // Only the host (or the platform owner) can delete a room
    const kim = await invite(owner, "kim");
    expect(
      (await call("DELETE", `/rooms${names[0]}`, { cookie: kim.cookie })).json,
    ).toEqual({ error: "forbidden" });
    expect(
      (await call("DELETE", `/rooms${names[0]}`, { cookie: sam.cookie }))
        .status,
    ).toBe(204);
    expect(
      (await call("POST", "/createRoom", { cookie: sam.cookie })).status,
    ).toBe(200);
    expect(
      (await call("DELETE", `/rooms${names[1]}`, { cookie: owner })).status,
    ).toBe(204);

    // The platform owner has no limit
    for (let i = 0; i < 3; i++) {
      expect(
        (await call("POST", "/createRoom", { cookie: owner })).status,
      ).toBe(200);
    }
    // Members can't use the admin routes
    expect(
      (await call("GET", "/admin/invites", { cookie: sam.cookie })).status,
    ).toBe(403);
    // ...and the client's /admin page still gets the SPA
    expect((await call("GET", "/admin")).text).toContain("SPA");
  });

  it("resuming history counts against the room limit", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
      MAX_ROOMS_PER_USER: 1,
    });
    const sam = await invite(await login(), "sam");
    const made = await call("POST", "/createRoom", { cookie: sam.cookie });
    upsertHistory(app.db, {
      ...describeHistoryItem("https://example.com/a.mp4", null)!,
      roomId: made.json.name,
      url: "https://example.com/a.mp4",
      meta: null,
      position: 100,
      duration: 1000,
      finished: false,
    });
    const [item] = (await call("GET", "/history", { cookie: sam.cookie })).json;
    const r = await call("POST", `/history/${item.id}/resume`, {
      cookie: sam.cookie,
    });
    expect(r.status).toBe(403);
    expect(r.json).toEqual({ error: "room_limit", limit: 1 });
    // The platform owner can't use a member's history, only their own, and is never limited
    const owner = await login();
    expect(
      (await call("POST", `/history/${item.id}/resume`, { cookie: owner }))
        .status,
    ).toBe(404);
    const ownRoom = await call("POST", "/createRoom", { cookie: owner });
    upsertHistory(app.db, {
      ...describeHistoryItem("https://example.com/b.mp4", null)!,
      roomId: ownRoom.json.name,
      url: "https://example.com/b.mp4",
      meta: null,
      position: 100,
      duration: 1000,
      finished: false,
    });
    const [own] = (await call("GET", "/history", { cookie: owner })).json;
    const resumed = await call("POST", `/history/${own.id}/resume`, {
      cookie: owner,
    });
    expect(resumed.status).toBe(200);
    expect(app.rooms.get("/" + resumed.json.roomId)!.hostUserId).toBe("owner");
  });

  it("Watch later on Home: only the caller's own list, never a URL; opening one makes the caller a room", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
      MAX_ROOMS_PER_USER: 1,
    });
    const owner = await login();
    const sam = await invite(owner, "sam");
    const film = addWatchlistTitle(app.db, sam.id, {
      type: "movie",
      catalogId: "tt1",
      title: "Film",
    }).item!;
    const link = addWatchlistLink(app.db, sam.id, {
      url: "https://example.com/secret/clip.mp4",
      title: "clip.mp4",
      poster: null,
    }).item!;
    addWatchlistTitle(app.db, "owner", {
      type: "movie",
      catalogId: "tt2",
      title: "Owner's",
    });
    // Guests (no session, or a room grant) get nothing
    const room = app.createNewRoom()!;
    const joined = await realFetch(`${base}/rooms${room.roomId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: room.access.password }),
    });
    const guest = joined.headers.getSetCookie()[0].split(";")[0];
    for (const cookie of [undefined, guest]) {
      expect((await call("GET", "/watchlist", { cookie })).status).toBe(401);
      expect(
        (await call("DELETE", `/watchlist/${film.id}`, { cookie })).status,
      ).toBe(401);
      expect(
        (await call("POST", `/watchlist/${film.id}/open`, { cookie })).status,
      ).toBe(401);
      expect(
        (
          await call("POST", "/watchlist", {
            cookie,
            body: { item: { type: "movie", catalogId: "tt9", title: "X" } },
          })
        ).status,
      ).toBe(401);
    }
    // Home's Watch later toggle adds a catalog title (once)
    const added = await call("POST", "/watchlist", {
      cookie: sam.cookie,
      body: { item: { type: "series", catalogId: "tt77", title: "Show" } },
    });
    expect(added.status).toBe(200);
    expect(added.json).toMatchObject({
      kind: "title",
      catalogId: "tt77",
      title: "Show",
    });
    const again = await call("POST", "/watchlist", {
      cookie: sam.cookie,
      body: { item: { type: "series", catalogId: "tt77", title: "Show" } },
    });
    expect(again.json.id).toBe(added.json.id);
    // A full list says so
    for (
      let i = 0;
      listWatchlist(app.db, "owner").length < WATCHLIST_LIMITS.max;
      i++
    ) {
      addWatchlistTitle(app.db, "owner", {
        type: "movie",
        catalogId: `tt5${i}`,
        title: `T${i}`,
      });
    }
    const full = await call("POST", "/watchlist", {
      cookie: owner,
      body: { item: { type: "movie", catalogId: "tt8888", title: "One more" } },
    });
    expect(full.status).toBe(409);
    expect(full.json).toEqual({ error: "watchlist_full" });
    for (const i of listWatchlist(app.db, "owner").filter((x) =>
      x.title.startsWith("T"),
    )) {
      removeWatchlistItem(app.db, "owner", i.id);
    }
    expect(
      (
        await call("POST", "/watchlist", {
          cookie: sam.cookie,
          body: { item: { catalogId: "nope" } },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("DELETE", `/watchlist/${added.json.id}`, {
          cookie: sam.cookie,
        })
      ).status,
    ).toBe(204);
    const list = await call("GET", "/watchlist", { cookie: sam.cookie });
    expect(list.json.map((i: WatchlistItem) => i.title)).toEqual([
      "Film",
      "clip.mp4",
    ]);
    expect(list.text).not.toContain("example.com");
    // Another account (even the platform owner) can't see, open or remove them
    const ownerList = await call("GET", "/watchlist", { cookie: owner });
    expect(ownerList.json.map((i: WatchlistItem) => i.title)).toEqual([
      "Owner's",
    ]);
    expect(
      (await call("DELETE", `/watchlist/${film.id}`, { cookie: owner })).status,
    ).toBe(404);
    expect(
      (await call("POST", `/watchlist/${link.id}/open`, { cookie: owner }))
        .status,
    ).toBe(404);
    expect(
      (await call("DELETE", "/watchlist/..%2Fx", { cookie: sam.cookie }))
        .status,
    ).toBe(400);
    // A title opens an empty room hosted by the caller (the client opens the picker there)
    const opened = await call("POST", `/watchlist/${film.id}/open`, {
      cookie: sam.cookie,
    });
    expect(opened.status).toBe(200);
    expect(opened.json).toEqual({ roomId: expect.any(String), open: true });
    const made = app.rooms.get("/" + opened.json.roomId)!;
    expect(made.hostUserId).toBe(sam.id);
    expect(made.video).toBeFalsy();
    expect(listWatchlist(app.db, sam.id)).toHaveLength(2);
    // The room limit counts
    const limited = await call("POST", `/watchlist/${link.id}/open`, {
      cookie: sam.cookie,
    });
    expect(limited.status).toBe(403);
    expect(limited.json).toEqual({ error: "room_limit", limit: 1 });
    await call("DELETE", `/rooms/${opened.json.roomId}`, {
      cookie: sam.cookie,
    });
    // A link plays in the new room (paused) and leaves the list; the answer has no URL
    const played = await call("POST", `/watchlist/${link.id}/open`, {
      cookie: sam.cookie,
    });
    expect(played.status).toBe(200);
    expect(played.text).not.toContain("example.com");
    expect(played.json.open).toBe(false);
    const linkRoom = app.rooms.get("/" + played.json.roomId)!;
    expect(linkRoom.video).toBe("https://example.com/secret/clip.mp4");
    expect(linkRoom.paused).toBe(true);
    expect(listWatchlist(app.db, sam.id).map((i) => i.title)).toEqual(["Film"]);
    expect(
      (await call("DELETE", `/watchlist/${film.id}`, { cookie: sam.cookie }))
        .status,
    ).toBe(204);
    expect(
      (await call("DELETE", `/watchlist/${film.id}`, { cookie: sam.cookie }))
        .status,
    ).toBe(404);
    // Deleting the account deletes its list
    addWatchlistTitle(app.db, sam.id, {
      type: "movie",
      catalogId: "tt3",
      title: "Again",
    });
    expect(
      (await call("DELETE", `/admin/users/${sam.id}`, { cookie: owner }))
        .status,
    ).toBe(200);
    expect(listWatchlist(app.db, sam.id)).toEqual([]);
  });

  it("Home opens Continue watching and Watch later in a room the caller controls, and only there", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
      MAX_ROOMS_PER_USER: 2,
    });
    const owner = await login();
    const sam = await invite(owner, "sam");
    const samsRoom = (await call("POST", "/createRoom", { cookie: sam.cookie }))
      .json.name as string;
    const ownersRoom = (await call("POST", "/createRoom", { cookie: owner }))
      .json.name as string;
    const historyRoom = (
      await call("POST", "/createRoom", { cookie: sam.cookie })
    ).json.name as string;
    const url = "https://example.com/secret/movie.mp4";
    upsertHistory(app.db, {
      ...describeHistoryItem(url, null)!,
      title: "The Movie",
      roomId: historyRoom,
      url,
      meta: null,
      position: 100,
      duration: 1000,
      finished: false,
    });
    const [item] = (await call("GET", "/history", { cookie: sam.cookie })).json;
    const resume = (cookie: string | undefined, roomId: unknown) =>
      call("POST", `/history/${item.id}/resume`, {
        cookie,
        body: { roomId },
      });
    // Guests and anonymous callers never get that far
    expect((await resume(undefined, samsRoom.slice(1))).status).toBe(401);
    // Someone else's room: refused; unknown or malformed ones too
    expect((await resume(sam.cookie, ownersRoom.slice(1))).json).toEqual({
      error: "forbidden",
    });
    expect((await resume(sam.cookie, ownersRoom.slice(1))).status).toBe(403);
    expect((await resume(sam.cookie, "no-such-room")).status).toBe(404);
    expect((await resume(sam.cookie, "../x")).status).toBe(400);
    expect((await resume(sam.cookie, 5)).status).toBe(400);
    expect(app.rooms.get(ownersRoom)!.video).toBeFalsy();
    // Their own room: it switches there (nobody in it: paused at the saved position); the entry moves along.
    // At the room limit too: no new room is made
    const ok = await resume(sam.cookie, samsRoom.slice(1));
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ roomId: samsRoom.slice(1) });
    expect(ok.text).not.toContain("example.com");
    const room = app.rooms.get(samsRoom)!;
    expect(room.video).toBe(url);
    expect(room.videoTS).toBe(100);
    expect(room.paused).toBe(true);
    const moved = (await call("GET", "/history", { cookie: sam.cookie })).json;
    expect(moved.map((h: HistoryItem) => h.roomId)).toEqual([samsRoom]);
    // With people in the room it plays for them, with a chat line that has the title, never the URL
    room.roster.push({ id: "someone" });
    const again = await call("POST", `/history/${moved[0].id}/resume`, {
      cookie: sam.cookie,
      body: { roomId: samsRoom.slice(1) },
    });
    expect(again.status).toBe(200);
    expect(room.paused).toBe(false);
    expect(room.chat.at(-1)).toMatchObject({
      id: "",
      cmd: "nowPlaying",
      msg: JSON.stringify({ via: "home", title: "The Movie" }),
    });
    room.roster.splice(0);

    // Watch later: a title only checks the room (the client opens the picker there), a link plays there
    const film = addWatchlistTitle(app.db, sam.id, {
      type: "movie",
      catalogId: "tt1",
      title: "Film",
    }).item!;
    const link = addWatchlistLink(app.db, sam.id, {
      url: "https://example.com/secret/clip.mp4",
      title: "clip.mp4",
      poster: null,
    }).item!;
    const open = (id: string, cookie: string | undefined, roomId: unknown) =>
      call("POST", `/watchlist/${id}/open`, { cookie, body: { roomId } });
    expect((await open(film.id, undefined, samsRoom.slice(1))).status).toBe(
      401,
    );
    expect((await open(film.id, sam.cookie, ownersRoom.slice(1))).status).toBe(
      403,
    );
    expect((await open(link.id, sam.cookie, ownersRoom.slice(1))).status).toBe(
      403,
    );
    expect((await open(film.id, sam.cookie, "nope-room")).status).toBe(404);
    expect(listWatchlist(app.db, sam.id)).toHaveLength(2);
    const titled = await open(film.id, sam.cookie, samsRoom.slice(1));
    expect(titled.json).toEqual({ roomId: samsRoom.slice(1), open: true });
    expect(room.video).toBe(url);
    const linked = await open(link.id, sam.cookie, samsRoom.slice(1));
    expect(linked.json).toEqual({ roomId: samsRoom.slice(1), open: false });
    expect(linked.text).not.toContain("example.com");
    expect(room.video).toBe("https://example.com/secret/clip.mp4");
    expect(listWatchlist(app.db, sam.id).map((i) => i.title)).toEqual(["Film"]);
    // The platform owner can control every room
    const ownerFilm = addWatchlistTitle(app.db, "owner", {
      type: "movie",
      catalogId: "tt2",
      title: "Owner film",
    }).item!;
    expect((await open(ownerFilm.id, owner, samsRoom.slice(1))).json).toEqual({
      roomId: samsRoom.slice(1),
      open: true,
    });
  });

  it("decides who may become a host (Room.hostPolicy) and can disconnect an account", async () => {
    const app = await start({
      ADMIN_PASSWORD: "hunter22",
      SESSION_SECRET: "s".repeat(32),
      MAX_ROOMS_PER_USER: 1,
    });
    const sam = await invite(await login(), "sam");
    expect(Room.hostPolicy!(sam.id)).toBeNull();
    await call("POST", "/createRoom", { cookie: sam.cookie });
    expect(Room.hostPolicy!(sam.id)).toBe(
      "They already host 1 rooms, the most a member can.",
    );
    expect(Room.hostPolicy!("owner")).toBeNull();
    expect(Room.hostPolicy!("nobody")).toBe("That account can't host rooms.");
    const { setUserDisabled } = await import("./utils/users.ts");
    setUserDisabled(app.db, sam.id, true);
    expect(Room.hostPolicy!(sam.id)).toBe("That account can't host rooms.");
    expect(app.disconnectUser(sam.id)).toBe(0);
    expect(app.roomAuth.getUser(sam.cookie)).toBeNull();
  });

  it("open mode: everyone is the platform owner without limits", async () => {
    const app = await start({ MAX_ROOMS_PER_USER: 1 });
    for (let i = 0; i < 2; i++) {
      expect((await call("POST", "/createRoom")).status).toBe(200);
    }
    expect(Room.hostPolicy!("owner")).toBeNull();
    expect(app.roomAuth.getUser(undefined)).toMatchObject({
      id: "owner",
      platformOwner: true,
    });
  });

  // Deleting one: corruptRoom.test.ts
  it("doesn't open a room whose stored data is corrupt", async () => {
    const app = await start();
    app.db
      .prepare(
        "INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt) VALUES (?, ?, ?, ?)",
      )
      .run("/broken-room", "{not json", Date.now(), Date.now());
    expect(app.loadRoom("/broken-room")).toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe("POST /createRoom", () => {
  it("creates and saves a room", async () => {
    const app = await start();
    const r = await call("POST", "/createRoom");
    expect(r.status).toBe(200);
    expect(r.json.name).toMatch(/^\/[a-z]+-[a-z]+-[a-z]+$/);
    expect(app.rooms.get(r.json.name)).toBeInstanceOf(Room);
    expect(getRoom(app.db, r.json.name)).toBeDefined();
  });

  it("preloads a video (paused) and queues the valid playlist items in order", async () => {
    const app = await start();
    const r = await call("POST", "/createRoom", {
      body: {
        video: "https://example.com/a.mp4",
        playlist: [
          "https://example.com/b.mp4",
          42,
          "",
          "x".repeat(20001),
          "https://example.com/c.mp4",
        ],
      },
    });
    const room = app.rooms.get(r.json.name)!;
    expect(room.video).toBe("https://example.com/a.mp4");
    expect(room.paused).toBe(true);
    await vi.waitFor(() => expect(room.playlist).toHaveLength(2));
    expect(room.playlist.map((p) => p.url)).toEqual([
      "https://example.com/b.mp4",
      "https://example.com/c.mp4",
    ]);
  });

  it("starts on a YouTube playlist's first video with the rest queued", async () => {
    setYoutubeClient({
      apiKey: "",
      fetchFn: (async () =>
        new Response(
          playlistPageHtml("Mix", [lockup(vid("a")), lockup(vid("b"))]),
        )) as typeof fetch,
    });
    try {
      const app = await start();
      const r = await call("POST", "/createRoom", {
        body: { video: "https://www.youtube.com/playlist?list=PLhome" },
      });
      const room = app.rooms.get(r.json.name)!;
      expect(room.video).toBe(`https://www.youtube.com/watch?v=${vid("a")}`);
      expect(room.playlist.map((p) => p.url)).toEqual([
        `https://www.youtube.com/watch?v=${vid("b")}`,
      ]);
      // A YouTube link that isn't a video opens an empty room
      const page = await call("POST", "/createRoom", {
        body: { video: "https://www.youtube.com/@someone" },
      });
      expect(page.status).toBe(200);
      expect(app.rooms.get(page.json.name)!.video).toBeFalsy();
    } finally {
      clearPlaylistCache();
    }
  });

  it("answers 503 when no free room name is found", async () => {
    const app = await start();
    moniker.makeRoomName.mockReturnValue("taken-room-name");
    app.createNewRoom();
    // Every attempt picks the same, taken name
    const r = await call("POST", "/createRoom");
    expect(r.status).toBe(503);
    expect(r.json).toEqual({ error: "could not allocate a room name" });
    expect(moniker.makeRoomName).toHaveBeenCalledTimes(6);
  });
});

describe("DELETE /rooms/:roomId", () => {
  it("deletes a room and forgets it", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    const r = await call("DELETE", "/rooms" + room.roomId);
    expect(r.status).toBe(204);
    expect(app.rooms.has(room.roomId)).toBe(false);
    expect(getRoom(app.db, room.roomId)).toBeUndefined();
  });

  it("validates the id and 404s unknown rooms", async () => {
    await start();
    expect((await call("DELETE", "/rooms/bad%20id")).status).toBe(400);
    expect((await call("DELETE", "/rooms/" + "a".repeat(201))).status).toBe(
      400,
    );
    expect((await call("DELETE", "/rooms/nope")).json).toEqual({
      error: "not_found",
    });
  });

  it("answers 500 when the room can't be deleted", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    vi.spyOn(room, "deleteRoom").mockReturnValue(false);
    const r = await call("DELETE", "/rooms" + room.roomId);
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "delete_failed" });
  });
});

describe("subtitles", () => {
  it("stores a text/plain upload and serves it gzipped with safe headers", async () => {
    await start();
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
    const up = await call("POST", "/subtitle", { text: srt });
    const hash = createHash("sha256").update(srt).digest("hex");
    expect(up.json).toEqual({ hash });
    const resp = await realFetch(`${base}/subtitle/${hash}`);
    expect(resp.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(resp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(resp.headers.get("content-security-policy")).toContain("sandbox");
    expect(await resp.text()).toBe(srt);
  });

  it("limits uploads per address", async () => {
    await start();
    const upload = () => call("POST", "/subtitle", { text: "abc" });
    for (let i = 0; i < SUBTITLE_UPLOADS_MAX; i++) {
      expect((await upload()).status).toBe(200);
    }
    const limited = await upload();
    expect(limited.status).toBe(429);
    expect(limited.json).toEqual({
      error: "rate_limited",
      retryAfter: expect.any(Number),
    });
  });

  it("rejects empty or non-text uploads", async () => {
    await start();
    expect((await call("POST", "/subtitle", { text: "" })).status).toBe(400);
    expect((await call("POST", "/subtitle", { body: { a: 1 } })).status).toBe(
      400,
    );
  });

  it("404s malformed and unknown hashes", async () => {
    await start();
    expect((await call("GET", "/subtitle/xyz")).status).toBe(404);
    expect((await call("GET", "/subtitle/" + "b".repeat(64))).status).toBe(404);
  });

  it("prunes expired subtitles", async () => {
    const app = await start();
    saveSubtitle(app.db, "c".repeat(64), Buffer.from("x"), -1000);
    app.prune();
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM subtitles").get()).toEqual(
      { n: 0 },
    );
  });

  it("logs instead of throwing when pruning fails", async () => {
    const app = await start();
    app.db.close();
    expect(() => app.prune()).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(
      "[pruneSubtitles] failed:",
      expect.anything(),
    );
  });
});

describe("OpenSubtitles", () => {
  it("reports whether it's configured", async () => {
    await start();
    expect((await call("GET", "/searchSubtitles/status")).json).toEqual({
      configured: false,
    });
    expect((await call("GET", "/searchSubtitles?title=x")).status).toBe(503);
    expect((await call("GET", "/downloadSubtitles?file_id=1")).status).toBe(
      503,
    );
  });

  it("searches by title (URL-encoded) and returns the data array", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    expect((await call("GET", "/searchSubtitles/status")).json).toEqual({
      configured: true,
    });
    outside.mockResolvedValue(Response.json({ data: [{ id: "1" }] }));
    const r = await call("GET", "/searchSubtitles?title=Law%20%26%20Order");
    expect(r.json).toEqual([{ id: "1" }]);
    expect(outside.mock.calls[0][0]).toContain("query=Law+%26+Order");
  });

  it("returns [] without a title, on a network error, or without data", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    expect((await call("GET", "/searchSubtitles")).json).toEqual([]);
    expect(outside).not.toHaveBeenCalled();
    outside.mockRejectedValueOnce(new Error("down"));
    expect((await call("GET", "/searchSubtitles?title=x")).json).toEqual([]);
    outside.mockResolvedValueOnce(Response.json({}));
    expect((await call("GET", "/searchSubtitles?title=x")).json).toEqual([]);
  });

  it("passes OpenSubtitles' error on as a 502", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    outside.mockResolvedValue(
      Response.json(
        { message: "You cannot consume this service" },
        { status: 403 },
      ),
    );
    const r = await call("GET", "/searchSubtitles?title=x");
    expect(r.status).toBe(502);
    expect(r.json).toEqual({
      error: "opensubtitles_error",
      status: 403,
      message: expect.stringContaining("You cannot consume this service"),
    });
  });

  it("downloads a subtitle and caches it locally", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    outside
      .mockResolvedValueOnce(
        Response.json({ link: "https://dl.example.com/s.srt" }),
      )
      .mockResolvedValueOnce(new Response("subtitle body"));
    const r = await call("GET", "/downloadSubtitles?file_id=42");
    const hash = createHash("sha256").update("subtitle body").digest("hex");
    expect(r.json).toEqual({ link: "/subtitle/" + hash });
    expect(JSON.parse(String(outside.mock.calls[0][1]?.body))).toEqual({
      file_id: 42,
    });
    expect((await call("GET", "/subtitle/" + hash)).text).toBe("subtitle body");
  });

  it("validates file_id", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    for (const id of ["", "abc", "-1", "1.5", "0"]) {
      expect(
        (await call("GET", "/downloadSubtitles?file_id=" + id)).status,
      ).toBe(400);
    }
  });

  it("answers 502 when OpenSubtitles or the file download fails", async () => {
    await start({ OPENSUBTITLES_KEY: "k" });
    outside.mockResolvedValueOnce(new Response("quota", { status: 406 }));
    const quota = await call("GET", "/downloadSubtitles?file_id=1");
    expect(quota.status).toBe(502);
    expect(quota.json).toMatchObject({ status: 406, message: "quota" });

    outside
      .mockResolvedValueOnce(
        Response.json({ link: "https://dl.example.com/s" }),
      )
      .mockResolvedValueOnce(new Response("gone", { status: 410 }));
    const gone = await call("GET", "/downloadSubtitles?file_id=1");
    expect(gone.status).toBe(502);
    expect(gone.json).toEqual({ error: "subtitle download failed" });
  });
});

describe("YouTube", () => {
  it("searches", async () => {
    await start();
    youtube.searchYoutube.mockResolvedValue([{ url: "u" }]);
    expect((await call("GET", "/youtube?q=cats")).json).toEqual([{ url: "u" }]);
    expect(youtube.searchYoutube).toHaveBeenCalledWith("cats");
  });

  it("answers 400 for a missing or bad query and 500 for a failed search", async () => {
    await start();
    for (const q of [
      "",
      "?q=",
      "?q=%20%20",
      "?q=a&q=b",
      "?q=" + "a".repeat(501),
    ]) {
      const bad = await call("GET", "/youtube" + q);
      expect(bad.status, q).toBe(400);
      expect(bad.json).toEqual({ error: "invalid_params" });
    }
    expect(youtube.searchYoutube).not.toHaveBeenCalled();
    youtube.searchYoutube.mockRejectedValue(new Error("quota"));
    const r = await call("GET", "/youtube?q=x");
    expect(r.status).toBe(500);
    expect(r.json).toEqual({ error: "youtube error" });
  });

  it("lists playlists", async () => {
    await start();
    youtube.youtubePlaylist.mockResolvedValueOnce([{ url: "a" }]);
    expect((await call("GET", "/youtubePlaylist/PL1")).json).toEqual([
      { url: "a" },
    ]);
    youtube.youtubePlaylist.mockRejectedValueOnce(new Error("x"));
    expect((await call("GET", "/youtubePlaylist/PL1")).status).toBe(500);
  });
});

describe("addons", () => {
  it("mounts the addon router and wires the next-episode resolver", async () => {
    await start();
    expect((await call("GET", "/addon/status")).json).toEqual({
      streams: false,
    });
    expect(Room.nextEpisodeResolver).toBeNull();
  });

  it("enables streams with a manifest URL", async () => {
    await start({
      AIOSTREAMS_MANIFEST_URL:
        "https://aio.example.com/stremio/u/c/manifest.json",
    });
    expect((await call("GET", "/addon/status")).json).toEqual({
      streams: true,
    });
    expect(Room.nextEpisodeResolver).toBeTypeOf("function");
  });
});

describe("history", () => {
  it("resumes into a new room, paused at the saved position", async () => {
    const app = await start();
    const old = app.createNewRoom()!;
    const url = "https://example.com/m.mp4";
    upsertHistory(app.db, {
      ...describeHistoryItem(url, null)!,
      roomId: old.roomId,
      url,
      meta: null,
      position: 120,
      duration: 3600,
      finished: false,
    });
    const list = await call("GET", "/history");
    expect(list.json).toHaveLength(1);
    const r = await call("POST", `/history/${list.json[0].id}/resume`);
    expect(r.status).toBe(200);
    const room = app.rooms.get("/" + r.json.roomId)!;
    expect(room.video).toBe("https://example.com/m.mp4");
    expect(room.videoTS).toBe(120);
    expect(room.paused).toBe(true);
    expect(getRoom(app.db, room.roomId)).toBeDefined();
  });
});

describe("history resume without a free room name", () => {
  it("answers 503", async () => {
    const app = await start();
    const old = app.createNewRoom()!;
    const url = "https://example.com/m.mp4";
    upsertHistory(app.db, {
      ...describeHistoryItem(url, null)!,
      roomId: old.roomId,
      url,
      meta: null,
      position: 120,
      duration: 3600,
      finished: false,
    });
    const [item] = (await call("GET", "/history")).json;
    moniker.makeRoomName.mockReturnValue(old.roomId.slice(1));
    const r = await call("POST", `/history/${item.id}/resume`);
    expect(r.status).toBe(503);
  });
});

describe("HLS proxy", () => {
  it("rewrites VOD playlists so segments go through the proxy", async () => {
    await start();
    ssrf.safeFetch.mockResolvedValue(
      new Response("#EXTM3U\nseg1.ts\nseg2.ts\n"),
    );
    const r = await call("GET", "/proxy/v/index-dvr.m3u8?host=cdn.example.com");
    expect(r.headers.get("content-type")).toContain("mpegurl");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.text).toBe(
      "#EXTM3U\nseg1.ts?host=cdn.example.com\nseg2.ts?host=cdn.example.com\n#EXT-X-ENDLIST",
    );
    expect(String(ssrf.safeFetch.mock.calls[0][0])).toBe(
      "https://cdn.example.com/v/index-dvr.m3u8",
    );
  });

  it("passes live playlists through", async () => {
    await start();
    ssrf.safeFetch.mockResolvedValue(new Response("#EXTM3U\nlive.ts"));
    const r = await call("GET", "/proxy/live/x.m3u8?host=cdn.example.com");
    expect(r.text).toBe("#EXTM3U\nlive.ts");
  });

  it("serves segments as bytes", async () => {
    await start();
    ssrf.safeFetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const r = await call("GET", "/proxy/v/seg1.ts?host=cdn.example.com");
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect([...r.buf]).toEqual([1, 2, 3]);
  });

  it("404s other files", async () => {
    await start();
    expect(
      (await call("GET", "/proxy/v/file.mp4?host=cdn.example.com")).status,
    ).toBe(404);
    expect(ssrf.safeFetch).not.toHaveBeenCalled();
  });

  it("refuses hosts that aren't plain public hostnames", async () => {
    await start();
    for (const host of [
      "",
      "cdn.example.com:8080",
      "user@cdn.example.com",
      "cdn.example.com/evil",
      "localhost",
      "127.0.0.1",
    ]) {
      const r = await call(
        "GET",
        "/proxy/v/a.m3u8?host=" + encodeURIComponent(host),
      );
      expect(r.status, host).toBe(host === "127.0.0.1" ? 502 : 400);
    }
    // An IP literal parses as a hostname but is refused by the SSRF guard
    expect(ssrf.safeFetch).not.toHaveBeenCalled();
  });

  it("refuses hosts the URL parser rewrites (IPv4 shorthands)", async () => {
    await start();
    // "127.1" and "0x7f.0.0.1" look like hostnames but parse as 127.0.0.1
    for (const host of ["127.1", "0x7f.0.0.1"]) {
      const r = await call("GET", "/proxy/a.m3u8?host=" + host);
      expect(r.status, host).toBe(400);
    }
    expect(ssrf.safeFetch).not.toHaveBeenCalled();
  });

  it("answers 502 when the upstream fetch fails", async () => {
    await start();
    ssrf.safeFetch.mockRejectedValue(new Error("Blocked address 10.0.0.1"));
    const r = await call("GET", "/proxy/a.m3u8?host=cdn.example.com");
    expect(r.status).toBe(502);
  });

  it("cuts the segment off when the upstream fails halfway", async () => {
    await start();
    let sent = false;
    ssrf.safeFetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(c) {
            if (sent) {
              c.error(new Error("reset"));
            } else {
              sent = true;
              c.enqueue(new Uint8Array([1]));
            }
          },
        }),
      ),
    );
    await expect(
      call("GET", "/proxy/a.ts?host=cdn.example.com"),
    ).rejects.toThrow();
  });

  it("limits how much of a playlist it reads", async () => {
    await start();
    ssrf.safeFetch.mockResolvedValue(new Response("#EXTM3U"));
    await call("GET", "/proxy/x.m3u8?host=cdn.example.com");
    await call("GET", "/proxy/index-dvr.m3u8?host=cdn.example.com");
    for (const c of ssrf.safeFetch.mock.calls) {
      expect(c[2].maxContentLength).toBeLessThan(5 * 1024 * 1024);
    }
  });
});

describe("Socket.IO admission", () => {
  it("loads a stored room into memory when a socket asks for it", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    room.saveRoom();
    room.destroy();
    app.rooms.delete(room.roomId);
    const { io: ioClient } = await import("socket.io-client");
    const socket = ioClient(base + room.roomId, {
      transports: ["websocket"],
      query: {
        roomId: room.roomId.slice(1),
        clientId: crypto.randomUUID(),
      },
      auth: { sessionId: "x".repeat(32) },
      forceNew: true,
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("connect_error", reject);
    });
    expect(app.rooms.has(room.roomId)).toBe(true);
    // disconnectUser drops every socket of an account (open mode: everyone is "owner")
    const gone = new Promise((r) => socket.once("disconnect", r));
    expect(app.disconnectUser("owner")).toBe(1);
    await gone;
    socket.disconnect();
  });
});

describe("lifecycle helpers", () => {
  it("persists rooms with people in them", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    room.roster.push({ id: "u1" });
    room.video = "https://example.com/v.mp4";
    app.persist();
    expect(JSON.parse(getRoom(app.db, room.roomId)!.data!).video).toBe(
      "https://example.com/v.mp4",
    );
  });

  it("logs a failing save loop instead of throwing", async () => {
    const app = await start();
    app.rooms.set("/bad", {
      roster: [{ id: "x" }],
      get lastUpdateTime() {
        throw new Error("boom");
      },
      set lastUpdateTime(_v) {
        throw new Error("boom");
      },
    } as unknown as Room);
    expect(() => app.persist()).not.toThrow();
    app.rooms.delete("/bad");
  });

  it("sweeps inactive rooms", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    room.lastUpdateTime = new Date(Date.now() - 100 * 86400000);
    room.saveRoom();
    room.destroy();
    app.rooms.delete(room.roomId);
    app.sweepRooms(60);
    expect(getRoom(app.db, room.roomId)).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith("deleted %d inactive rooms", 1);
  });

  it("logs a failing sweep instead of throwing", async () => {
    const app = await start();
    app.db.close();
    expect(() => app.sweepRooms(60)).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(
      "[sweepInactiveRooms] failed:",
      expect.anything(),
    );
  });

  it("saves every room and closes the database", async () => {
    const app = await start();
    const room = app.createNewRoom()!;
    room.video = "https://example.com/z.mp4";
    app.saveAndClose();
    expect(() => app.db.prepare("SELECT 1")).toThrow();
    // A second close fails and is only logged
    app.saveAndClose();
    expect(console.warn).toHaveBeenCalledWith(
      "[shutdown] closing the database failed:",
      expect.anything(),
    );
  });
});

describe("gunzip helper sanity", () => {
  it("stores subtitles gzipped in the database", async () => {
    const app = await start();
    const up = await call("POST", "/subtitle", { text: "abc" });
    const row = app.db
      .prepare("SELECT data FROM subtitles WHERE hash = ?")
      .get(up.json.hash) as { data: Uint8Array };
    expect(gunzipSync(row.data).toString()).toBe("abc");
  });
});

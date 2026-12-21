// GET /rooms/:roomId/download (server/videoDownload.ts) on the real app: who may download, which videos count as
// AIOStreams streams, Range passthrough, the redirect to the CDN, and that the stream URL never leaks.
import dns from "node:dns";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import defaultConfig from "./config.ts";
import { createApp, type AppConfig } from "./app.ts";
import { openDatabase } from "./utils/db.ts";
import { insertUser } from "./utils/users.ts";
import { hashPasswordSync } from "./utils/passwords.ts";
import { Room } from "./room.ts";

const MANIFEST =
  "https://aio.example.com/stremio/uuid-1/CONFIGSECRET/manifest.json";
const STREAM =
  "https://aio.example.com/api/v1/debrid/playback/SECRETBLOB123/Big.Movie.2020.1080p.mkv";
const SECRET_URL = STREAM + "#wp-name=Big%20Movie%20%C2%B7%20%C3%89t%C3%A9";
const LEAK =
  /aio\.example\.com|cdn\.example\.com|SECRETBLOB|CONFIGSECRET|playback/;

let buildDir: string;
let ctx: ReturnType<typeof createApp> | undefined;
let base = "";
let owner = "";
const realFetch = globalThis.fetch;
/** Fake upstreams by URL prefix; anything else goes to the real fetch (our own server) */
let upstream: (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response> | null;
const upstreamCalls: { url: string; init?: RequestInit }[] = [];

beforeEach(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-build-"));
  fs.writeFileSync(path.join(buildDir, "index.html"), "<!doctype html>SPA");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  upstreamCalls.length = 0;
  upstream = () => null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/^https:\/\/(aio|cdn)\.example\.com\//.test(url)) {
      upstreamCalls.push({ url, init });
      const resp = await upstream(url, init);
      if (resp) {
        return resp;
      }
      throw new Error(`no fake upstream for ${url}`);
    }
    return realFetch(input, init);
  });
  // safeFetch resolves the CDN's host: pretend it's public
  vi.spyOn(dns.promises, "lookup").mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
  ] as never);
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
      // already closed
    }
  }
  ctx = undefined;
  Room.onDeleted = null;
  Room.onAccountJoin = null;
  Room.hostPolicy = null;
  Room.isAioStream = null;
  Room.ghostSpectate = false;
  fs.rmSync(buildDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function login(username: string, password: string) {
  const resp = await realFetch(base + "/login", {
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
    AIOSTREAMS_MANIFEST_URL: MANIFEST,
    NODE_ENV: "test",
    BUILD_DIRECTORY: buildDir,
    ...overrides,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  owner = await login("admin", "hunter22");
  return ctx;
}

async function member(id: string, username: string) {
  insertUser(
    ctx!.db,
    { id, username, passwordHash: hashPasswordSync(username + "-password") },
    1000,
  );
  return login(username, username + "-password");
}

async function createRoom(cookie: string) {
  const resp = await realFetch(base + "/createRoom", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}",
  });
  expect(resp.status).toBe(200);
  return ((await resp.json()) as { name: string }).name;
}

let handOuts = 0;
/** AIOStreams hands `url` out through the real streams route (that's what makes it downloadable) */
async function handOut(url: string) {
  const previous = upstream;
  upstream = (u, init) =>
    u.includes("/stream/")
      ? Response.json({ streams: [{ url, name: "1080p" }] })
      : previous(u, init);
  try {
    // A new id each time, so the streams cache never answers instead
    await realFetch(`${base}/addon/streams/movie/tt${1000000 + ++handOuts}`, {
      headers: { Cookie: owner },
    });
  } finally {
    upstream = previous;
    // Only the download's own calls matter to the tests
    upstreamCalls.length = 0;
  }
}

/** A room hosted by a member, playing `video` (handed out by AIOStreams first unless `handedOut` is false) */
async function roomPlaying(
  video: string,
  meta: VideoMeta | null = null,
  handedOut = true,
) {
  if (handedOut) {
    await handOut(video.split("#")[0]);
  }
  const sam = await member("u-sam", "sam");
  const roomId = await createRoom(sam);
  ctx!.rooms.get(roomId)!.cmdHost(null, video, meta);
  return { sam, roomId, room: ctx!.rooms.get(roomId)! };
}

const download = (
  roomId: string,
  cookie: string | null,
  headers: Record<string, string> = {},
  query = "",
) =>
  realFetch(`${base}/rooms${roomId}/download${query}`, {
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });

const BODY = "0123456789abcdefghijklmnopqrstuvwxyz";
/** A CDN-like file server: honours Range, sends lengths and ranges */
const fileServer = (url: string, init?: RequestInit) => {
  const range = new Headers(init?.headers).get("range");
  const m = range && /^bytes=(\d+)-(\d*)$/.exec(range);
  if (m) {
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : BODY.length - 1;
    if (from >= BODY.length) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${BODY.length}` },
      });
    }
    return new Response(BODY.slice(from, to + 1), {
      status: 206,
      headers: {
        "Content-Type": "video/x-matroska",
        "Content-Length": String(to - from + 1),
        "Content-Range": `bytes ${from}-${to}/${BODY.length}`,
        "Accept-Ranges": "bytes",
        ETag: '"v1"',
        // Never passed on
        "Set-Cookie": "upstream=1",
        "X-Upstream-Url": url,
      },
    });
  }
  return new Response(BODY, {
    headers: {
      "Content-Type": "video/x-matroska",
      "Content-Length": String(BODY.length),
      "Accept-Ranges": "bytes",
      "X-Upstream-Url": url,
    },
  });
};

const headerText = (resp: Response) =>
  [...resp.headers.entries()].map(([k, v]) => `${k}: ${v}`).join("\n");

const audits = () =>
  ctx!.db
    .prepare(
      "SELECT kind, actorId, roomId, detail FROM audit_events WHERE kind = 'room.download'",
    )
    .all() as {
    kind: string;
    actorId: string;
    roomId: string;
    detail: string;
  }[];

describe("GET /rooms/:roomId/download", () => {
  it("streams the room's AIOStreams video to its host as a named attachment", async () => {
    await start();
    upstream = fileServer;
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(200);
    const body = await resp.text();
    expect(body).toBe(BODY);
    expect(resp.headers.get("content-disposition")).toBe(
      `attachment; filename="Big Movie _ Ete.mkv"; filename*=UTF-8''Big%20Movie%20%C2%B7%20%C3%89t%C3%A9.mkv`,
    );
    expect(resp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(resp.headers.get("content-type")).toBe("video/x-matroska");
    expect(resp.headers.get("content-length")).toBe(String(BODY.length));
    expect(resp.headers.get("accept-ranges")).toBe("bytes");
    expect(resp.headers.get("cache-control")).toBe("no-store");
    expect(resp.headers.get("x-upstream-url")).toBeNull();
    expect(headerText(resp)).not.toMatch(LEAK);
    // The upstream got the URL without the display-name fragment
    expect(upstreamCalls.map((c) => c.url)).toEqual([STREAM]);
    expect(audits()).toEqual([
      {
        kind: "room.download",
        actorId: "u-sam",
        roomId,
        detail: "Big Movie · Été",
      },
    ]);
  });

  it("is for the room's host and the platform owner only", async () => {
    await start();
    upstream = fileServer;
    const { roomId, room } = await roomPlaying(SECRET_URL);
    // The platform owner controls every room
    expect((await download(roomId, owner)).status).toBe(200);
    // Another member
    const alex = await member("u-alex", "alex");
    const other = await download(roomId, alex);
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ error: "forbidden" });
    // Anonymous, and a guest with a grant for the room: not accounts
    expect((await download(roomId, null)).status).toBe(401);
    const join = await realFetch(base + "/rooms" + roomId + "/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: room.access.password }),
    });
    const guest = join.headers.getSetCookie()[0].split(";")[0];
    expect(guest).toMatch(/^wp_guest=/);
    expect((await download(roomId, guest)).status).toBe(401);
    // Only the owner's download reached upstream
    expect(upstreamCalls).toHaveLength(1);
  });

  it("answers 404 for an unknown room and 400 for a bad id", async () => {
    await start();
    expect((await download("/nope-nope", owner)).status).toBe(404);
    const bad = await realFetch(`${base}/rooms/${"x".repeat(201)}/download`, {
      headers: { Cookie: owner },
    });
    expect(bad.status).toBe(400);
  });

  it("loads a room that isn't in memory", async () => {
    await start();
    upstream = fileServer;
    const { sam, roomId, room } = await roomPlaying(SECRET_URL);
    room.saveRoom();
    room.destroy();
    ctx!.rooms.delete(roomId);
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(200);
    expect(await resp.text()).toBe(BODY);
  });

  it("refuses anything that isn't an AIOStreams stream, even with a display name", async () => {
    await start();
    upstream = fileServer;
    const { sam, roomId, room } = await roomPlaying(
      "https://v.example.com/movie.mp4#wp-name=Not%20AIOStreams",
      null,
      false,
    );
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(409);
    expect(await resp.json()).toEqual({ error: "not_downloadable" });
    // Even on the AIOStreams host itself: only URLs it handed out count
    room.cmdHost(null, SECRET_URL);
    expect(room.videoIsAioStream).toBe(false);
    expect((await download(roomId, sam)).status).toBe(409);
    room.cmdHost(null, "https://aio.example.com/api/v1/anything");
    expect((await download(roomId, sam)).status).toBe(409);
    room.cmdHost(null, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect((await download(roomId, sam)).status).toBe(409);
    room.cmdHost(null, "screenshare://abc@def");
    expect((await download(roomId, sam)).status).toBe(409);
    room.cmdHost(null, "");
    expect((await download(roomId, sam)).status).toBe(409);
    expect(upstreamCalls).toHaveLength(0);
  });

  it("refuses everything without AIOStreams configured", async () => {
    await start({ AIOSTREAMS_MANIFEST_URL: "" });
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    expect((await download(roomId, sam)).status).toBe(409);
  });

  it("counts streams AIOStreams handed out on another host, not others there", async () => {
    await start();
    const cdnStream = "https://cdn.example.com/dl/abc/Show.S01E02.mp4";
    upstream = (url) =>
      url.includes("/stream/")
        ? Response.json({ streams: [{ url: cdnStream, name: "1080p" }] })
        : fileServer(url);
    const streams = await realFetch(`${base}/addon/streams/movie/tt0111161`, {
      headers: { Cookie: owner },
    });
    expect(streams.status).toBe(200);
    const { sam, roomId, room } = await roomPlaying(
      cdnStream + "#wp-name=Show%20%C2%B7%20S01E02",
    );
    expect(room.videoIsAioStream).toBe(true);
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''Show%20%C2%B7%20S01E02.mp4",
    );
    room.cmdHost(null, "https://cdn.example.com/dl/other/Pasted.mp4");
    expect(room.videoIsAioStream).toBe(false);
    expect((await download(roomId, sam)).status).toBe(409);
  });

  it("keeps the decision when the room is saved and loaded again", async () => {
    await start();
    const { room } = await roomPlaying(SECRET_URL);
    const saved = JSON.parse(room.serialize());
    expect(saved.videoIsAioStream).toBe(true);
    // A stream from another host stays downloadable after a restart forgot the handed-out URLs
    Room.isAioStream = () => false;
    const reloaded = new Room(
      ctx!.io,
      ctx!.db,
      "/reloaded",
      JSON.stringify(saved),
    );
    expect(reloaded.videoIsAioStream).toBe(true);
    const old = new Room(
      ctx!.io,
      ctx!.db,
      "/old",
      JSON.stringify({ ...saved, videoIsAioStream: undefined }),
    );
    expect(old.videoIsAioStream).toBe(false);
    reloaded.destroy();
    old.destroy();
  });

  it("?check=1 answers without touching upstream", async () => {
    await start();
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const resp = await download(roomId, sam, {}, "?check=1");
    expect(resp.status).toBe(200);
    expect(await resp.json()).toEqual({ ok: true });
    expect(upstreamCalls).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it("passes Range through so downloads can resume", async () => {
    await start();
    upstream = fileServer;
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const resp = await download(roomId, sam, {
      Range: "bytes=10-19",
      "If-Range": '"v1"',
    });
    expect(resp.status).toBe(206);
    expect(await resp.text()).toBe(BODY.slice(10, 20));
    expect(resp.headers.get("content-range")).toBe(
      `bytes 10-19/${BODY.length}`,
    );
    expect(resp.headers.get("content-length")).toBe("10");
    expect(resp.headers.get("etag")).toBe('"v1"');
    expect(resp.headers.get("set-cookie")).toBeNull();
    const sent = new Headers(upstreamCalls[0].init?.headers);
    expect(sent.get("range")).toBe("bytes=10-19");
    expect(sent.get("if-range")).toBe('"v1"');
    expect(sent.get("accept-encoding")).toBe("identity");
    // A resumed range isn't a new download in the activity log
    expect(audits()).toHaveLength(0);

    const past = await download(roomId, sam, { Range: "bytes=999-" });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${BODY.length}`);
    // A malformed Range isn't sent on
    upstreamCalls.length = 0;
    const odd = await download(roomId, sam, { Range: "items=1-2" });
    expect(odd.status).toBe(200);
    expect(new Headers(upstreamCalls[0].init?.headers).get("range")).toBeNull();
  });

  it("follows the AIOStreams redirect to the CDN through the SSRF guard", async () => {
    await start();
    const cdn = "https://cdn.example.com/files/SECRETBLOB123/movie.mkv";
    upstream = (url) =>
      url.startsWith("https://aio.example.com/")
        ? new Response(null, { status: 307, headers: { Location: cdn } })
        : fileServer(url);
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(200);
    expect(await resp.text()).toBe(BODY);
    expect(upstreamCalls.map((c) => c.url)).toEqual([STREAM, cdn]);
    expect(upstreamCalls[0].init?.redirect).toBe("manual");
    expect(dns.promises.lookup).toHaveBeenCalledWith("cdn.example.com", {
      all: true,
    });
  });

  it("refuses a redirect to a private address", async () => {
    await start();
    upstream = () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest" },
      });
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const resp = await download(roomId, sam);
    expect(resp.status).toBe(502);
    expect(await resp.json()).toEqual({ error: "upstream_error" });
  });

  it("never puts the URL in errors or logs", async () => {
    await start();
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    upstream = async (url) => {
      throw new Error(`connect failed for ${url}`);
    };
    const failed = await download(roomId, sam);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toMatch(LEAK);
    upstream = (url) => new Response(`no such file ${url}`, { status: 404 });
    const missing = await download(roomId, sam);
    expect(missing.status).toBe(502);
    const text = await missing.text();
    expect(text).not.toMatch(LEAK);
    expect(headerText(missing)).not.toMatch(LEAK);
    const logged = [
      ...vi.mocked(console.warn).mock.calls,
      ...vi.mocked(console.log).mock.calls,
    ]
      .flat()
      .map(String)
      .join("\n");
    expect(logged).not.toMatch(LEAK);
    expect(logged).toContain("[download] failed");
    expect(audits()).toHaveLength(0);
  });

  it("stops the upstream request when the browser cancels", async () => {
    await start();
    let upstreamSignal: AbortSignal | undefined;
    upstream = (_url, init) => {
      upstreamSignal = init?.signal ?? undefined;
      let n = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull: async (c) => {
          await new Promise((r) => setTimeout(r, 5));
          c.enqueue(new TextEncoder().encode(`chunk ${n++}\n`));
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "video/mp4" },
      });
    };
    const { sam, roomId } = await roomPlaying(SECRET_URL);
    const ac = new AbortController();
    const resp = await realFetch(`${base}/rooms${roomId}/download`, {
      headers: { Cookie: sam },
      signal: ac.signal,
    });
    expect(resp.status).toBe(200);
    const reader = resp.body!.getReader();
    await reader.read();
    ac.abort();
    await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));
  });
});

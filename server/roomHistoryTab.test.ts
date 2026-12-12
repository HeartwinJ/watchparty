// The room's History tab over Socket.IO (room/history.ts): list (also for ghosts), play, queue, remove (room
// controls), never a URL in REC:history; and series progress for the accounts in the room.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { upsertHistory, describeHistoryItem } from "./utils/history.ts";
import { getSeriesProgress } from "./utils/seriesProgress.ts";
import { Room } from "./room.ts";

const ROOM = "/tab-room";
const SECRET = "eyFAKEBLOBsecretcredential";
const STREAM = `https://aio.example.com/api/v1/debrid/playback/${SECRET}/one.mkv#wp-name=Example%20Show`;
const PLAIN = "https://example.com/movie.mp4";
const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000001:1:2",
  imdbId: "tt0000001",
  season: 1,
  episode: 2,
  title: "Example Show",
  episodeTitle: "Second",
  poster: null,
  bingeGroup: null,
};

type Kind = "platform" | "member" | "other" | "guest";

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      const kind = s.handshake.query.kind as Kind;
      s.data.platformOwner = kind === "platform";
      s.data.userId =
        kind === "platform"
          ? "admin"
          : kind === "member"
            ? "member1"
            : kind === "other"
              ? "member2"
              : null;
      s.data.guestId = kind === "guest" ? "g-" + randomUUID() : null;
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, ROOM);
  room.hostUserId = "member1";
  const clients: ClientSocket[] = [];
  const join = async (kind: Kind) => {
    const socket = connect(`http://127.0.0.1:${port}${ROOM}`, {
      transports: ["websocket"],
      query: { clientId: randomUUID(), kind },
      auth: { sessionId: randomUUID() + randomUUID() },
      forceNew: true,
      reconnection: false,
    });
    clients.push(socket);
    const events: { event: string; args: unknown[] }[] = [];
    socket.onAny((event: string, ...args: unknown[]) =>
      events.push({ event, args }),
    );
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    const got = (event: string) =>
      events.filter((e) => e.event === event).map((e) => e.args);
    return { socket, events, got, lastOf: (e: string) => got(e).at(-1)?.[0] };
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  const seed = (
    url: string,
    m: VideoMeta | null,
    over: { position?: number; finished?: boolean; roomId?: string } = {},
    at = Date.now(),
  ) => {
    upsertHistory(
      db,
      {
        ...describeHistoryItem(url, m)!,
        roomId: over.roomId ?? ROOM,
        url,
        meta: m,
        position: over.position ?? 120,
        duration: 1000,
        finished: over.finished ?? false,
      },
      at,
    );
  };
  return { room, db, join, close, seed };
}

const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const items = (info: unknown) => (info as RoomHistoryInfo).items;

describe("room History tab", () => {
  const cleanups: (() => Promise<void>)[] = [];
  beforeEach(() => {
    Room.ghostSpectate = false;
  });
  afterEach(async () => {
    Room.ghostSpectate = false;
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("lists the room's history on request only, newest first, without URLs", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.seed(PLAIN, null, {}, 1);
    t.seed(STREAM, meta, {}, 2);
    t.seed("https://example.com/elsewhere.mp4", null, { roomId: "/other" }, 3);
    const guest = await t.join("guest");
    await settle();
    // Connects stay cheap: nothing until the tab asks
    expect(guest.got("REC:history")).toHaveLength(0);
    guest.socket.emit("CMD:historyList");
    await settle();
    const list = items(guest.lastOf("REC:history"));
    expect(list.map((i) => i.title)).toEqual(["Example Show", "movie.mp4"]);
    expect(list[0]).toMatchObject({ subtitle: "S01E02 · Second" });
    // No URL of any kind in any REC:history payload
    expect(JSON.stringify(guest.got("REC:history"))).not.toMatch(
      /https?:\/\/(aio\.)?example\.com|eyFAKE/,
    );
  });

  it("sends changes to subscribed sockets only", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const watcher = await t.join("guest");
    const other = await t.join("guest");
    watcher.socket.emit("CMD:historyList");
    await settle();
    expect(items(watcher.lastOf("REC:history"))).toEqual([]);
    other.socket.emit("CMD:host", PLAIN);
    await settle();
    other.socket.emit("CMD:seek", 200);
    await settle(700);
    expect(items(watcher.lastOf("REC:history"))[0]).toMatchObject({
      title: "movie.mp4",
      position: 200,
    });
    expect(other.got("REC:history")).toHaveLength(0);
  });

  it("plays an entry where the room left off, or from 0 when finished, with a host chat line", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.seed(STREAM, meta, { position: 321 }, 1);
    t.seed(PLAIN, null, { position: 990, finished: true }, 2);
    const guest = await t.join("guest");
    guest.socket.emit("CMD:historyList");
    await settle();
    const [plain, stream] = items(guest.lastOf("REC:history"));
    guest.socket.emit("CMD:historyPlay", { id: stream.id });
    await settle();
    expect(t.room.video).toBe(STREAM);
    expect(t.room.videoMeta).toEqual(meta);
    expect(t.room.videoTS).toBe(321);
    expect(t.room.chat.at(-1)).toMatchObject({ cmd: "host", msg: STREAM });
    guest.socket.emit("CMD:historyPlay", { id: plain.id });
    await settle();
    expect(t.room.video).toBe(PLAIN);
    expect(t.room.videoTS).toBe(0);
  });

  it("adds an entry to the queue with its title", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.seed(PLAIN, null, {}, 1);
    t.seed(STREAM, meta, {}, 2);
    const a = await t.join("guest");
    a.socket.emit("CMD:historyList");
    await settle();
    // Something is playing, so the queue doesn't start right away
    a.socket.emit("CMD:host", PLAIN);
    await settle();
    const id = items(a.lastOf("REC:history")).find(
      (i) => i.kind === "aiostreams",
    )!.id;
    a.socket.emit("CMD:historyQueue", { id });
    await settle();
    expect(t.room.playlist.at(-1)).toMatchObject({
      url: STREAM,
      name: "Example Show · S01E02 · Second",
      meta,
    });
  });

  it("refuses ids of other rooms and garbage", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.seed(PLAIN, null, { roomId: "/other" });
    const otherId = Number(
      (t.db.prepare("SELECT id FROM history").get() as { id: number }).id,
    );
    const a = await t.join("guest");
    for (const bad of [{ id: otherId }, { id: "1" }, null, { id: -1 }, 5]) {
      a.socket.emit("CMD:historyPlay", bad);
      a.socket.emit("CMD:historyQueue", bad);
    }
    await settle();
    expect(t.room.video).toBe("");
    expect(t.room.playlist).toEqual([]);
    expect(a.got("errorMessage").length).toBeGreaterThanOrEqual(10);
  });

  it("lets only room controls remove entries", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.seed(PLAIN, null);
    const guest = await t.join("guest");
    const host = await t.join("member");
    guest.socket.emit("CMD:historyList");
    await settle();
    const [entry] = items(guest.lastOf("REC:history"));
    guest.socket.emit("CMD:historyRemove", { id: entry.id });
    await settle();
    expect(guest.lastOf("errorMessage")).toBe(
      "Only the room's host can do that.",
    );
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM history").get()).toEqual({
      n: 1,
    });
    host.socket.emit("CMD:historyRemove", { id: entry.id });
    await settle(700);
    expect(items(guest.lastOf("REC:history"))).toEqual([]);
  });

  it("shows ghosts the list but ignores their commands", async () => {
    Room.ghostSpectate = true;
    const t = await setup();
    cleanups.push(t.close);
    t.seed(PLAIN, null);
    const ghost = await t.join("platform");
    await settle();
    expect(ghost.lastOf("REC:ghost")).toEqual({ active: true });
    ghost.socket.emit("CMD:historyList");
    await settle();
    const [entry] = items(ghost.lastOf("REC:history"));
    ghost.socket.emit("CMD:historyPlay", { id: entry.id });
    ghost.socket.emit("CMD:historyQueue", { id: entry.id });
    ghost.socket.emit("CMD:historyRemove", { id: entry.id });
    await settle();
    expect(t.room.video).toBe("");
    expect(t.room.playlist).toEqual([]);
    expect(items(ghost.lastOf("REC:history"))).toHaveLength(1);
  });

  it("rate limits list requests per socket", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    for (let i = 0; i < 15; i++) {
      a.socket.emit("CMD:historyList");
    }
    await settle();
    expect(a.got("REC:history")).toHaveLength(10);
  });

  it("records series progress for the accounts in the room, not guests or ghosts", async () => {
    Room.ghostSpectate = true;
    const t = await setup();
    cleanups.push(t.close);
    await t.join("member");
    await t.join("other");
    await t.join("guest");
    const ghost = await t.join("platform");
    await settle();
    expect(ghost.lastOf("REC:ghost")).toEqual({ active: true });
    const a = await t.join("guest");
    a.socket.emit("CMD:host", STREAM);
    await settle();
    a.socket.emit("CMD:videoMeta", { url: STREAM, meta });
    a.socket.emit("CMD:seek", 300);
    await settle();
    for (const user of ["member1", "member2"]) {
      expect(getSeriesProgress(t.db, user, "meta:tt0000001")).toMatchObject({
        episode: 2,
        position: 300,
      });
    }
    expect(getSeriesProgress(t.db, "admin", "meta:tt0000001")).toBeUndefined();
    expect(
      t.db.prepare("SELECT COUNT(*) AS n FROM series_progress").get(),
    ).toEqual({ n: 2 });
  });
});

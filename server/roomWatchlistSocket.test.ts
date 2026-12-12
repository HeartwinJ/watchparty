// The Watch later list over Socket.IO (room/watchlist.ts): adding for everyone, links that never show their URL,
// playing/queueing a saved link, where a saved title starts, persistence, ghosts, untrusted input and floods.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { describeHistoryItem, upsertHistory } from "./utils/history.ts";
import { Room } from "./room.ts";
import type { Catalog } from "./addons/catalog.ts";
import { WATCHLIST_LIMITS } from "./watchlist.ts";

const ROOM = "/watchlist-room";

type Kind = "platform" | "member" | "guest";

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      const kind = s.handshake.query.kind;
      s.data.platformOwner = kind === "platform";
      s.data.userId =
        kind === "platform" ? "admin" : kind === "member" ? "member1" : null;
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
  const join = async (kind: Kind = "guest") => {
    const clientId = randomUUID();
    const socket = connect(`http://127.0.0.1:${port}${ROOM}`, {
      transports: ["websocket"],
      query: { clientId, kind },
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
    // The state sent on connect arrives right after "connect"
    await new Promise((r) => setTimeout(r, 40));
    const got = (event: string) =>
      events.filter((e) => e.event === event).map((e) => e.args[0]);
    const lastOf = (event: string) => got(event).at(-1);
    const list = () => (lastOf("REC:watchlist") ?? []) as WatchlistItem[];
    const send = (cmd: unknown) => socket.emit("CMD:watchlist", cmd);
    return { socket, id: clientId, events, got, lastOf, list, send };
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  return { room, io, db, join, close };
}

const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

const film = {
  type: "movie",
  catalogId: "tt0111161",
  title: "The Film",
  year: 1994,
  poster: "https://img.example.com/film.jpg",
};

describe("Watch later over sockets", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    Room.pickServices = null;
    Room.ghostSpectate = false;
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("anyone adds a title: everyone gets the list and a chat line; duplicates change nothing", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    const b = await t.join("member");
    expect(a.lastOf("REC:watchlist")).toEqual([]);
    a.socket.emit("CMD:name", "Alex");
    await settle(30);
    a.send({ action: "add", item: film });
    await settle();
    expect(b.list()).toEqual([
      expect.objectContaining({
        kind: "title",
        type: "movie",
        catalogId: "tt0111161",
        title: "The Film",
        year: 1994,
        addedBy: { id: a.id, name: "Alex" },
      }),
    ]);
    expect(b.lastOf("REC:chat")).toMatchObject({
      id: a.id,
      cmd: "watchlistAdd",
      msg: "The Film",
    });
    const before = b.got("REC:watchlist").length;
    b.send({ action: "add", item: { ...film, title: "Again" } });
    await settle();
    expect(b.got("REC:watchlist")).toHaveLength(before);
  });

  it("links keep their URL on the server, play for the room and leave the list", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    const b = await t.join("guest");
    a.send({ action: "addLink", url: "https://example.com/films/clip.mp4" });
    a.send({
      action: "addLink",
      url: "https://example.com/other.mp4",
      name: "My clip",
    });
    a.send({ action: "addLink", url: "https://youtu.be/dQw4w9WgXcQ" });
    await settle();
    // A name that is itself a URL isn't shown; a link already on the list isn't added again
    a.send({
      action: "addLink",
      url: "https://example.com/films/clip.mp4",
      name: "https://example.com/films/clip.mp4",
    });
    await settle();
    const list = b.list();
    expect(list.map((i) => [i.kind, i.title])).toEqual([
      ["link", "clip.mp4"],
      ["link", "My clip"],
      // No YouTube API key in tests: a generic title and the public thumbnail
      ["youtube", "YouTube video"],
    ]);
    expect(list[2].poster).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
    );
    expect(JSON.stringify(b.got("REC:watchlist"))).not.toContain("example.com");
    expect(JSON.stringify(b.got("REC:chat"))).not.toContain("example.com");
    // An AIOStreams playback link is refused
    a.send({
      action: "addLink",
      url: "https://aio.example.com/api/v1/debrid/playback/x/file.mkv",
    });
    await settle();
    expect(t.room.watchlist.items).toHaveLength(3);

    b.send({ action: "play", id: list[0].id });
    await settle();
    expect(t.room.video).toBe("https://example.com/films/clip.mp4");
    expect(a.lastOf("REC:host")).toMatchObject({
      video: "https://example.com/films/clip.mp4",
    });
    expect(a.list()).toHaveLength(2);

    b.send({ action: "queue", id: list[1].id });
    await settle();
    expect(t.room.playlist).toEqual([
      expect.objectContaining({
        url: "https://example.com/other.mp4",
        name: "My clip",
      }),
    ]);
    expect(a.list().map((i) => i.kind)).toEqual(["youtube"]);
    // Titles can't be played or queued by the server (the picker finds their streams); unknown ids do nothing
    b.send({ action: "add", item: film });
    await settle();
    const title = b.list().find((i) => i.kind === "title")!;
    b.send({ action: "play", id: title.id });
    b.send({ action: "queue", id: title.id });
    b.send({ action: "play", id: "nope" });
    await settle();
    expect(b.list()).toHaveLength(2);
    expect(t.room.video).toBe("https://example.com/films/clip.mp4");
  });

  it("removes and reorders, open to guests", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    for (const id of ["tt1", "tt2", "tt3"]) {
      a.send({ action: "add", item: { ...film, catalogId: id, title: id } });
    }
    await settle();
    const [one, two] = a.list();
    a.send({ action: "move", id: one.id, toIndex: 2 });
    await settle();
    expect(a.list().map((i) => i.title)).toEqual(["tt2", "tt3", "tt1"]);
    a.send({ action: "remove", id: two.id });
    a.send({ action: "remove", id: two.id });
    a.send({ action: "move", id: "nope", toIndex: 0 });
    await settle();
    expect(a.list().map((i) => i.title)).toEqual(["tt3", "tt1"]);
  });

  it("says where a saved title starts: the movie, or the room's next unwatched episode", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    a.send({ action: "add", item: film });
    a.send({
      action: "add",
      item: { type: "series", catalogId: "tt7", title: "Show", poster: null },
    });
    a.send({ action: "addLink", url: "https://example.com/a.mp4" });
    await settle();
    const [movie, show, link] = a.list();
    a.send({ action: "open", id: movie.id });
    await settle();
    expect(a.lastOf("REC:watchlistOpen")).toEqual({
      id: movie.id,
      meta: expect.objectContaining({
        source: "aiostreams",
        type: "movie",
        id: "tt0111161",
        imdbId: "tt0111161",
        title: "The Film",
        episode: null,
      }),
    });
    // Without catalogs a series has no known start
    a.send({ action: "open", id: show.id });
    await settle();
    expect(a.lastOf("REC:watchlistOpen")).toEqual({ id: show.id, meta: null });
    // The room finished S01E02: it starts at the next one
    const meta: VideoMeta = {
      source: "aiostreams",
      type: "series",
      id: "tt7:1:2",
      imdbId: "tt7",
      season: 1,
      episode: 2,
      title: "Show",
      episodeTitle: null,
      poster: null,
      bingeGroup: null,
    };
    const url = "https://example.com/s1e2.mkv";
    upsertHistory(t.db, {
      ...describeHistoryItem(url, meta)!,
      roomId: ROOM,
      url,
      meta,
      position: 1000,
      duration: 1000,
      finished: true,
    });
    Room.pickServices = {
      discover: null as never,
      catalog: {
        nextEpisode: async () => ({
          id: "tt7:1:3",
          season: 1,
          episode: 3,
          title: "Third",
          released: null,
          thumbnail: null,
        }),
      } as unknown as Catalog,
    };
    a.send({ action: "open", id: show.id });
    await settle();
    expect(a.lastOf("REC:watchlistOpen")).toMatchObject({
      id: show.id,
      meta: { id: "tt7:1:3", season: 1, episode: 3, episodeTitle: "Third" },
    });
    // A failing lookup still answers
    Room.pickServices.catalog.nextEpisode = async () => {
      throw new Error("down");
    };
    a.send({ action: "open", id: show.id });
    await settle();
    expect(a.lastOf("REC:watchlistOpen")).toEqual({ id: show.id, meta: null });
    // Links and unknown ids get no answer
    const answers = a.got("REC:watchlistOpen").length;
    a.send({ action: "open", id: link.id });
    a.send({ action: "open", id: "nope" });
    await settle();
    expect(a.got("REC:watchlistOpen")).toHaveLength(answers);
  });

  it("is saved with the room (links with their URL) and old rooms start empty", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    a.send({ action: "add", item: film });
    a.send({ action: "addLink", url: "https://example.com/a.mp4" });
    await settle();
    const saved = JSON.parse(t.room.serialize());
    expect(saved.watchlist).toHaveLength(2);
    expect(saved.watchlist[1].url).toBe("https://example.com/a.mp4");
    const copy = new Room(t.io, t.db, "/watchlist-copy", t.room.serialize());
    expect(copy.watchlist.items).toEqual(t.room.watchlist.items);
    copy.destroy();
    const old = JSON.parse(t.room.serialize());
    delete old.watchlist;
    const legacy = new Room(t.io, t.db, "/watchlist-old", JSON.stringify(old));
    expect(legacy.watchlist.items).toEqual([]);
    legacy.destroy();
  });

  it("ignores bad input, floods and a full list", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    for (const bad of [
      null,
      "add",
      { action: "add", item: { ...film, catalogId: "evil" } },
      { action: "addLink", url: "javascript:alert(1)" },
      { action: "remove", id: { $gt: "" } },
    ]) {
      a.send(bad);
    }
    await settle();
    expect(a.got("REC:watchlist")).toHaveLength(1);
    // Full list: the sender is told
    for (let i = 0; i < WATCHLIST_LIMITS.max; i++) {
      t.room.watchlist.addTitle(
        { type: "movie", catalogId: `tt${i + 1}`, title: "X" },
        { id: "x" },
        1,
      );
    }
    a.send({ action: "add", item: film });
    await settle();
    expect(a.lastOf("errorMessage")).toMatch(/Watch later list is full/);
    // Floods: at most commandsPer10s per person
    t.room.watchlist.items = [];
    for (let i = 0; i < WATCHLIST_LIMITS.commandsPer10s + 10; i++) {
      a.send({
        action: "add",
        item: { ...film, catalogId: `tt${i + 1}`, title: `T${i}` },
      });
    }
    await settle(150);
    // One command above was already the full-list add
    expect(t.room.watchlist.items).toHaveLength(
      WATCHLIST_LIMITS.commandsPer10s - 1,
    );
  });

  it("ghosts see the list but can't change it", async () => {
    Room.ghostSpectate = true;
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    a.send({ action: "add", item: film });
    await settle();
    const ghost = await t.join("platform");
    expect(ghost.lastOf("REC:ghost")).toEqual({ active: true });
    expect(ghost.list()).toHaveLength(1);
    ghost.send({ action: "remove", id: ghost.list()[0].id });
    ghost.send({ action: "add", item: { ...film, catalogId: "tt5" } });
    await settle();
    expect(t.room.watchlist.items).toHaveLength(1);
  });

  it("Pick together deals saved titles and links, and plays a saved link", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    a.send({ action: "add", item: film });
    a.send({ action: "addLink", url: "https://example.com/a.mp4" });
    await settle();
    a.socket.emit("CMD:pick", { action: "start", types: ["movie"] });
    a.socket.emit("CMD:pick", {
      action: "genres",
      genres: [],
      types: ["movie"],
    });
    await settle();
    const cards = (a.got("REC:pickDeck") as PickDeck[]).flatMap((d) => d.cards);
    expect(cards.map((c) => [c.id, c.source, c.note])).toEqual(
      expect.arrayContaining([
        ["tt0111161", "watchlist", "On Watch later"],
        [expect.stringMatching(/^watch:/), "watchlist", "On Watch later"],
      ]),
    );
    expect(JSON.stringify(cards)).not.toContain("example.com/a.mp4");
    const link = cards.find((c) => c.id.startsWith("watch:"))!;
    a.socket.emit("CMD:pick", { action: "swipe", id: link.id, vote: "yes" });
    await settle();
    a.socket.emit("CMD:pick", { action: "play" });
    await settle();
    expect(t.room.video).toBe("https://example.com/a.mp4");
    expect(a.list().map((i) => i.kind)).toEqual(["title"]);
  });
});

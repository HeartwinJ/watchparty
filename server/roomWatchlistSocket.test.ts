// Watch later over Socket.IO (room/watchlist.ts): each account's own list, sent only to its own sockets; guests have
// none; links that never show their URL, playing/queueing a saved link, where a saved title starts, ghosts, untrusted
// input and floods.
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
import {
  addWatchlistTitle,
  deleteUserWatchlist,
  listWatchlist,
} from "./utils/watchlistStore.ts";

const ROOM = "/watchlist-room";

type Kind = "platform" | "member" | "member2" | "guest";

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      const kind = s.handshake.query.kind;
      s.data.platformOwner = kind === "platform";
      s.data.userId =
        kind === "platform"
          ? "admin"
          : kind === "member" || kind === "member2"
            ? String(kind === "member" ? "member1" : "member2")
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

  it("each account gets and changes only its own list; no chat line, no broadcast", async () => {
    const t = await setup();
    cleanups.push(t.close);
    // Saved earlier (another room, Home): the list is the account's
    addWatchlistTitle(t.db, "member1", { ...film, type: "movie" }, 1);
    const a = await t.join("member");
    // A second tab of the same account
    const a2 = await t.join("member");
    const b = await t.join("member2");
    const guest = await t.join("guest");
    expect(a.list().map((i) => i.title)).toEqual(["The Film"]);
    expect(b.lastOf("REC:watchlist")).toEqual([]);
    // Guests have no list at all
    expect(guest.got("REC:watchlist")).toEqual([]);

    b.send({ action: "add", item: { ...film, catalogId: "tt2", title: "B" } });
    await settle();
    expect(b.list().map((i) => i.title)).toEqual(["B"]);
    // Nobody else heard about it, and there's no chat line
    expect(a.list().map((i) => i.title)).toEqual(["The Film"]);
    expect(guest.got("REC:watchlist")).toEqual([]);
    expect(JSON.stringify(a.got("REC:chat"))).not.toContain("watchlistAdd");

    a.send({ action: "add", item: { ...film, catalogId: "tt3", title: "C" } });
    await settle();
    expect(a2.list().map((i) => i.title)).toEqual(["The Film", "C"]);
    expect(b.list().map((i) => i.title)).toEqual(["B"]);
    // A duplicate changes nothing
    const before = a.got("REC:watchlist").length;
    a.send({ action: "add", item: { ...film, title: "Again" } });
    await settle();
    expect(a.got("REC:watchlist")).toHaveLength(before);

    // Ids are per account: B can't remove or move A's items
    const aItem = a.list()[0];
    b.send({ action: "remove", id: aItem.id });
    b.send({ action: "move", id: aItem.id, toIndex: 1 });
    await settle();
    expect(listWatchlist(t.db, "member1")).toHaveLength(2);
    expect(listWatchlist(t.db, "member1")[0].id).toBe(aItem.id);

    // "list" sends it again (after a change elsewhere)
    deleteUserWatchlist(t.db, "member1");
    a.send({ action: "list" });
    await settle();
    expect(a.list()).toEqual([]);
    expect(a2.list()).toHaveLength(2);
  });

  it("refuses every command from guests", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const guest = await t.join("guest");
    guest.send({ action: "add", item: film });
    guest.send({ action: "addLink", url: "https://example.com/a.mp4" });
    guest.send({ action: "list" });
    await settle();
    expect(guest.got("REC:watchlist")).toEqual([]);
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM watchlist").get()).toEqual({
      n: 0,
    });
  });

  it("links keep their URL on the server, play for the room and leave the list", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
    const viewer = await t.join("guest");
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
    const list = a.list();
    expect(list.map((i) => [i.kind, i.title])).toEqual([
      ["link", "clip.mp4"],
      ["link", "My clip"],
      // No YouTube API key in tests: a generic title and the public thumbnail
      ["youtube", "YouTube video"],
    ]);
    expect(list[2].poster).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
    );
    expect(JSON.stringify(a.got("REC:watchlist"))).not.toContain("example.com");
    expect(JSON.stringify(a.got("REC:chat"))).not.toContain("example.com");
    // An AIOStreams playback link is refused
    a.send({
      action: "addLink",
      url: "https://aio.example.com/api/v1/debrid/playback/x/file.mkv",
    });
    await settle();
    expect(listWatchlist(t.db, "member1")).toHaveLength(3);

    a.send({ action: "play", id: list[0].id });
    await settle();
    expect(t.room.video).toBe("https://example.com/films/clip.mp4");
    expect(viewer.lastOf("REC:host")).toMatchObject({
      video: "https://example.com/films/clip.mp4",
    });
    expect(a.list()).toHaveLength(2);

    a.send({ action: "queue", id: list[1].id });
    await settle();
    expect(t.room.playlist).toEqual([
      expect.objectContaining({
        url: "https://example.com/other.mp4",
        name: "My clip",
      }),
    ]);
    expect(a.list().map((i) => i.kind)).toEqual(["youtube"]);
    // Titles can't be played or queued by the server (the picker finds their streams); unknown ids do nothing
    a.send({ action: "add", item: film });
    await settle();
    const title = a.list().find((i) => i.kind === "title")!;
    a.send({ action: "play", id: title.id });
    a.send({ action: "queue", id: title.id });
    a.send({ action: "play", id: "nope" });
    await settle();
    expect(a.list()).toHaveLength(2);
    expect(t.room.video).toBe("https://example.com/films/clip.mp4");
  });

  it("removes and reorders", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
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

  it("says where a saved title starts: the movie, or the next unwatched episode", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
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
    // Links, unknown ids and another account's ids get no answer
    const answers = a.got("REC:watchlistOpen").length;
    a.send({ action: "open", id: link.id });
    a.send({ action: "open", id: "nope" });
    const b = await t.join("member2");
    b.send({ action: "open", id: movie.id });
    await settle();
    expect(a.got("REC:watchlistOpen")).toHaveLength(answers);
    expect(b.got("REC:watchlistOpen")).toEqual([]);
  });

  it("isn't part of the room's saved JSON", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
    a.send({ action: "addLink", url: "https://example.com/a.mp4" });
    await settle();
    expect(JSON.parse(t.room.serialize())).not.toHaveProperty("watchlist");
    // An old room JSON that still has one is ignored (migration 11 moved them)
    const old = { ...JSON.parse(t.room.serialize()), watchlist: [{ id: "x" }] };
    const legacy = new Room(t.io, t.db, "/watchlist-old", JSON.stringify(old));
    expect(JSON.parse(legacy.serialize())).not.toHaveProperty("watchlist");
    legacy.destroy();
  });

  it("ignores bad input, floods and a full list", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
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
      addWatchlistTitle(t.db, "member1", {
        type: "movie",
        catalogId: `tt${i + 1}`,
        title: "X",
      });
    }
    a.send({ action: "add", item: film });
    await settle();
    expect(a.lastOf("errorMessage")).toMatch(/Watch later list is full/);
    // Floods: at most commandsPer10s per person
    deleteUserWatchlist(t.db, "member1");
    for (let i = 0; i < WATCHLIST_LIMITS.commandsPer10s + 10; i++) {
      a.send({
        action: "add",
        item: { ...film, catalogId: `tt${i + 1}`, title: `T${i}` },
      });
    }
    await settle(150);
    // One command above was already the full-list add
    expect(listWatchlist(t.db, "member1")).toHaveLength(
      WATCHLIST_LIMITS.commandsPer10s - 1,
    );
  });

  it("ghosts get no list and can't change it", async () => {
    Room.ghostSpectate = true;
    const t = await setup();
    cleanups.push(t.close);
    addWatchlistTitle(t.db, "admin", { ...film, type: "movie" });
    const ghost = await t.join("platform");
    expect(ghost.lastOf("REC:ghost")).toEqual({ active: true });
    expect(ghost.got("REC:watchlist")).toEqual([]);
    ghost.send({ action: "list" });
    ghost.send({ action: "add", item: { ...film, catalogId: "tt5" } });
    await settle();
    expect(ghost.got("REC:watchlist")).toEqual([]);
    expect(listWatchlist(t.db, "admin")).toHaveLength(1);
  });

  it("Pick together deals the participants' saved titles and links, plays a saved link and saves swipes up", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
    a.send({ action: "add", item: film });
    a.send({ action: "addLink", url: "https://example.com/a.mp4" });
    // Someone who isn't in the session: their list stays out of the pool
    addWatchlistTitle(t.db, "member2", {
      type: "movie",
      catalogId: "tt999",
      title: "Not mine",
    });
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
    expect(cards.map((c) => c.id)).not.toContain("tt999");
    expect(JSON.stringify(cards)).not.toContain("example.com/a.mp4");
    const link = cards.find((c) => c.id.startsWith("watch:"))!;
    a.socket.emit("CMD:pick", { action: "swipe", id: link.id, vote: "yes" });
    await settle();
    a.socket.emit("CMD:pick", { action: "play" });
    await settle();
    expect(t.room.video).toBe("https://example.com/a.mp4");
    expect(a.list().map((i) => i.kind)).toEqual(["title"]);
  });

  it("a member's swipe up saves to their own list; a guest's does nothing", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
    const guest = await t.join("guest");
    addWatchlistTitle(t.db, "member2", film as WatchlistTitleInput);
    Room.pickServices = {
      discover: {
        list: async () => [
          {
            id: "tt42",
            type: "movie",
            movie: true,
            name: "Pool film",
            year: 2000,
            poster: null,
            description: null,
            genres: [],
            rating: null,
            runtime: null,
          },
        ],
      } as never,
      catalog: null as never,
    };
    for (const p of [a, guest]) {
      p.socket.emit("CMD:pick", {
        action: p === a ? "start" : "join",
        types: ["movie"],
      });
      await settle(40);
      p.socket.emit("CMD:pick", {
        action: "genres",
        genres: [],
        types: ["movie"],
      });
    }
    await settle();
    guest.socket.emit("CMD:pick", {
      action: "swipe",
      id: "tt42",
      vote: "later",
    });
    await settle();
    expect(t.db.prepare("SELECT COUNT(*) AS n FROM watchlist").get()).toEqual({
      n: 1,
    });
    a.socket.emit("CMD:pick", { action: "swipe", id: "tt42", vote: "later" });
    await settle();
    expect(a.list().map((i) => i.catalogId)).toEqual(["tt42"]);
    expect(listWatchlist(t.db, "member2")).toHaveLength(1);
  });
});

// Pick together over Socket.IO (room.ts + pickController.ts): private decks, a match announced to the whole room,
// playing a picked queue/history item, ghosts kept out, untrusted input and floods.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { describeHistoryItem, upsertHistory } from "./utils/history.ts";
import { Room } from "./room.ts";
import type { Discover } from "./addons/discover.ts";
import type { Catalog } from "./addons/catalog.ts";
import { PICK_LIMITS } from "./pickTogether.ts";
import { WATCHLIST_LIMITS } from "./watchlist.ts";
import {
  addWatchlistTitle,
  deleteUserWatchlist,
  listWatchlist,
} from "./utils/watchlistStore.ts";

const ROOM = "/pick-room";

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
    const got = (event: string) =>
      events.filter((e) => e.event === event).map((e) => e.args[0]);
    const lastOf = (event: string) => got(event).at(-1);
    const held = () => {
      let cards: PickCard[] = [];
      for (const d of got("REC:pickDeck") as PickDeck[]) {
        cards = d.replace ? [...d.cards] : [...cards, ...d.cards];
      }
      return cards;
    };
    const pick = (cmd: unknown) => socket.emit("CMD:pick", cmd);
    return { socket, id: clientId, events, got, lastOf, held, pick };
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

describe("Pick together over sockets", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    Room.pickServices = null;
    Room.ghostSpectate = false;
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("deals private decks, announces a match to everyone, and plays the picked queue item", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.room.playlist = [
      {
        url: "https://example.com/a.mp4",
        name: "Alpha",
        duration: 0,
        type: "file",
      },
      {
        url: "https://example.com/b.mp4",
        name: "Bravo",
        duration: 0,
        type: "file",
      },
    ];
    const a = await t.join("member");
    const b = await t.join("guest");
    const watcher = await t.join("guest");
    expect(a.lastOf("REC:pick")).toEqual({ status: "none" });
    a.pick({ action: "start", types: ["movie"] });
    await settle();
    expect(watcher.lastOf("REC:pick")).toMatchObject({
      status: "active",
      startedBy: { id: a.id },
      poolSize: 2,
    });
    expect(watcher.lastOf("REC:chat")).toMatchObject({
      id: a.id,
      cmd: "pickStart",
    });
    b.pick({ action: "join" });
    a.pick({ action: "genres", genres: [], types: ["movie"] });
    b.pick({ action: "genres", genres: ["Comedy"], types: ["movie"] });
    await settle();
    // Decks go to their owner only, never URLs
    expect(watcher.got("REC:pickDeck")).toEqual([]);
    expect(a.held()).toHaveLength(2);
    expect(JSON.stringify(a.got("REC:pickDeck"))).not.toContain("example.com");
    const alpha = a.held().find((c) => c.name === "Alpha")!;
    a.pick({ action: "swipe", id: alpha.id, vote: "yes" });
    await settle();
    // Progress only: nobody learns the vote
    const progress = watcher.lastOf("REC:pick") as PickState;
    expect(progress).toMatchObject({
      participants: [
        { clientId: a.id, swiped: 1 },
        { clientId: b.id, swiped: 0 },
      ],
    });
    expect(JSON.stringify(watcher.events.map((e) => e.args))).not.toMatch(
      /"yes"|"no"/,
    );
    b.pick({ action: "swipe", id: alpha.id, vote: "yes" });
    await settle();
    expect(watcher.lastOf("REC:pick")).toMatchObject({
      status: "matched",
      result: { card: { name: "Alpha" }, via: "match", play: { kind: "room" } },
    });
    expect(watcher.lastOf("REC:chat")).toMatchObject({
      id: "",
      cmd: "pickMatch",
      msg: JSON.stringify({ title: "Alpha", via: "match" }),
    });
    // Anyone plays it: out of the queue and hosted; the session is over
    watcher.pick({ action: "play" });
    await settle();
    expect(t.room.video).toBe("https://example.com/a.mp4");
    expect(t.room.playlist.map((v) => v.name)).toEqual(["Bravo"]);
    expect(watcher.lastOf("REC:pick")).toEqual({
      status: "none",
      ended: "played",
      by: null,
    });
    expect(watcher.lastOf("REC:chat")).toMatchObject({
      id: watcher.id,
      cmd: "host",
    });
  });

  it("a picked half-watched item plays from where the room left off", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.room.roomSettings = {
      ...t.room.roomSettings,
      skipIntro: true,
      skipIntroFallback: 30,
    };
    const url = "https://example.com/film.mp4";
    upsertHistory(t.db, {
      ...describeHistoryItem(url, null)!,
      roomId: ROOM,
      url,
      meta: null,
      position: 1234,
      duration: 6000,
      finished: false,
    });
    const a = await t.join("guest");
    a.pick({ action: "start", types: ["movie"] });
    a.pick({ action: "genres", genres: [], types: ["movie"] });
    await settle();
    const card = a.held()[0];
    expect(card).toMatchObject({
      source: "continue",
      note: "Continue watching",
      name: "film.mp4",
    });
    // Alone in the room: one yes is enough
    a.pick({ action: "swipe", id: card.id, vote: "yes" });
    a.pick({ action: "play" });
    await settle();
    expect(a.lastOf("REC:host")).toMatchObject({ video: url, videoTS: 1234 });
    // Not an intro skip
    expect(a.got("REC:introSkip")).toEqual([]);
  });

  it("ghosts see the status but can't take part, and aren't people in it", async () => {
    Room.ghostSpectate = true;
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    const ghost = await t.join("platform");
    expect(ghost.lastOf("REC:ghost")).toEqual({ active: true });
    ghost.pick({ action: "start", types: ["movie"] });
    await settle();
    expect(a.got("REC:pick")).toEqual([{ status: "none" }]);
    a.pick({ action: "start", types: ["movie"] });
    await settle();
    ghost.pick({ action: "join" });
    ghost.pick({ action: "end" });
    await settle();
    expect(ghost.lastOf("REC:pick")).toMatchObject({
      status: "active",
      participants: [{ clientId: a.id }],
    });
    // A ghost isn't a person in the room: a's yes alone matches
    t.room.playlist = [
      {
        url: "https://example.com/a.mp4",
        name: "Alpha",
        duration: 0,
        type: "file",
      },
    ];
    a.pick({ action: "end" });
    a.pick({ action: "start", types: ["movie"] });
    a.pick({ action: "genres", genres: [], types: ["movie"] });
    await settle();
    a.pick({ action: "swipe", id: a.held()[0].id, vote: "yes" });
    await settle();
    expect(ghost.lastOf("REC:pick")).toMatchObject({ status: "matched" });
    expect(ghost.got("REC:pickDeck")).toEqual([]);
  });

  it("refuses bad input, a second session, and floods", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("guest");
    for (const bad of [
      null,
      "start",
      { action: "start", types: ["tv"] },
      { action: "swipe", id: "<x>", vote: "yes" },
    ]) {
      a.pick(bad);
    }
    await settle();
    expect(a.got("REC:pick")).toEqual([{ status: "none" }]);
    a.pick({ action: "start", types: ["movie", "series"] });
    a.pick({ action: "start", types: ["movie"] });
    await settle();
    expect(a.lastOf("errorMessage")).toBe(
      "Pick together is already running in this room.",
    );
    const before = a.got("REC:pick").length;
    for (let i = 0; i < PICK_LIMITS.commandsPer10s + 10; i++) {
      a.pick({ action: "leave" });
      a.pick({ action: "join" });
    }
    await settle(150);
    // Every leave/join pair broadcasts twice, until the limit cuts it off
    expect(a.got("REC:pick").length - before).toBeLessThanOrEqual(
      PICK_LIMITS.commandsPer10s + 2,
    );
  });

  it("uses the catalogs and an account's taste; keeps someone who reconnects", async () => {
    const list = async (type: string) =>
      type === "movie"
        ? [
            {
              id: "tt1",
              type: "movie",
              name: "One",
              year: 2001,
              poster: null,
              description: null,
              genres: ["Drama"],
              rating: 7,
              runtime: null,
              movie: true,
            },
            {
              id: "tt2",
              type: "movie",
              name: "Two",
              year: 2002,
              poster: null,
              description: null,
              genres: ["Comedy"],
              rating: 6,
              runtime: null,
              movie: true,
            },
          ]
        : [];
    Room.pickServices = {
      discover: { list, supportsGenre: () => true } as unknown as Discover,
      catalog: {
        meta: async () => ({ genres: ["Drama"] }),
      } as unknown as Catalog,
    };
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join("member");
    const b = await t.join("guest");
    a.pick({ action: "start", types: ["movie"] });
    await settle();
    a.pick({ action: "genres", genres: [], types: ["movie"] });
    await settle();
    expect(
      a
        .held()
        .map((c) => c.name)
        .sort(),
    ).toEqual(["One", "Two"]);
    a.pick({ action: "swipe", id: "tt1", vote: "seen" });
    await settle();
    // Stored for the account
    const rows = t.db
      .prepare("SELECT userId, itemId, vote FROM taste_swipes")
      .all();
    expect(rows).toEqual([{ userId: "member1", itemId: "tt1", vote: "seen" }]);
    // a drops: away, not gone
    a.socket.disconnect();
    await settle();
    expect(b.lastOf("REC:pick")).toMatchObject({
      participants: [{ clientId: a.id, away: true }],
    });
  });

  it("a Watch later answer saves the title to the swiper's own list like CMD:watchlist add", async () => {
    const film = (id: string, name: string) => ({
      id,
      type: "movie",
      name,
      year: 2001,
      poster: `https://img.example.com/${id}.jpg`,
      description: null,
      genres: ["Drama"],
      rating: 7,
      runtime: null,
      movie: true,
    });
    Room.pickServices = {
      discover: {
        list: async (type: string) =>
          type === "movie"
            ? [film("tt1", "One"), film("tt2", "Two"), film("tt3", "Three")]
            : [],
        supportsGenre: () => true,
      } as unknown as Discover,
      catalog: { meta: async () => ({ genres: [] }) } as unknown as Catalog,
    };
    const t = await setup();
    cleanups.push(t.close);
    t.room.playlist = [
      {
        url: "https://example.com/q.mp4",
        name: "Queued",
        duration: 0,
        type: "file",
      },
    ];
    const a = await t.join("member");
    const watcher = await t.join("guest");
    a.pick({ action: "start", types: ["movie"] });
    await settle();
    a.pick({ action: "genres", genres: [], types: ["movie"] });
    await settle();
    // A queue item can't go on Watch later: ignored
    const queued = a.held().find((c) => c.source === "queue")!;
    a.pick({ action: "swipe", id: queued.id, vote: "later" });
    await settle();
    expect(listWatchlist(t.db, "member1")).toEqual([]);
    a.pick({ action: "swipe", id: "tt1", vote: "later" });
    await settle();
    // Saved to the swiper's own list, only they hear about it, no chat line; never a URL
    expect(listWatchlist(t.db, "member1")).toMatchObject([
      { kind: "title", catalogId: "tt1", title: "One" },
    ]);
    expect(listWatchlist(t.db, "member1")[0].url).toBeUndefined();
    expect(a.lastOf("REC:watchlist")).toMatchObject([{ catalogId: "tt1" }]);
    expect(watcher.got("REC:watchlist")).toEqual([]);
    expect(JSON.stringify(watcher.got("REC:chat"))).not.toContain(
      "watchlistAdd",
    );
    expect(t.db.prepare("SELECT itemId, vote FROM taste_swipes").all()).toEqual(
      [{ itemId: "tt1", vote: "later" }],
    );
    // Not a yes: alone with a watcher, no match
    expect(a.lastOf("REC:pick")).toMatchObject({ status: "active" });
    // A full list: the swiper is told
    deleteUserWatchlist(t.db, "member1");
    for (let i = 0; i < WATCHLIST_LIMITS.max; i++) {
      addWatchlistTitle(t.db, "member1", {
        type: "movie",
        catalogId: `tt${i + 100}`,
        title: "X",
      });
    }
    a.pick({ action: "swipe", id: "tt2", vote: "later" });
    await settle();
    expect(a.lastOf("errorMessage")).toMatch(/Watch later list is full/);
    expect(watcher.got("errorMessage")).toEqual([]);
  });
});

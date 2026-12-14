// Episode segments in a room: timestamps are looked up when a video gets VideoMeta, auto skips need the Skip intro
// setting, the Skip intro/recap button works for anyone, undo goes back, and fresh timestamps undo the fixed fallback.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";
import type {
  EpisodeSegmentsLookup,
  EpisodeSegmentsService,
} from "./episodeSegments.ts";

const VIDEO = "https://example.com/ep2.mkv";
const VIDEO2 = "https://example.com/ep3.mkv";
const meta = (id = "tt0903747:1:2"): VideoMeta => ({
  source: "aiostreams",
  type: "series",
  id,
  imdbId: "tt0903747",
  season: 1,
  episode: 2,
  title: "Example Show",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
});
const FOUND: EpisodeSegmentsLookup = {
  segments: [
    { id: "introdb:recap", kind: "recap", start: 0, end: 40 },
    { id: "introdb:intro", kind: "intro", start: 60, end: 120 },
    { id: "introdb:credits", kind: "credits", start: 1300, end: null },
  ],
  noIntro: false,
};
const service = (
  lookup: EpisodeSegmentsService["lookup"] = async () => FOUND,
): EpisodeSegmentsService => ({ lookup: vi.fn(lookup) });

async function setup(svc: EpisodeSegmentsService | null) {
  Room.episodeSegments = svc;
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      // A ghost: the platform owner in a room they don't host. Everyone else is the host account.
      const ghost = s.handshake.query.ghost === "1";
      s.data.platformOwner = ghost;
      s.data.userId = ghost ? "admin" : "host1";
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, "/ep-room");
  room.hostUserId = "host1";
  const clients: ClientSocket[] = [];
  const join = async (ghost = false) => {
    const socket = connect(`http://127.0.0.1:${port}/ep-room`, {
      transports: ["websocket"],
      query: { clientId: randomUUID(), ...(ghost ? { ghost: "1" } : {}) },
      auth: { sessionId: randomUUID() + randomUUID() },
      forceNew: true,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    return socket;
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
    Room.episodeSegments = null;
    Room.ghostSpectate = false;
  };
  return { room, join, close };
}

const next = <T>(
  socket: ClientSocket,
  event: string,
  pred: (v: T) => boolean = () => true,
) =>
  new Promise<T>((resolve) => {
    const fn = (v: T) => {
      if (pred(v)) {
        socket.off(event, fn);
        resolve(v);
      }
    };
    socket.on(event, fn);
  });

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const record = <T>(socket: ClientSocket, event: string) => {
  const got: T[] = [];
  socket.on(event, (v: T) => got.push(v));
  return got;
};

/** Hosts VIDEO and attaches its metadata, like the source picker does; resolves with the segments */
async function hostEpisode(a: ClientSocket, url = VIDEO, m = meta()) {
  const got = next<EpisodeSegmentsInfo | null>(
    a,
    "REC:episodeSegments",
    (v) => v?.video === url,
  );
  a.emit("CMD:host", url);
  await settle(20);
  a.emit("CMD:videoMeta", { url, meta: m });
  return got;
}

describe("Room episode segments", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("looks the episode up when it gets metadata and sends the segments, also on connect", async () => {
    const svc = service();
    const t = await setup(svc);
    cleanups.push(t.close);
    const a = await t.join();
    a.emit("CMD:host", "https://example.com/plain.mp4");
    await settle();
    expect(svc.lookup).not.toHaveBeenCalled();
    const got = await hostEpisode(a);
    // Credits run to the end: dropped until the duration is known
    expect(got).toEqual({
      video: VIDEO,
      segments: [FOUND.segments[0], FOUND.segments[1]],
      unskipped: [],
    });
    expect(svc.lookup).toHaveBeenCalledWith("tt0903747:1:2");
    // Metadata sent again doesn't look it up twice
    a.emit("CMD:videoMeta", { url: VIDEO, meta: meta() });
    await settle();
    expect(svc.lookup).toHaveBeenCalledTimes(1);
    const b = await t.join();
    expect(t.room.episodes.snapshot()?.video).toBe(VIDEO);
    // The duration resolves the credits
    const resolved = next<EpisodeSegmentsInfo | null>(
      b,
      "REC:episodeSegments",
      (v) => v?.segments.length === 3,
    );
    b.emit("CMD:duration", 1400);
    expect((await resolved)?.segments.at(-1)).toEqual({
      id: "introdb:credits",
      kind: "credits",
      start: 1300,
      end: 1400,
    });
  });

  it("looks up episodes the server hosts with metadata (next episode, history)", async () => {
    const svc = service();
    const t = await setup(svc);
    cleanups.push(t.close);
    const a = await t.join();
    const got = next<EpisodeSegmentsInfo | null>(
      a,
      "REC:episodeSegments",
      Boolean,
    );
    t.room.cmdHost(null, VIDEO2, meta("tt0903747:1:3"), {
      via: "nextEpisode",
    });
    expect((await got)?.video).toBe(VIDEO2);
    expect(svc.lookup).toHaveBeenCalledWith("tt0903747:1:3");
  });

  it("drops segments that arrive after the room moved on, and survives lookup failures", async () => {
    let release: (v: EpisodeSegmentsLookup) => void = () => {};
    const lookup = vi
      .fn<EpisodeSegmentsService["lookup"]>()
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockImplementationOnce(async () => {
        throw new Error("introdb: http 500");
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = await setup({ lookup });
    cleanups.push(t.close);
    const a = await t.join();
    const got = record<EpisodeSegmentsInfo | null>(a, "REC:episodeSegments");
    a.emit("CMD:host", VIDEO);
    await settle(20);
    a.emit("CMD:videoMeta", { url: VIDEO, meta: meta() });
    await settle();
    a.emit("CMD:host", VIDEO2);
    await settle(20);
    a.emit("CMD:videoMeta", { url: VIDEO2, meta: meta("tt0903747:1:3") });
    await settle();
    release(FOUND);
    await settle();
    expect(got.filter(Boolean)).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("auto skips an intro only while Skip intro is on, once per cooldown, never credits", async () => {
    const t = await setup(service());
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    await hostEpisode(a);
    const seeks = record<number>(b, "REC:seek");
    const skips = record<EpisodeSkipInfo | null>(b, "REC:episodeSkip");
    const chat = record<ChatMessage>(b, "REC:chat");
    a.emit("CMD:episodeSkip", { id: "introdb:intro" });
    await settle();
    expect(seeks).toEqual([]);

    t.room.roomSettings = { ...t.room.roomSettings, skipIntro: true };
    a.emit("CMD:episodeSkip", { id: "introdb:intro" });
    b.emit("CMD:episodeSkip", { id: "introdb:intro" });
    a.emit("CMD:episodeSkip", { id: "introdb:recap" }); // recaps aren't auto skipped
    a.emit("CMD:episodeSkip", { id: "introdb:credits" });
    a.emit("CMD:episodeSkip", { id: "nope" });
    a.emit("CMD:episodeSkip", "junk");
    await settle();
    expect(seeks).toEqual([120]);
    expect(skips).toEqual([
      {
        id: "introdb:intro",
        kind: "intro",
        start: 60,
        end: 120,
        manual: false,
      },
    ]);
    expect(t.room.videoTS).toBe(120);
    expect(chat).toEqual([]);
  });

  it("the Skip button works for anyone with the setting off, for intros and recaps, with a chat line", async () => {
    const t = await setup(service());
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    await hostEpisode(a);
    t.room.hostUserId = "someone-else"; // b isn't the host: skipping is like a seek
    const seeks = record<number>(a, "REC:seek");
    const chat = record<ChatMessage>(a, "REC:chat");
    b.emit("CMD:episodeSkip", { id: "introdb:recap", manual: true });
    await settle();
    expect(seeks).toEqual([40]);
    expect(chat.map((c) => [c.cmd, c.msg])).toEqual([["episodeSkip", "recap"]]);
    b.emit("CMD:episodeSkip", { id: "introdb:intro", manual: true });
    b.emit("CMD:episodeSkip", { id: "introdb:credits", manual: true });
    await settle();
    expect(seeks).toEqual([40, 120]);
  });

  it("undo seeks everyone back and stops auto skips; the button still works", async () => {
    const t = await setup(service());
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    t.room.roomSettings = { ...t.room.roomSettings, skipIntro: true };
    await hostEpisode(a);
    a.emit("CMD:episodeSkip", { id: "introdb:intro" });
    await settle();
    const aSeeks = record<number>(a, "REC:seek");
    const bSeeks = record<number>(b, "REC:seek");
    const skips = record<EpisodeSkipInfo | null>(b, "REC:episodeSkip");
    const snap = next<EpisodeSegmentsInfo | null>(b, "REC:episodeSegments");
    b.emit("CMD:episodeSkip", { action: "undo", id: "introdb:intro" });
    expect((await snap)?.unskipped).toEqual(["introdb:intro"]);
    await settle();
    expect(aSeeks).toEqual([60]);
    expect(bSeeks).toEqual([60]);
    expect(skips).toEqual([null]);
    expect(t.room.videoTS).toBe(60);
    await new Promise((r) => setTimeout(r, 5100));
    a.emit("CMD:episodeSkip", { id: "introdb:intro" });
    b.emit("CMD:episodeSkip", { action: "undo", id: "nope" });
    await settle();
    expect(aSeeks).toEqual([60]);
    a.emit("CMD:episodeSkip", { id: "introdb:intro", manual: true });
    await settle();
    expect(aSeeks).toEqual([60, 120]);
  }, 10_000);

  it("ghosts can't skip", async () => {
    Room.ghostSpectate = true;
    const t = await setup(service());
    cleanups.push(t.close);
    const a = await t.join();
    const g = await t.join(true);
    await hostEpisode(a);
    const seeks = record<number>(a, "REC:seek");
    g.emit("CMD:episodeSkip", { id: "introdb:intro", manual: true });
    await settle();
    expect(seeks).toEqual([]);
    expect(t.room.videoTS).toBe(0);
  });

  it("timestamps with an intro undo a fresh fixed skip; without intro info it stands", async () => {
    const t = await setup(service());
    cleanups.push(t.close);
    const a = await t.join();
    t.room.roomSettings = {
      ...t.room.roomSettings,
      skipIntro: true,
      skipIntroFallback: 90,
    };
    const intro = record<IntroSkipInfo | null>(a, "REC:introSkip");
    const seeks = record<number>(a, "REC:seek");
    await hostEpisode(a);
    await settle();
    expect(intro).toEqual([{ seconds: 90 }, null]);
    expect(seeks).toEqual([0]);
    expect(t.room.videoTS).toBe(0);
  });

  it("an intro at the very start replaces a fresh fixed skip directly, with the notice", async () => {
    const t = await setup(
      service(async () => ({
        segments: [{ id: "introdb:intro", kind: "intro", start: 0, end: 31 }],
        noIntro: false,
      })),
    );
    cleanups.push(t.close);
    const a = await t.join();
    t.room.roomSettings = {
      ...t.room.roomSettings,
      skipIntro: true,
      skipIntroFallback: 90,
    };
    const intro = record<IntroSkipInfo | null>(a, "REC:introSkip");
    const seeks = record<number>(a, "REC:seek");
    const skips = record<EpisodeSkipInfo | null>(a, "REC:episodeSkip");
    await hostEpisode(a);
    await settle();
    expect(intro).toEqual([{ seconds: 90 }, null]);
    // Straight from 1:30 to the intro's end, never back to 0
    expect(seeks).toEqual([31]);
    expect(t.room.videoTS).toBe(31);
    expect(skips).toEqual([
      { id: "introdb:intro", kind: "intro", start: 0, end: 31, manual: false },
    ]);
  });

  it("IntroDB's confirmed no-intro undoes it too, but not once someone played", async () => {
    const t = await setup(
      service(async (id) =>
        id.endsWith(":2")
          ? { segments: [], noIntro: true }
          : { segments: [], noIntro: false },
      ),
    );
    cleanups.push(t.close);
    const a = await t.join();
    t.room.roomSettings = {
      ...t.room.roomSettings,
      skipIntro: true,
      skipIntroFallback: 90,
    };
    const seeks = record<number>(a, "REC:seek");
    a.emit("CMD:host", VIDEO);
    await settle(20);
    a.emit("CMD:videoMeta", { url: VIDEO, meta: meta() });
    await settle();
    expect(seeks).toEqual([0]);

    // No intro info at all: the fallback stands
    a.emit("CMD:host", VIDEO2);
    await settle(20);
    a.emit("CMD:videoMeta", { url: VIDEO2, meta: meta("tt0903747:1:3") });
    await settle();
    expect(seeks).toEqual([0]);
    expect(t.room.videoTS).toBe(90);

    // Someone pressed play before the timestamps arrived
    a.emit("CMD:host", VIDEO);
    await settle(20);
    a.emit("CMD:play");
    a.emit("CMD:videoMeta", { url: VIDEO, meta: meta() });
    await settle();
    expect(seeks).toEqual([0]);
    expect(t.room.videoTS).toBe(90);
  });

  it("does nothing without a service", async () => {
    const t = await setup(null);
    cleanups.push(t.close);
    const a = await t.join();
    const got = record(a, "REC:episodeSegments");
    a.emit("CMD:host", VIDEO);
    await settle(20);
    a.emit("CMD:videoMeta", { url: VIDEO, meta: meta() });
    a.emit("CMD:episodeSkip", { id: "introdb:intro", manual: true });
    await settle();
    expect(got.filter(Boolean)).toEqual([]);
  });
});

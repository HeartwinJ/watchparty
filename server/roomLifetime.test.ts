// How long rooms live: unloading idle ones, the inactivity sweep, and deleting a room by every way there is, with
// people and ghosts in it and with lookups still running.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import { clearPlaylistCache, setYoutubeClient } from "./utils/youtube.ts";
import { lockup, playlistPageHtml, vid } from "./test/youtubePage.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const SHOW = "https://example.com/show.mkv";
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0903747:1:2",
  imdbId: "tt0903747",
  season: 1,
  episode: 2,
  title: "The Show",
  episodeTitle: "Two",
  poster: null,
  bingeGroup: null,
};
const NEXT_META = { ...META, id: "tt0903747:1:3", episode: 3 };

let app: TestApp;
let ownerBrowser: Browser;
let hostBrowser: Browser;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
  ownerBrowser = await app.owner();
  hostBrowser = await app.member("sam");
});
afterEach(async () => {
  clearPlaylistCache();
  await stopApps();
  vi.restoreAllMocks();
});

const lastActive = (roomId: string) =>
  app.db
    .prepare("SELECT lastUpdateTime AS t FROM rooms WHERE roomId = ?")
    .get(roomId)?.t;
/** The save loop, for a while */
async function running(ms: number) {
  for (let left = ms; left > 0; left -= HOUR) {
    await app.jump(Math.min(left, HOUR));
    app.ctx.persist();
  }
}

describe("idle rooms", () => {
  it("leave memory eight hours after the last person, and load again for the next", async () => {
    const roomId = await app.createRoom(hostBrowser);
    const host = await app.connect(hostBrowser, roomId);
    await running(20 * HOUR);
    expect(app.ctx.rooms.has(roomId)).toBe(true);
    await app.leave(host);
    await running(8 * HOUR - 60_000);
    expect(app.ctx.rooms.has(roomId)).toBe(true);
    await running(2 * 60_000);
    expect(app.ctx.rooms.has(roomId)).toBe(false);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    expect(log).toHaveBeenCalledWith("freeing room %s from memory", roomId);
    const back = await app.connect(hostBrowser, roomId);
    expect(back.last("REC:roomHost")).toMatchObject({ isHost: true });
  });

  it("loaded again after weeks, stay long enough for someone to join", async () => {
    const roomId = await app.createRoom(hostBrowser);
    await app.unload(roomId);
    await app.jump(30 * 24 * 3600_000);
    await app.browser().get(`/rooms${roomId}/info`);
    await app.advance(5000);
    app.ctx.persist();
    expect(app.ctx.rooms.has(roomId)).toBe(true);
  });

  it("stop their timer when they unload", async () => {
    // Past what logging in left behind
    await app.advance(70_000);
    const timers = vi.getTimerCount();
    const roomId = await app.createRoom(hostBrowser);
    const host = await app.connect(hostBrowser, roomId);
    host.emit("CMD:host", SHOW);
    await app.settle();
    await app.unload(roomId);
    await app.advance(70_000);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it("only count people: a ghost neither keeps the room nor says it was there", async () => {
    const roomId = await app.createRoom(hostBrowser);
    await app.unload(roomId);
    const before = lastActive(roomId);
    log.mockClear();
    const ghost = await app.connect(ownerBrowser, roomId);
    expect(ghost.got("REC:ghost")).toHaveLength(1);
    await running(9 * HOUR);
    expect(app.ctx.rooms.has(roomId)).toBe(false);
    expect(ghost.socket.connected).toBe(false);
    expect(lastActive(roomId)).toBe(before);
    expect(log).not.toHaveBeenCalled();
  });

  it("log again once someone visible came after the ghost", async () => {
    const roomId = await app.createRoom(hostBrowser);
    await app.unload(roomId);
    log.mockClear();
    await app.connect(ownerBrowser, roomId);
    await app.leave(await app.connect(hostBrowser, roomId));
    await running(9 * HOUR);
    expect(log).toHaveBeenCalledWith("freeing room %s from memory", roomId);
  });
});

describe("the inactivity sweep", () => {
  let roomId: string;
  beforeEach(async () => {
    roomId = await app.createRoom(hostBrowser);
    await app.unload(roomId);
  });
  const exists = () => app.saved(roomId) !== undefined;

  it("deletes a room nobody was in for that long, and not a day sooner", async () => {
    await app.jump(29 * DAY);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(true);
    await app.jump(2 * DAY);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(false);
    const [event] = app.db
      .prepare("SELECT * FROM audit_events WHERE kind = 'room.deleted'")
      .all();
    expect(event).toMatchObject({ roomId, actorId: null, detail: "inactive" });
    await expect(app.connect(hostBrowser, roomId)).rejects.toThrow(
      "Invalid namespace",
    );
  });

  it("keeps it while someone is in it, and after a visit", async () => {
    const host = await app.connect(hostBrowser, roomId);
    await app.jump(40 * DAY);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(true);
    app.ctx.persist();
    await app.leave(host);
    await running(DAY);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(true);
  });

  it("isn't put off by the join screen or a ghost, which aren't visits", async () => {
    await app.jump(31 * DAY);
    await app.browser().get(`/rooms${roomId}/info`);
    // Somebody may be about to join
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(true);
    await app.connect(await app.owner(), roomId);
    await app.jump(HOUR);
    app.ctx.persist();
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(false);
    expect(app.ctx.rooms.has(roomId)).toBe(false);
  });

  it("never takes a pinned room, until it's unpinned", async () => {
    const owner = await app.owner();
    await owner.post(`/admin/rooms${roomId}/pin`, { pinned: true });
    await app.jump(400 * DAY);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(true);
    const later = await app.owner();
    await later.post(`/admin/rooms${roomId}/pin`, { pinned: false });
    await app.jump(HOUR);
    app.ctx.sweepRooms(30);
    expect(exists()).toBe(false);
  });
});

/** Every way a room gets deleted while people are in it */
const DELETIONS: Record<
  string,
  {
    go: (roomId: string, host: Person) => unknown;
    /** Who did it: in what people are told, and in the activity log */
    by: "host" | null;
    actor: "sam" | "owner" | null;
  }
> = {
  "by its host in the room": {
    go: (_, host) => host.emit("CMD:deleteRoom"),
    by: "host",
    actor: "sam",
  },
  "by its host on Home": {
    go: (roomId) => hostBrowser.delete(`/rooms${roomId}`),
    by: null,
    actor: null,
  },
  "on the admin page": {
    go: (roomId) => ownerBrowser.delete(`/admin/rooms${roomId}`),
    by: null,
    actor: "owner",
  },
  "with others on the admin page": {
    go: (roomId) =>
      ownerBrowser.post("/admin/rooms/delete", { roomIds: [roomId.slice(1)] }),
    by: null,
    actor: "owner",
  },
};

describe.each(Object.entries(DELETIONS))("deleted %s", (_name, how) => {
  it("everyone is told and disconnected, and nothing of it is left", async () => {
    const other = await app.createRoom(ownerBrowser);
    // Past what logging in left behind
    await app.advance(70_000);
    const timers = vi.getTimerCount();
    const roomId = await app.createRoom(hostBrowser);
    const host = await app.connect(hostBrowser, roomId);
    const guestBrowser = await app.guest(roomId);
    const guest = await app.connect(guestBrowser, roomId);
    const ghost = await app.connect(ownerBrowser, roomId);
    const elsewhere = await app.connect(ownerBrowser, other);
    host.emit("CMD:name", "Sam");
    host.emit("CMD:host", SHOW);
    await app.settle();
    // Every timer a room can have: chat lines that wait, a call member on their way back, a History tab, its clock
    for (const p of [host, guest]) {
      p.emit("CMD:call", {
        action: "join",
        session: p.clientId,
        muted: true,
      });
    }
    await app.leave(guest);
    const back = await app.connect(guestBrowser, roomId, {
      clientId: guest.clientId,
      sessionId: guest.sessionId,
    });
    back.emit("CMD:historyList");
    host.emit("CMD:seek", 100);
    host.emit("CMD:subtitleOffset", 1);
    host.emit("CMD:roomSettings", { title: "Doomed" });
    await app.settle();
    const people = [host, back, ghost];
    for (const p of [...people, elsewhere]) {
      p.clear();
    }
    const reasons: string[] = [];
    people.forEach((p) => p.socket.once("disconnect", (r) => reasons.push(r)));

    await how.go(roomId, host);
    await app.settle();
    const by = how.by ? { id: host.clientId, name: "Sam" } : null;
    for (const p of people) {
      expect(p.heard()[0]).toEqual({
        event: "REC:roomDeleted",
        args: [{ by }],
      });
      expect(p.socket.connected).toBe(false);
    }
    // Not a dropped connection, which the page would try to restore
    expect(reasons).toEqual(Array(3).fill("io server disconnect"));
    expect(elsewhere.heard()).toEqual([]);

    expect(app.ctx.rooms.has(roomId)).toBe(false);
    await app.advance(70_000);
    app.ctx.persist();
    // Only what was there before: the other room's clock and connection
    expect(vi.getTimerCount()).toBe(timers + 1);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    for (const table of ["rooms", "history"]) {
      const rows = app.dump()[table] as { roomId: string }[];
      expect(rows.filter((r) => r.roomId === roomId)).toEqual([]);
    }
    // The admin page's log and watch time stay
    const sessions = app.db
      .prepare("SELECT leftAt FROM usage_sessions WHERE roomId = ?")
      .all(roomId);
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions.every((s) => s.leftAt !== null)).toBe(true);
    const actorId =
      how.actor === "sam"
        ? (hostBrowser as unknown as { userId: string }).userId
        : how.actor;
    expect(
      app.db
        .prepare("SELECT * FROM audit_events WHERE kind = 'room.deleted'")
        .all(),
    ).toEqual([expect.objectContaining({ roomId, actorId })]);

    const info = await app.browser().get(`/rooms${roomId}/info`);
    expect(info.status).toBe(404);
    for (const browser of [hostBrowser, guestBrowser, ownerBrowser]) {
      await expect(app.connect(browser, roomId)).rejects.toThrow(
        "Invalid namespace",
      );
    }
    expect(elsewhere.socket.connected).toBe(true);
  });
});

it("a failed delete keeps the room running", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const roomId = await app.createRoom(hostBrowser);
  const host = await app.connect(hostBrowser, roomId);
  app.db.exec(
    "CREATE TRIGGER stuck BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'disk'); END",
  );
  host.clear();
  host.emit("CMD:deleteRoom");
  await app.settle();
  expect(host.heard()).toEqual([]);
  expect((await hostBrowser.delete(`/rooms${roomId}`)).status).toBe(500);
  expect(warn).toHaveBeenCalledWith(
    "failed to delete room %s:",
    roomId,
    expect.anything(),
  );
  host.emit("CMD:chat", "still here");
  await app.settle();
  expect(host.lines()).toEqual([[host.clientId, "chat", "still here"]]);
});

describe("lookups that finish after the room is gone", () => {
  /** What's being looked up: answered only when the test says so */
  let answer: () => void;
  let asked: boolean;
  const later = <T>(value: T) => {
    asked = true;
    return new Promise<T>((resolve) => (answer = () => resolve(value)));
  };
  const YT = `https://www.youtube.com/watch?v=${vid("a")}`;
  const LIST = "https://www.youtube.com/playlist?list=PLroad";
  const playlistPage = () =>
    setYoutubeClient({
      apiKey: "",
      fetchFn: (() =>
        later(
          new Response(
            playlistPageHtml("Road trip", [
              lockup(vid("a"), "A"),
              lockup(vid("b"), "B"),
            ]),
          ),
        )) as typeof fetch,
    });
  const video = () =>
    setYoutubeClient({
      apiKey: "test-key",
      fetchFn: (() =>
        later(
          Response.json({
            items: [{ id: vid("a"), snippet: { title: "A video" } }],
          }),
        )) as unknown as typeof fetch,
    });
  const found = {
    kind: "found" as const,
    meta: NEXT_META,
    name: "Three",
    thumbnail: null,
    url: "https://example.com/next.mkv",
  };
  const showing = (host: Person) => {
    host.emit("CMD:host", SHOW);
    host.emit("CMD:videoMeta", { url: SHOW, meta: META });
  };

  const LOOKUPS: Record<string, (host: Person) => unknown> = {
    "a YouTube playlist to play": (host) => {
      playlistPage();
      host.emit("CMD:host", LIST);
    },
    "a YouTube playlist to queue": (host) => {
      playlistPage();
      host.emit("CMD:playlistAdd", LIST);
    },
    "a YouTube video to queue": (host) => {
      video();
      host.emit("CMD:playlistAdd", YT);
    },
    "a YouTube video for Watch later": (host) => {
      video();
      host.emit("CMD:watchlist", { action: "addLink", url: YT });
    },
    "SponsorBlock segments": (host) => {
      Room.sponsorBlock = {
        segments: () =>
          later([{ uuid: "s", category: "sponsor", start: 1, end: 9 }]),
      };
      host.emit("CMD:host", YT);
    },
    "an episode's segments": (host) => {
      Room.episodeSegments = {
        lookup: () =>
          later({
            segments: [{ id: "i", kind: "intro", start: 0, end: 60 }],
            noIntro: false,
          }),
      } as unknown as NonNullable<typeof Room.episodeSegments>;
      showing(host);
    },
    "the next episode": (host) => {
      Room.nextEpisodeResolver = () => later(found);
      showing(host);
      host.emit("CMD:nextEpisode", {
        action: "offer",
        url: SHOW,
        time: 990,
        duration: 1000,
      });
    },
    "an episode to play": (host) => {
      Room.episodeResolver = () => later(found);
      showing(host);
      host.emit("CMD:episodePlay", { id: NEXT_META.id, mode: "play" });
    },
    "an episode to queue": (host) => {
      Room.episodeResolver = () => later(found);
      showing(host);
      host.emit("CMD:episodePlay", { id: NEXT_META.id, mode: "queue" });
    },
    "titles for Pick together": async (host) => {
      Room.pickServices = {
        discover: {
          list: () =>
            later(
              [1, 2, 3, 4, 5].map((n) => ({
                id: "tt000000" + n,
                type: "movie",
                name: "Film " + n,
                year: 2000,
                poster: null,
                description: null,
                genres: ["Drama"],
                rating: 8,
                runtime: null,
              })),
            ),
        },
        catalog: null,
      } as unknown as NonNullable<typeof Room.pickServices>;
      host.emit("CMD:pick", { action: "start", types: ["movie"] });
      await app.settle();
      host.emit("CMD:pick", {
        action: "genres",
        genres: ["Drama"],
        types: ["movie"],
      });
    },
  };

  beforeEach(() => {
    asked = false;
  });

  it.each(Object.entries(LOOKUPS))("%s", async (_name, start) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const roomId = await app.createRoom(hostBrowser);
    const host = await app.connect(hostBrowser, roomId);
    await start(host);
    await app.settle();
    expect(asked).toBe(true);
    await hostBrowser.delete(`/rooms${roomId}`);
    await app.settle();
    const before = app.dump();
    answer();
    await app.advance(6000);
    app.ctx.persist();
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    expect(app.dump()).toEqual(before);
    expect(warn).not.toHaveBeenCalled();
  });

  it("an empty room that unloads meanwhile doesn't come back either", async () => {
    video();
    const roomId = await app.createRoom(hostBrowser);
    const host = await app.connect(hostBrowser, roomId);
    host.emit("CMD:playlistAdd", YT);
    await app.settle();
    await app.unload(roomId);
    const before = app.dump();
    answer();
    await app.advance(1000);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    expect(app.dump()).toEqual(before);
  });
});

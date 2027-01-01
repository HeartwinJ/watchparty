// How fast one person can send chat lines, change their name and change the video. The rest is dropped and only they
// are told, once. Counted per person: more tabs or devices don't give them more.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FLOOD_LIMITS } from "./floodLimits.ts";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const MOVIE = "https://example.com/movie.mp4";

const META = {
  source: "aiostreams",
  type: "series",
  id: "tt1:1:1",
  imdbId: "tt1",
  season: 1,
  episode: 1,
  title: "Show",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
};

let app: TestApp;
let roomId: string;
let hostBrowser: Browser;
let guestBrowser: Browser;
let host: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

async function start(config = {}) {
  app = await startApp({ clock: true, config });
  const open = config && "ADMIN_PASSWORD" in config;
  hostBrowser = open ? app.browser() : await app.member("sam");
  roomId = await app.createRoom(hostBrowser);
  guestBrowser = open ? app.browser() : await app.guest(roomId);
  host = await app.connect(hostBrowser, roomId);
  guest = await app.connect(guestBrowser, roomId);
}
const clear = () => app.people.forEach((p) => p.clear());

interface Flood {
  max: number;
  windowMs: number;
  message: string;
  before?: (p: Person) => void;
  send: (p: Person, i: number) => void;
  /** How many of them the others saw */
  seen: (by: Person) => number;
}
const chatSeen = (by: Person) =>
  by.lines().filter(([, cmd]) => cmd === "chat").length;

const FLOODS: Record<string, Flood> = {
  "chat lines": {
    max: 10,
    windowMs: 10_000,
    message: FLOOD_LIMITS.chat.message,
    send: (p, i) =>
      i % 2
        ? p.emit("CMD:chat", `line ${i}`)
        : p.emit("CMD:chatV2", { msg: `line ${i}` }),
    seen: chatSeen,
  },
  "name changes": {
    max: 5,
    windowMs: 60_000,
    message: FLOOD_LIMITS.name.message,
    // The page's own, sent when it connects
    before: (p) => p.emit("CMD:name", "Kim"),
    send: (p, i) => p.emit("CMD:name", `Kim ${i}`),
    seen: (by) => by.got("REC:nameMap").length,
  },
  "video changes": {
    max: 10,
    windowMs: 10_000,
    message: FLOOD_LIMITS.video.message,
    send: (p, i) => p.emit("CMD:host", i % 2 ? "" : `${MOVIE}?${i}`),
    seen: (by) => by.got("REC:host").length,
  },
};

describe.each(Object.entries(FLOODS))("%s", (_name, flood) => {
  const { max, windowMs, message } = flood;
  const send = async (p: Person, count: number) => {
    for (let i = 0; i < count; i++) {
      flood.send(p, i);
    }
    await app.settle();
  };
  const connected = async (p: Person) => {
    flood.before?.(p);
    await app.settle();
    return p;
  };

  it(`stop after ${max}, and only the sender hears of it, once per window`, async () => {
    await start();
    await connected(guest);
    await connected(host);
    clear();
    await send(guest, max);
    expect(flood.seen(host)).toBe(max);
    expect(guest.got("errorMessage")).toEqual([]);

    await send(guest, 15);
    expect(flood.seen(host)).toBe(max);
    expect(guest.got("errorMessage")).toEqual([message]);
    expect(host.got("errorMessage")).toEqual([]);
    // Nobody else is slowed down
    await send(host, 2);
    expect(flood.seen(host)).toBe(max + 2);

    await app.advance(windowMs);
    clear();
    await send(guest, max + 5);
    expect(flood.seen(host)).toBe(max);
    expect(guest.got("errorMessage")).toEqual([message]);
  });

  it("another tab or device of the same person counts with the first", async () => {
    await start();
    for (const [first, browser] of [
      [guest, guestBrowser],
      [host, await app.signIn("sam")],
    ] as const) {
      await connected(first);
      const second = await connected(await app.connect(browser, roomId));
      clear();
      await send(first, max);
      await send(second, 3);
      expect(flood.seen(second)).toBe(max);
      expect(second.got("errorMessage")).toEqual([message]);
      await app.advance(windowMs);
    }
  });

  it("neither does coming back", async () => {
    await start();
    await connected(guest);
    clear();
    await send(guest, max);
    await app.leave(guest);
    const back = await connected(
      await app.connect(guestBrowser, roomId, guest),
    );
    clear();
    await send(back, 3);
    expect(flood.seen(host)).toBe(0);
  });

  it("in open mode, where everyone is the same account, it's per browser", async () => {
    await start({ ADMIN_PASSWORD: "" });
    await connected(guest);
    await connected(host);
    clear();
    await send(guest, max + 1);
    await send(host, max);
    expect(flood.seen(host)).toBe(2 * max);
    expect(host.got("errorMessage")).toEqual([]);
  });
});

describe("names", () => {
  beforeEach(() => start());

  it("the one the page sends when it connects is never refused, however often it reconnects", async () => {
    for (let i = 0; i < 12; i++) {
      guest.emit("CMD:name", "Kim");
      await app.settle();
      await app.leave(guest);
      guest = await app.connect(guestBrowser, roomId, guest);
    }
    guest.emit("CMD:name", "Kim");
    // And leaves every change of their own
    for (let i = 0; i < 5; i++) {
      guest.emit("CMD:name", `Kim ${i}`);
    }
    await app.settle();
    expect(guest.got("errorMessage")).toEqual([]);
    expect(app.room(roomId).nameMap[guest.clientId]).toBe("Kim 4");
    // Out of changes: a dropped connection still gets its name back
    guest.emit("CMD:name", "too much");
    await app.leave(guest);
    guest = await app.connect(guestBrowser, roomId, guest);
    guest.emit("CMD:name", "Kim 5");
    await app.settle();
    expect(app.room(roomId).nameMap[guest.clientId]).toBe("Kim 5");
  });

  it("nothing malformed stands for it", async () => {
    guest.emit("CMD:name", "");
    for (let i = 0; i < 6; i++) {
      guest.emit("CMD:name", `Kim ${i}`);
    }
    await app.settle();
    expect(guest.got("errorMessage")).toEqual([]);
  });
});

describe("the video", () => {
  beforeEach(() => start());
  const flood = async (p: Person) => {
    for (let i = 0; i < 11; i++) {
      p.emit("CMD:host", `${MOVIE}?${i}`);
    }
    await app.settle();
  };
  const video = () => app.room(roomId).video;

  it("changes of every kind count, and what was refused is still there", async () => {
    host.emit("CMD:playlistAdd", MOVIE);
    host.emit("CMD:watchlist", { action: "addLink", url: MOVIE });
    await app.settle();
    // Something for the history
    host.emit("CMD:duration", 1000);
    host.emit("CMD:seek", 100);
    host.emit("CMD:pause");
    await app.settle();
    const [{ id }] = host.last("REC:watchlist");
    const entry = app.db.prepare("SELECT id FROM history").get() as any;
    host.emit("CMD:playlistAdd", `${MOVIE}?queued`);
    await app.settle();
    await flood(host);
    const last = video();
    expect(last).toBe(`${MOVIE}?9`);
    clear();
    host.emit("CMD:playlistPlay", { index: 0, url: `${MOVIE}?queued` });
    host.emit("CMD:watchlist", { action: "play", id });
    host.emit("CMD:historyPlay", { id: entry.id });
    host.emit("CMD:joinScreenShare", { file: false });
    host.emit("CMD:host", "");
    await app.settle();
    expect(guest.heard()).toEqual([]);
    // Every refused share is answered: the page captures the screen until it is
    expect(host.heard()).toEqual([
      {
        event: "REC:shareRefused",
        args: [{ message: FLOOD_LIMITS.video.message }],
      },
    ]);
    expect(video()).toBe(last);
    expect(app.room(roomId).playlist).toHaveLength(1);
  });

  it.each([
    [{ action: "play" }, "CMD:pick"],
    [{ id: "tt1:1:2", mode: "play" }, "CMD:episodePlay"],
  ])("also by %o", async (data, event) => {
    const resolver = vi.fn();
    Room.episodeResolver = resolver;
    for (let i = 0; i < 10; i++) {
      guest.emit("CMD:host", MOVIE);
    }
    guest.emit("CMD:videoMeta", { url: MOVIE, meta: META });
    await app.settle();
    clear();
    guest.emit(event, data);
    await app.settle();
    Room.episodeResolver = null;
    expect(guest.got("errorMessage")).toEqual([FLOOD_LIMITS.video.message]);
    expect(resolver).not.toHaveBeenCalled();
  });

  it("what changes by itself isn't limited, and doesn't count", async () => {
    for (let i = 0; i < 15; i++) {
      guest.emit("CMD:playlistAdd", `${MOVIE}?queued${i}`);
    }
    await flood(guest);
    for (let i = 0; i < 14; i++) {
      await app.advance(1100);
      const before = video();
      guest.emit("CMD:playlistNext", before);
      await app.settle();
      expect(video()).not.toBe(before);
    }
    expect(guest.got("errorMessage")).toHaveLength(1);
    guest.emit("CMD:host", MOVIE);
    await app.settle();
    expect(video()).toBe(MOVIE);
  });

  it("the sharer can always stop sharing", async () => {
    guest.emit("CMD:joinScreenShare", { file: false });
    for (let i = 0; i < 12; i++) {
      guest.emit("CMD:playlistPlay", { index: 0, url: "gone" });
    }
    await app.settle();
    for (let i = 0; i < 9; i++) {
      guest.emit("CMD:leaveScreenShare");
      guest.emit("CMD:joinScreenShare", { file: false });
    }
    await app.settle();
    expect(video()).toBe("screenshare://" + guest.clientId);
    guest.emit("CMD:leaveScreenShare");
    guest.emit("CMD:joinScreenShare", { file: false });
    await app.settle();
    expect(video()).toBe("");
    expect(guest.got("errorMessage")).toEqual([FLOOD_LIMITS.video.message]);
  });
});

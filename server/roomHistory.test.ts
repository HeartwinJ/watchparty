// What a room's watch history says after people watched something together, the History tab that lists it, and the
// series progress of the accounts that were there. The recorder's own rules are in utils/history.test.ts; staying true
// after changes from Home in historyUpdates.test.ts.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const FILM = "https://files.example.com/private/movie.mp4";
const CLIP = "https://files.example.com/private/clip.mp4";
const STREAM =
  "https://aio.example.com/api/v1/debrid/playback/STREAMSECRET/one.mkv";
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
const GONE = "That isn't in this room's history anymore.";

let app: TestApp;
let ownerBrowser: Browser;
let hostBrowser: Browser & { userId: string };
let meiBrowser: Browser & { userId: string };
let roomId: string;
let host: Person;
let mei: Person;
let guest: Person;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
  ownerBrowser = await app.owner();
  hostBrowser = await app.member("hana");
  meiBrowser = await app.member("mei");
});
beforeEach(async () => {
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  mei = await app.connect(meiBrowser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  await send(host, "CMD:roomSettings", { readyCheck: false });
  clearAll();
});
afterEach(async () => {
  await app.clearRooms();
  app.db.exec("DELETE FROM series_progress; DELETE FROM history");
});
afterAll(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clearAll = () => app.people.forEach((p) => p.clear());
async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
/** Hosts something and watches it up to `position`, playing */
async function watch(
  url: string,
  position: number,
  opts: { meta?: VideoMeta; duration?: number; by?: Person } = {},
) {
  const by = opts.by ?? guest;
  await send(by, "CMD:host", url);
  if (opts.meta) {
    await send(by, "CMD:videoMeta", { url, meta: opts.meta });
  }
  if (opts.duration) {
    await send(by, "CMD:duration", opts.duration);
  }
  await app.advance(1100);
  await send(by, "CMD:ts", position);
}
const rows = () =>
  app
    .dump()
    .history.map((h: any) => [
      h.title,
      h.position,
      h.duration,
      Boolean(h.finished),
    ]);
const items = (p: Person) => p.last<RoomHistoryInfo>("REC:history")?.items;
async function openTab(p: Person) {
  await send(p, "CMD:historyList");
  return items(p)!;
}
/** Long enough for a change to reach the open tabs */
const broadcast = () => app.advance(600);

describe("what's recorded", () => {
  it("an episode by its name, with the length and where they paused or jumped to", async () => {
    await watch(STREAM, 100, { meta, duration: 1000 });
    await send(mei, "CMD:seek", 300);
    expect(rows()).toEqual([["Example Show", 300, 1000, false]]);
    await app.advance(1100);
    await send(guest, "CMD:ts", 320);
    await send(host, "CMD:pause");
    expect(rows()).toEqual([["Example Show", 320, 1000, false]]);
    await send(mei, "CMD:seek", 950);
    expect(rows()).toEqual([["Example Show", 950, 1000, true]]);
  });

  it("the one before when another starts: as far as it was, or finished when it ended", async () => {
    await watch(FILM, 120);
    await watch(CLIP, 40);
    await send(mei, "CMD:playlistAdd", { url: STREAM, name: "Next" });
    await send(guest, "CMD:playlistNext", CLIP);
    expect(rows()).toEqual([
      ["movie.mp4", 120, null, false],
      ["clip.mp4", 40, null, true],
    ]);
  });

  it("a queued video someone plays, by its name in the queue", async () => {
    await watch(CLIP, 40);
    await send(mei, "CMD:playlistAdd", { url: FILM, name: "Holiday 2025" });
    await send(guest, "CMD:playlistPlay", { index: 0, url: FILM });
    await app.advance(1100);
    await send(guest, "CMD:ts", 30);
    await send(guest, "CMD:pause");
    expect(rows()).toEqual([
      ["clip.mp4", 40, null, false],
      ["Holiday 2025", 30, null, false],
    ]);
  });

  it("nothing of shares, live streams, or a look of a few seconds", async () => {
    await send(host, "CMD:joinScreenShare", { file: false });
    await send(guest, "CMD:duration", "lots");
    await send(guest, "CMD:seek", 100);
    await send(guest, "CMD:pause");
    await send(host, "CMD:leaveScreenShare");
    await watch(FILM, 9);
    await send(guest, "CMD:pause");
    await watch(CLIP, -60);
    await send(guest, "CMD:pause");
    expect(rows()).toEqual([]);
  });

  it("an entry deleted while it plays comes back only as it's watched further", async () => {
    await watch(FILM, 100);
    await send(host, "CMD:pause");
    const [entry] = await openTab(host);
    await send(host, "CMD:historyRemove", { id: entry.id });
    await app.advance(40_000);
    expect(rows()).toEqual([]);
    await send(host, "CMD:play");
    await app.advance(1100);
    await send(guest, "CMD:ts", 140);
    await app.advance(31_000);
    expect(rows()).toEqual([["movie.mp4", 140, null, false]]);
  });

  it("stops with the last person, though the video wasn't paused", async () => {
    await watch(FILM, 100);
    await send(guest, "CMD:seek", 200);
    for (const p of [host, mei, guest]) {
      await app.leave(p);
    }
    const before = app.dump().history;
    app.room(roomId).videoTS = 900;
    await app.advance(70_000);
    expect(app.dump().history).toEqual(before);
  });
});

describe("the History tab", () => {
  it("lists this room's, newest first, when asked and not before, without links", async () => {
    const other = await app.createRoom(hostBrowser);
    await app.connect(hostBrowser, other);
    const there = app.people.at(-1)!;
    await watch("https://example.com/elsewhere.mp4", 50, { by: there });
    await send(there, "CMD:pause");
    await watch(FILM, 120);
    await watch(STREAM, 60, { meta });
    await send(host, "CMD:pause");
    const late = await app.connect(await app.guest(roomId), roomId);
    await broadcast();
    for (const p of app.people) {
      expect(p.got("REC:history")).toEqual([]);
    }
    const list = await openTab(late);
    expect(
      list.map((i) => [i.title, i.subtitle, i.position, i.finished]),
    ).toEqual([
      ["Example Show", "S01E02 · Second", 60, false],
      ["movie.mp4", null, 120, false],
    ]);
    expect(JSON.stringify(list)).not.toMatch(/https?:|private|SECRET/);
    expect(guest.got("REC:history")).toEqual([]);
  });

  it("follows changes where it's open, and once per burst", async () => {
    await openTab(mei);
    clearAll();
    await watch(FILM, 50);
    await send(guest, "CMD:seek", 100);
    await send(guest, "CMD:seek", 200);
    await send(guest, "CMD:pause");
    await broadcast();
    expect(mei.got<RoomHistoryInfo>("REC:history")).toMatchObject([
      { items: [{ title: "movie.mp4", position: 200 }] },
    ]);
    expect([host, guest].map((p) => p.got("REC:history"))).toEqual([[], []]);
  });

  it("anyone plays an entry where the room left off, or a finished one from the start", async () => {
    await watch(STREAM, 321, { meta, duration: 1000 });
    await watch(FILM, 990, { duration: 1000 });
    await send(host, "CMD:pause");
    const [finished, half] = await openTab(guest);
    await send(host, "CMD:host", CLIP);
    clearAll();
    await send(guest, "CMD:historyPlay", { id: half.id });
    for (const p of app.people) {
      expect(p.last("REC:host")).toMatchObject({ video: STREAM, videoTS: 321 });
      expect(p.last("REC:videoMeta")).toEqual(meta);
      expect(p.lines()).toEqual([[guest.clientId, "host", STREAM]]);
    }
    await send(mei, "CMD:historyPlay", { id: finished.id });
    expect(host.last("REC:host")).toMatchObject({ video: FILM, videoTS: 0 });
  });

  it("anyone queues one, with its title and episode", async () => {
    await watch(STREAM, 100, { meta });
    await send(host, "CMD:host", CLIP);
    const [entry] = await openTab(guest);
    clearAll();
    await send(guest, "CMD:historyQueue", { id: entry.id });
    expect(mei.last("playlist")).toMatchObject([
      { url: STREAM, name: "Example Show · S01E02 · Second", meta },
    ]);
  });

  it("only the host removes one; everyone who has it open sees it go", async () => {
    await watch(FILM, 100);
    await send(host, "CMD:host", CLIP);
    const [entry] = await openTab(guest);
    await openTab(mei);
    for (const p of [guest, mei]) {
      await send(p, "CMD:historyRemove", { id: entry.id });
      expect(p.got("errorMessage")).toEqual([
        "Only the room's host can do that.",
      ]);
    }
    expect(rows()).toHaveLength(1);
    clearAll();
    await send(host, "CMD:historyRemove", { id: entry.id });
    await broadcast();
    expect([items(guest), items(mei)]).toEqual([[], []]);
    // Someone with the old list still on screen
    await send(guest, "CMD:historyPlay", { id: entry.id });
    expect(guest.last("errorMessage")).toBe(GONE);
    expect(app.room(roomId).video).toBe(CLIP);
  });

  it("another room's entries, and junk, aren't there to play, queue or remove", async () => {
    await watch(FILM, 100);
    await send(host, "CMD:pause");
    const [entry] = await openTab(host);
    const other = await app.createRoom(hostBrowser);
    const there = await app.connect(hostBrowser, other);
    there.clear();
    for (const bad of [{ id: entry.id }, { id: "1" }, null, { id: -1 }, 5]) {
      await send(there, "CMD:historyPlay", bad);
      await send(there, "CMD:historyQueue", bad);
      await send(there, "CMD:historyRemove", bad);
    }
    expect(there.log).toEqual(
      Array.from({ length: 15 }, () => ({
        event: "errorMessage",
        args: [GONE],
      })),
    );
    expect(rows()).toHaveLength(1);
  });

  it("a ghost can read along, and do nothing", async () => {
    await watch(FILM, 100);
    await send(host, "CMD:host", CLIP);
    const ghost = await app.connect(ownerBrowser, roomId);
    const [entry] = await openTab(ghost);
    // Past the chat line about the settings
    await app.advance(10_000);
    clearAll();
    for (const event of ["historyPlay", "historyQueue", "historyRemove"]) {
      await send(ghost, `CMD:${event}`, { id: entry.id });
    }
    await broadcast();
    for (const p of app.people) {
      expect(p.events()).toEqual([]);
    }
    await send(mei, "CMD:host", FILM);
    await app.advance(1100);
    await send(mei, "CMD:seek", 222);
    await broadcast();
    expect(items(ghost)).toMatchObject([{ position: 222 }]);
  });

  it("answers ten times in ten seconds", async () => {
    for (let i = 0; i < 15; i++) {
      guest.emit("CMD:historyList");
    }
    await app.settle();
    expect(guest.got("REC:history")).toHaveLength(10);
    await app.advance(10_000);
    await openTab(guest);
    expect(guest.got("REC:history")).toHaveLength(11);
  });

  it("is empty, and the room goes on, when the database fails", async () => {
    await watch(FILM, 100);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prepare = vi.spyOn(app.db, "prepare").mockImplementation(() => {
      throw new Error("disk full");
    });
    try {
      expect(await openTab(guest)).toEqual([]);
      await send(guest, "CMD:pause");
      expect(mei.got("REC:pause")).toHaveLength(1);
      expect(warn.mock.calls.length).toBeGreaterThan(0);
    } finally {
      prepare.mockRestore();
      warn.mockRestore();
    }
    await app.advance(10_000);
    await send(guest, "CMD:play");
    await send(guest, "CMD:pause");
    expect(await openTab(guest)).toMatchObject([{ title: "movie.mp4" }]);
  });

  it("says nothing after the room is deleted with a change on the way", async () => {
    await openTab(guest);
    await watch(FILM, 100);
    await send(host, "CMD:pause");
    clearAll();
    await send(host, "CMD:deleteRoom");
    await broadcast();
    expect(guest.got("REC:history")).toEqual([]);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  });
});

describe("series progress", () => {
  const progress = () =>
    (app.dump().series_progress as any[])
      .map((p) => [p.userId, p.episode, p.position, Boolean(p.finished)])
      .sort();
  const everyone = (...rest: unknown[]) =>
    [
      [hostBrowser.userId, ...rest],
      [meiBrowser.userId, ...rest],
    ].sort();

  it("is every account's that's there; not a guest's, a ghost's or that of someone who left", async () => {
    await app.connect(ownerBrowser, roomId);
    await watch(STREAM, 100, { meta, duration: 1000 });
    await send(guest, "CMD:seek", 300);
    expect(progress()).toEqual(everyone(2, 300, false));
    await app.leave(mei);
    await send(guest, "CMD:seek", 500);
    expect(progress()).toEqual(
      [
        [hostBrowser.userId, 2, 500, false],
        [meiBrowser.userId, 2, 300, false],
      ].sort(),
    );
  });

  it("is on the Home of each of them, without a link", async () => {
    await watch(STREAM, 100, { meta, duration: 1000 });
    await send(guest, "CMD:seek", 300);
    for (const browser of [hostBrowser, meiBrowser]) {
      const reply = await browser.get("/history/series");
      expect(reply.json).toMatchObject([
        { title: "Example Show", season: 1, episode: 2, position: 300 },
      ]);
      expect(reply.text).not.toContain("SECRET");
    }
    // The room's history is its host's alone
    expect((await hostBrowser.get("/history")).json).toHaveLength(1);
    expect((await meiBrowser.get("/history")).json).toEqual([]);
    expect((await ownerBrowser.get("/history/series")).json).toEqual([]);
  });

  it("finishes with the episode, and moves to another one chosen later", async () => {
    await watch(STREAM, 950, { meta, duration: 1000 });
    await send(guest, "CMD:pause");
    expect(progress()).toEqual(everyone(2, 950, true));
    const url = STREAM.replace("one", "two");
    await watch(url, 60, {
      meta: { ...meta, id: "tt0000001:1:1", episode: 1 },
    });
    await send(guest, "CMD:pause");
    expect(progress()).toEqual(everyone(1, 60, false));
  });

  it("films and plain links have none", async () => {
    await watch(FILM, 100);
    await watch(STREAM, 100, {
      meta: { ...meta, type: "movie", season: null, episode: null },
    });
    await send(guest, "CMD:pause");
    expect(rows()).toHaveLength(2);
    expect(progress()).toEqual([]);
  });
});

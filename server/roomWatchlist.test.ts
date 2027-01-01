// Watch later in a room, with two members, one of them in two rooms and two tabs, and a guest: whose list it is, who
// hears about it, and how a saved link or title gets to play. What never leaks is in watchlistPrivacy.test.ts, adding to the queue in
// watchlistToQueue.test.ts, the store in utils/watchlistStore.test.ts.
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
import { addWatchlistTitle } from "./utils/watchlistStore.ts";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  episodeMeta,
  film,
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  playbackUrl,
  serveShow,
  SHOW,
  SHOW_ID,
  SITES,
} from "./test/outside.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const CLIP = "https://files.example.com/films/clip.mp4";
const movie = (n: number, title = `Film ${n}`) => ({
  type: "movie",
  catalogId: film(n).id,
  title,
});
const series = { type: "series", catalogId: SHOW_ID, title: SHOW.name };

let app: TestApp;
let outside: Outside;
let hostBrowser: Browser & { userId: string };
let meiBrowser: Browser & { userId: string };
let roomId: string;
let host: Person;
let mei: Person;
let guest: Person;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({
    clock: true,
    config: { ...OUTSIDE_CONFIG, GHOST_SPECTATE: true },
  });
  hostBrowser = await app.member("hana");
  meiBrowser = await app.member("mei");
});
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  serveShow(outside);
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  mei = await app.connect(meiBrowser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  clearAll();
});
afterEach(async () => {
  await app.clearRooms();
  app.db.exec("DELETE FROM watchlist; DELETE FROM series_progress");
  await app.jump(7 * 3600_000);
  warn.mockRestore();
});
afterAll(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

const clearAll = () => app.people.forEach((p) => p.clear());
async function send(p: Person, cmd: unknown) {
  p.emit("CMD:watchlist", cmd);
  await app.settle();
}
const list = (p: Person) => p.last<WatchlistItem[]>("REC:watchlist")!;
const titles = (p: Person) => list(p)?.map((i) => i.title);
const add = (p: Person, item: object) => send(p, { action: "add", item });
const addLink = (p: Person, url: string, name?: string) =>
  send(p, { action: "addLink", url, name });
const opened = (p: Person) => p.got<WatchlistOpen>("REC:watchlistOpen");

describe("whose list it is", () => {
  it("each account's own, the same in every room and on Home; guests have none", async () => {
    await add(host, movie(1));
    await add(mei, movie(2));
    expect([titles(host), titles(mei)]).toEqual([["Film 1"], ["Film 2"]]);
    for (const p of app.people) {
      expect(p.events()).not.toContain("REC:chat");
    }
    const other = await app.connect(
      hostBrowser,
      await app.createRoom(hostBrowser),
    );
    expect(titles(other)).toEqual(["Film 1"]);
    expect((await hostBrowser.get("/watchlist")).json).toEqual(list(other));

    await add(guest, movie(3));
    await addLink(guest, CLIP);
    await send(guest, { action: "list" });
    expect(guest.events()).toEqual([]);
    expect(app.dump().watchlist).toHaveLength(2);
  });

  it("another room, or Home, has the changes when it asks or opens again", async () => {
    const other = await app.connect(
      hostBrowser,
      await app.createRoom(hostBrowser),
    );
    other.clear();
    await add(host, movie(1));
    expect(other.events()).toEqual([]);
    await send(other, { action: "list" });
    expect(titles(other)).toEqual(["Film 1"]);
    const [item] = list(other);
    await hostBrowser.delete(`/watchlist/${item.id}`);
    await send(host, { action: "list" });
    expect(titles(host)).toEqual([]);
  });

  it("nobody can touch someone else's items, whose ids they might know", async () => {
    await add(host, movie(1));
    await add(host, movie(2));
    await addLink(host, CLIP);
    const before = app.dump().watchlist;
    const [first, , link] = list(host);
    clearAll();
    for (const p of [mei, guest]) {
      await send(p, { action: "remove", id: first.id });
      await send(p, { action: "move", id: first.id, toIndex: 1 });
      await send(p, { action: "open", id: first.id });
      await send(p, { action: "play", id: link.id });
      await send(p, { action: "queue", id: link.id });
    }
    expect(app.dump().watchlist).toEqual(before);
    for (const p of app.people) {
      expect(p.events()).toEqual([]);
    }
    expect(app.room(roomId).video).toBe("");
  });

  it("a ghost has none in the room, and can't change their own from there", async () => {
    const owner = await app.owner();
    const ghost = await app.connect(owner, roomId);
    await add(ghost, movie(1));
    await send(ghost, { action: "list" });
    expect(ghost.events()).not.toContain("REC:watchlist");
    expect((await owner.get("/watchlist")).json).toEqual([]);
  });

  it("isn't saved with the room (an old room's own list is ignored), and survives its deletion", async () => {
    await add(host, movie(1));
    await app.unload(roomId);
    expect(app.saved(roomId)).not.toHaveProperty("watchlist");
    app.db
      .prepare("UPDATE rooms SET data = json_set(data, '$.watchlist', 'old')")
      .run();
    host = await app.connect(hostBrowser, roomId);
    app.ctx.persist();
    expect(app.saved(roomId)).not.toHaveProperty("watchlist");
    expect(titles(host)).toEqual(["Film 1"]);
    host.emit("CMD:deleteRoom");
    await app.settle();
    expect((await hostBrowser.get("/watchlist")).json).toMatchObject([
      { title: "Film 1" },
    ]);
  });
});

describe("changing it", () => {
  it("adds once, moves and removes; every tab follows", async () => {
    const tab = await app.connect(hostBrowser, roomId);
    clearAll();
    for (const n of [1, 2, 3]) {
      await add(host, movie(n));
    }
    await add(host, movie(1, "Again"));
    expect(tab.got("REC:watchlist")).toHaveLength(3);
    const [one, two] = list(tab);
    await send(tab, { action: "move", id: one.id, toIndex: 2 });
    expect(titles(host)).toEqual(["Film 2", "Film 3", "Film 1"]);
    await send(host, { action: "remove", id: two.id });
    expect(titles(tab)).toEqual(["Film 3", "Film 1"]);
    clearAll();
    await send(host, { action: "remove", id: two.id });
    await send(host, { action: "move", id: "nope", toIndex: 0 });
    expect(host.events()).toEqual([]);
  });

  it("links get the name they came with, a file name, or a YouTube title and picture; never twice", async () => {
    await addLink(host, CLIP);
    await addLink(host, "https://files.example.com/other.mp4", "My clip");
    await addLink(host, "https://youtu.be/dQw4w9WgXcQ");
    clearAll();
    await addLink(host, CLIP, "Same link");
    await addLink(host, "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5");
    expect(host.events()).toEqual([]);
    await send(host, { action: "list" });
    expect(list(host).map((i) => [i.kind, i.title, i.poster])).toEqual([
      ["link", "clip.mp4", null],
      ["link", "My clip", null],
      [
        "youtube",
        "YouTube video",
        "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
      ],
    ]);
    expect(JSON.stringify(host.log)).not.toContain("files.example.com");
  });

  it("a YouTube link gets the video's title when it can be looked up, and is saved without one when not", async () => {
    const link = (c: string) =>
      `https://www.youtube.com/watch?v=${c.repeat(11)}`;
    setYoutubeClient({
      apiKey: "YTSECRET",
      fetchFn: (async (url: URL) => {
        if (url.searchParams.get("id") !== "a".repeat(11)) {
          throw new Error(`no answer from ${url}`);
        }
        const thumbnails = { default: { url: "https://i.example/a.jpg" } };
        return Response.json({
          items: [
            { id: "a".repeat(11), snippet: { title: "Trailer", thumbnails } },
          ],
        });
      }) as unknown as typeof fetch,
    });
    try {
      await addLink(host, link("a"));
      await app.until(() => expect(titles(host)).toEqual(["Trailer"]));
      expect(list(host)[0].poster).toBe("https://i.example/a.jpg");
      await addLink(host, link("b"));
      await app.until(() =>
        expect(titles(host)).toEqual(["Trailer", "YouTube video"]),
      );
      expect(warn.mock.calls).toEqual([
        ["[watchlist] YouTube lookup failed:", "Error"],
      ]);
    } finally {
      setYoutubeClient({ apiKey: "" });
    }
  });

  it("holds 100: only who adds one more is told", async () => {
    for (let i = 0; i < 99; i++) {
      addWatchlistTitle(app.db, hostBrowser.userId, {
        type: "movie",
        catalogId: `tt${i + 1}`,
        title: "Old",
      });
    }
    const tab = await app.connect(hostBrowser, roomId);
    clearAll();
    await add(host, movie(1));
    expect(list(host)).toHaveLength(100);
    clearAll();
    await add(host, movie(2));
    await addLink(host, CLIP);
    const full =
      "Your Watch later list is full (100 titles). Remove something first.";
    expect(host.got("errorMessage")).toEqual([full, full]);
    expect(tab.events()).toEqual([]);
    const [oldest] = (await hostBrowser.get("/watchlist")).json;
    await send(host, { action: "remove", id: oldest.id });
    await add(host, movie(2));
    expect(titles(host)!.at(-1)).toBe("Film 2");
  });

  it("ignores what makes no sense, and more than 30 commands in 10 seconds", async () => {
    for (const bad of [
      null,
      "add",
      { action: "add", item: { ...movie(1), catalogId: "evil" } },
      { action: "addLink", url: "javascript:alert(1)" },
      { action: "remove", id: { $gt: "" } },
    ]) {
      await send(host, bad);
    }
    expect(host.events()).toEqual([]);
    for (let i = 0; i < 40; i++) {
      host.emit("CMD:watchlist", { action: "list" });
    }
    await app.settle();
    expect(host.got("REC:watchlist")).toHaveLength(30);
    await app.advance(10_000);
    await send(host, { action: "list" });
    expect(host.got("REC:watchlist")).toHaveLength(31);
  });
});

describe("playing a saved link", () => {
  it("plays for everyone, as their choice, and leaves only their list", async () => {
    await addLink(mei, CLIP, "My clip");
    await addLink(host, CLIP);
    const [item] = list(mei);
    clearAll();
    await send(mei, { action: "play", id: item.id });
    for (const p of app.people) {
      expect(p.last("REC:host")).toMatchObject({ video: CLIP, paused: false });
      expect(p.lines()).toEqual([[mei.clientId, "host", CLIP]]);
    }
    expect(titles(mei)).toEqual([]);
    expect(host.got("REC:watchlist")).toEqual([]);
    expect((await hostBrowser.get("/watchlist")).json).toHaveLength(1);
    // In the history under its name
    await app.advance(1100);
    guest.emit("CMD:ts", 60);
    guest.emit("CMD:pause");
    await app.settle();
    expect(app.dump().history).toMatchObject([{ title: "My clip" }]);
    // Once
    clearAll();
    await send(mei, { action: "play", id: item.id });
    expect(host.events()).toEqual([]);
  });

  it("a title can't be played or queued without choosing a stream", async () => {
    await add(host, movie(1));
    const [item] = list(host);
    clearAll();
    await send(host, { action: "play", id: item.id });
    await send(host, { action: "queue", id: item.id });
    expect(host.events()).toEqual([]);
    expect((await hostBrowser.get("/watchlist")).json).toHaveLength(1);
  });
});

describe("opening a saved title", () => {
  const open = async (p: Person, item: object) => {
    await add(p, item);
    const id = list(p).at(-1)!.id;
    clearAll();
    await send(p, { action: "open", id });
    await app.until(() => expect(opened(p)).toHaveLength(1));
    expect(opened(p)[0].id).toBe(id);
    return opened(p)[0].meta;
  };
  async function watched(p: Person, n: number, position: number) {
    const url = playbackUrl(`${SHOW_ID}:1:${n}`);
    p.emit("CMD:host", url);
    p.emit("CMD:videoMeta", { url, meta: episodeMeta(1, n) });
    p.emit("CMD:duration", 1200);
    await app.settle();
    await app.advance(1100);
    p.emit("CMD:ts", position);
    p.emit("CMD:pause");
    await app.settle();
  }
  const at = (n: number) => ({ ...episodeMeta(1, n), bingeGroup: null });

  it("is the film itself, and only who asked hears it", async () => {
    expect(await open(host, movie(1))).toEqual({
      source: "aiostreams",
      type: "movie",
      id: film(1).id,
      imdbId: film(1).id,
      season: null,
      episode: null,
      title: "Film 1",
      episodeTitle: null,
      poster: null,
      bingeGroup: null,
    });
    expect([mei.events(), guest.events()]).toEqual([[], []]);
  });

  it("a series starts at its first episode", async () => {
    expect(await open(host, series)).toMatchObject({
      id: `${SHOW_ID}:1:1`,
      episodeTitle: "Part 1.1",
    });
  });

  it("or where this room is in it, also for someone who wasn't there", async () => {
    await watched(host, 2, 600);
    const late = await app.connect(await app.member("lia"), roomId);
    expect(await open(late, series)).toEqual(at(2));
  });

  it("or after the last one the account finished, in any room", async () => {
    const other = await app.connect(
      meiBrowser,
      await app.createRoom(meiBrowser),
    );
    await watched(other, 2, 1190);
    expect(await open(mei, series)).toMatchObject({ id: `${SHOW_ID}:1:3` });
    // Hana wasn't there
    expect(await open(host, series)).toMatchObject({ id: `${SHOW_ID}:1:1` });
  });

  it("without the catalog there's no episode, and the log says only why", async () => {
    outside.down(SITES.cinemeta);
    expect(await open(host, series)).toBeNull();
    expect(warn.mock.calls).toEqual([
      ["[watchlist] episode lookup failed:", "AddonError"],
    ]);
  });

  it("a link, or something not on the list, has no answer", async () => {
    await addLink(host, CLIP);
    const [link] = list(host);
    clearAll();
    await send(host, { action: "open", id: link.id });
    await send(host, { action: "open", id: "nope" });
    await app.quiet();
    expect(host.events()).toEqual([]);
  });
});

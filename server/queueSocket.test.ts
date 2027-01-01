// The queue when several things happen at once: quick adds with slow lookups, and two people using the same item.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/now.mp4";

let app: TestApp;
let roomId: string;
let owner: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  owner.emit("CMD:host", VIDEO);
  await app.settle();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

describe("quick adds", () => {
  const yt = (c: string) => `https://www.youtube.com/watch?v=${c.repeat(11)}`;
  /** Answers a video's lookup (by its letter); without an answer it hangs */
  let lookups: Map<
    string,
    { resolve: (r: Response) => void; reject: (e: Error) => void }
  >;
  const answer = async (c: string) => {
    lookups.get(c)!.resolve(
      Response.json({
        items: [{ id: c.repeat(11), snippet: { title: `Video ${c}` } }],
      }),
    );
    await app.advance(10);
  };
  const names = () =>
    guest.last<PlaylistVideo[]>("playlist")!.map((v) => v.name);

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    lookups = new Map();
    setYoutubeClient({
      apiKey: "test-key",
      fetchFn: ((url: URL) =>
        new Promise<Response>((resolve, reject) => {
          const id = new URL(url).searchParams.get("id")!;
          lookups.set(id[0], { resolve, reject });
        })) as unknown as typeof fetch,
    });
  });

  it("keep the order they arrived in, whoever's lookup is first", async () => {
    owner.emit("CMD:playlistAdd", yt("a"));
    await app.settle();
    guest.emit("CMD:playlistAdd", yt("b"));
    await app.settle();
    owner.emit("CMD:playlistAdd", "https://example.com/c.mp4");
    await app.settle();
    await answer("b");
    await answer("a");
    expect(names()).toEqual([
      "Video a",
      "Video b",
      "https://example.com/c.mp4",
    ]);
  });

  it("start with the first one in a room without a video", async () => {
    owner.emit("CMD:host", "");
    owner.emit("CMD:playlistAdd", yt("a"));
    owner.emit("CMD:playlistAdd", yt("b"));
    await app.settle();
    await answer("b");
    await answer("a");
    expect(app.room(roomId).video).toBe(yt("a"));
    expect(names()).toEqual(["Video b"]);
  });

  it("a link that's far too long isn't added, and holds nothing up", async () => {
    owner.emit("CMD:playlistAdd", VIDEO + "?" + "x".repeat(20_000));
    owner.emit("CMD:playlistAdd", "https://example.com/c.mp4");
    await app.settle();
    expect(names()).toEqual(["https://example.com/c.mp4"]);
  });

  it("a failed lookup keeps its place", async () => {
    owner.emit("CMD:playlistAdd", yt("a"));
    owner.emit("CMD:playlistAdd", yt("b"));
    await app.settle();
    await answer("b");
    lookups.get("a")!.reject(new Error("quota"));
    await app.advance(10);
    expect(names()).toEqual([yt("a"), "Video b"]);
  });

  it("a lookup that hangs only holds up the others for a few seconds", async () => {
    owner.emit("CMD:playlistAdd", yt("a"));
    owner.emit("CMD:playlistAdd", yt("b"));
    owner.emit("CMD:playlistAdd", "https://example.com/c.mp4");
    await app.settle();
    await answer("b");
    await app.advance(6000);
    expect(names()).toEqual(["Video b", "https://example.com/c.mp4"]);
    // Nothing waits for it from then on, and it's added when it does answer
    owner.emit("CMD:playlistAdd", "https://example.com/d.mp4");
    await app.settle();
    expect(names()).toHaveLength(3);
    await answer("a");
    expect(names().at(-1)).toBe("Video a");
  });
});

describe("two people using the same item", () => {
  const url = (n: string) => `https://example.com/${n}.mp4`;
  const meta = {
    source: "aiostreams",
    type: "movie",
    id: "tt0111161",
    imdbId: "tt0111161",
    season: null,
    episode: null,
    title: "The Movie",
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  };
  const queue = () =>
    guest.last<PlaylistVideo[]>("playlist")!.map((v) => v.url);

  beforeEach(async () => {
    owner.emit("CMD:playlistAdd", { url: url("a"), name: "A", meta });
    for (const n of ["b", "c", "d"]) {
      owner.emit("CMD:playlistAdd", url(n));
    }
    await app.settle();
    guest.clear();
  });

  it("both pressing Play now plays it once and leaves the next one", async () => {
    owner.emit("CMD:playlistPlay", { index: 0, url: url("a") });
    guest.emit("CMD:playlistPlay", { index: 0, url: url("a") });
    await app.settle();
    expect(queue()).toEqual([url("b"), url("c"), url("d")]);
    expect(guest.got("REC:host")).toHaveLength(1);
    expect(guest.last("REC:host")).toMatchObject({
      video: url("a"),
      paused: false,
    });
    expect(guest.last("REC:videoMeta")).toMatchObject({ title: "The Movie" });
    const lines = guest.got<ChatMessage>("REC:chat");
    expect(lines).toMatchObject([{ cmd: "host", msg: url("a") }]);
    expect([owner.clientId, guest.clientId]).toContain(lines[0].id);
  });

  it("both removing it leaves the next one", async () => {
    owner.emit("CMD:playlistDelete", { index: 1, url: url("b") });
    guest.emit("CMD:playlistDelete", { index: 1, url: url("b") });
    await app.settle();
    expect(queue()).toEqual([url("a"), url("c"), url("d")]);
  });

  it("a move of something that isn't there anymore is refused", async () => {
    owner.emit("CMD:playlistDelete", { index: 0, url: url("a") });
    await app.settle();
    guest.emit("CMD:playlistMove", { index: 0, toIndex: 2, url: url("a") });
    await app.settle();
    expect(queue()).toEqual([url("b"), url("c"), url("d")]);
    guest.emit("CMD:playlistMove", { index: 0, toIndex: 2, url: url("b") });
    await app.settle();
    expect(queue()).toEqual([url("c"), url("d"), url("b")]);
  });

  it("still takes what older pages send: a bare index", async () => {
    owner.emit("CMD:playlistDelete", 0);
    owner.emit("CMD:playlistMove", { index: 0, toIndex: 2 });
    await app.settle();
    expect(queue()).toEqual([url("c"), url("d"), url("b")]);
  });

  it("ignores malformed commands", async () => {
    const a = url("a");
    for (const bad of [
      null,
      0,
      "0",
      {},
      { index: 0 },
      { url: a },
      { index: 0, url: 5 },
      { index: "0", url: a },
      { index: -1, url: a },
      { index: 0.5, url: a },
      { index: 9, url: a },
    ]) {
      owner.emit("CMD:playlistPlay", bad);
    }
    for (const bad of [{}, { url: a }, { index: 0, url: 5 }, { index: 9 }]) {
      owner.emit("CMD:playlistDelete", bad);
      owner.emit("CMD:playlistMove", { toIndex: 1, ...bad });
    }
    await app.settle();
    expect(guest.log.filter((e) => e.event !== "REC:tsMap")).toEqual([]);
  });
});

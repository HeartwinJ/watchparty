// The queue when several things happen at once: quick adds with slow lookups, and two people using the same item.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUEUE_MAX } from "./room/queue.ts";
import { lockup, playlistPageHtml, vid } from "./test/youtubePage.ts";
import { clearPlaylistCache, setYoutubeClient } from "./utils/youtube.ts";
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

  it("only moves and removes what's at a real place in it", async () => {
    for (const bad of [
      null,
      { index: 0, toIndex: 4 },
      { index: 0, toIndex: -1 },
      { index: -1, toIndex: 0 },
      { index: 0.5, toIndex: 1 },
      { index: "0", toIndex: 1 },
    ]) {
      owner.emit("CMD:playlistMove", bad);
    }
    for (const bad of [null, "0", -1, 4, 0.5]) {
      owner.emit("CMD:playlistDelete", bad);
    }
    for (const bad of ["", 5, null, {}, { url: 5 }, { url: "" }]) {
      owner.emit("CMD:playlistAdd", bad);
    }
    await app.settle();
    expect(guest.heard()).toEqual([]);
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

it("an added video shows in the chat; one that starts by itself has nobody's name, and no link", async () => {
  // Like a stream from AIOStreams: the link must stay out of the chat
  const url = "https://aio.example.com/stream/blob/spring.mkv";
  const named = (name: string): VideoMeta => ({
    source: "aiostreams",
    type: "movie",
    id: "tt0111161",
    imdbId: "tt0111161",
    season: null,
    episode: null,
    title: name,
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  });
  guest.clear();
  owner.emit("CMD:playlistAdd", { url, name: "Spring", meta: named("Spring") });
  await app.settle();
  expect(guest.events()).toEqual(["playlist", "REC:chat"]);
  expect(guest.lines()).toEqual([[owner.clientId, "playlistAdd", url]]);
  await app.advance(1100);
  guest.clear();
  guest.emit("CMD:playlistNext", VIDEO);
  await app.settle();
  const [next] = owner.got<ChatMessage>("REC:chat").slice(-1);
  expect(next).toMatchObject({ id: "", cmd: "nowPlaying" });
  expect(JSON.parse(next.msg!)).toEqual({ via: "queue", title: "Spring" });
  expect(JSON.stringify(next)).not.toContain("aio.example.com");

  // In a room without a video, the first one added starts the same way
  owner.emit("CMD:host", "");
  guest.emit("CMD:playlistAdd", { url, name: "Spring", meta: named("Spring") });
  await app.settle();
  expect(app.room(roomId)).toMatchObject({ video: url, playlist: [] });
  expect(guest.last<ChatMessage>("REC:chat")).toMatchObject({
    id: "",
    cmd: "nowPlaying",
  });
});

describe("YouTube links", () => {
  const yt = (c: string) => `https://www.youtube.com/watch?v=${vid(c)}`;
  const LIST = "https://www.youtube.com/playlist?list=PLroad";
  const room = () => app.room(roomId);
  const urls = () => room().playlist.map((v) => v.url);
  const page = (...letters: string[]) =>
    playlistPageHtml(
      "Road trip",
      letters.map((c) => lockup(vid(c), c.toUpperCase())),
    );
  /** What YouTube answers; the test decides when with `release` */
  let reply: () => Promise<Response>;
  const answerWith = (html: string, status = 200) => {
    reply = async () => new Response(html, { status });
  };

  beforeEach(() => {
    answerWith(page("a", "b", "c"));
    setYoutubeClient({
      apiKey: "",
      fetchFn: (() => reply()) as unknown as typeof fetch,
    });
    owner.clear();
    guest.clear();
  });
  afterEach(() => clearPlaylistCache());

  it("in every form play and queue as one kind of link", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    owner.emit("CMD:host", `https://m.youtube.com/watch?v=${vid("a")}`);
    owner.emit(
      "CMD:playlistAdd",
      `https://youtube.com/shorts/${vid("b")}?si=share`,
    );
    await app.settle();
    expect(guest.last("REC:host").video).toBe(yt("a"));
    expect(urls()).toEqual([yt("b")]);
    // The end of it, reported in yet another form
    await app.advance(1100);
    guest.emit("CMD:playlistNext", `https://youtu.be/${vid("a")}`);
    await app.settle();
    expect(room().video).toBe(yt("b"));
  });

  it("to a playlist: the first plays, the rest is queued, in one chat line", async () => {
    owner.emit("CMD:host", LIST);
    await app.settle();
    expect(guest.last("REC:host").video).toBe(yt("a"));
    expect(
      guest.last<PlaylistVideo[]>("playlist")!.map((v) => [v.url, v.name]),
    ).toEqual([
      [yt("b"), "B"],
      [yt("c"), "C"],
    ]);
    expect(guest.lines()).toEqual([
      [owner.clientId, "host", yt("a")],
      [
        owner.clientId,
        "playlistAddMany",
        JSON.stringify({ count: 2, title: "Road trip" }),
      ],
    ]);
    // A video within it starts there
    owner.emit("CMD:host", `${yt("b")}&list=PLroad`);
    await app.settle();
    expect(room().video).toBe(yt("b"));
    expect(urls()).toEqual([yt("b"), yt("c"), yt("c")]);
  });

  it("to a playlist, queued: after what's there, or at once in a room without a video", async () => {
    guest.emit("CMD:playlistAdd", { url: LIST, name: "ignored" });
    await app.settle();
    expect(room().video).toBe(VIDEO);
    expect(urls()).toEqual([yt("a"), yt("b"), yt("c")]);
    for (let i = 0; i < 3; i++) {
      owner.emit("CMD:playlistDelete", 0);
    }
    owner.emit("CMD:host", "");
    guest.emit("CMD:playlistAdd", LIST);
    await app.settle();
    expect(room().video).toBe(yt("a"));
    expect(urls()).toEqual([yt("b"), yt("c")]);
  });

  it("that can't play say so to whoever sent them, and the video stays", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    answerWith("", 404);
    owner.emit("CMD:host", "https://www.youtube.com/@someone");
    owner.emit("CMD:host", "https://www.youtube.com/playlist?list=RDx");
    owner.emit("CMD:playlistAdd", "https://www.youtube.com/@someone");
    await app.settle();
    const errors = owner.got<string>("errorMessage").sort();
    expect(errors).toHaveLength(3);
    expect(errors[0]).toContain("Couldn't load");
    expect(errors[1]).toContain("isn't a video");
    expect(errors[2]).toContain("isn't a video");
    expect(guest.heard()).toEqual([]);
    expect(room().video).toBe(VIDEO);
    // A video whose list can't load still plays, or is queued
    owner.emit("CMD:host", `${yt("d")}&list=RDx`);
    owner.emit("CMD:playlistAdd", `${yt("e")}&list=RDx`);
    await app.settle();
    expect(room().video).toBe(yt("d"));
    expect(urls()).toEqual([yt("e")]);
  });

  it("to a playlist, when someone else chose a video while it loaded: theirs stays", async () => {
    let release!: () => void;
    reply = () =>
      new Promise((r) => (release = () => r(new Response(page("a", "b")))));
    owner.emit("CMD:host", LIST);
    await app.settle();
    const other = "https://example.com/other.mp4";
    guest.emit("CMD:host", other);
    await app.settle();
    release();
    await app.settle();
    expect(room().video).toBe(other);
    expect(urls()).toEqual([]);
  });

  it("fill the queue up to its limit, and then it's full for everyone", async () => {
    room().playlist = Array.from({ length: QUEUE_MAX - 2 }, (_, i) => ({
      name: "v" + i,
      channel: "",
      duration: 0,
      url: "https://example.com/" + i,
      type: "file",
    }));
    owner.emit("CMD:playlistAdd", LIST);
    await app.settle();
    expect(room().playlist).toHaveLength(QUEUE_MAX);
    expect(guest.lines()).toEqual([
      [
        owner.clientId,
        "playlistAddMany",
        JSON.stringify({ count: 2, title: "Road trip" }),
      ],
    ]);
    guest.clear();
    guest.emit("CMD:playlistAdd", VIDEO);
    owner.emit("CMD:playlistAdd", LIST);
    await app.settle();
    for (const p of [owner, guest]) {
      expect(p.got("errorMessage")).toEqual([
        `The queue is full (${QUEUE_MAX} videos)`,
      ]);
    }
    expect(guest.got("playlist")).toEqual([]);
  });
});

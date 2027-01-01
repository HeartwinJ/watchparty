// Playback for a room of several people: who hears what, whose positions count, and what happens when a video ends
// with a queue, a next episode, a loop or several people reporting it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const SHOW = "https://example.com/show.mkv";
const QUEUED = "https://example.com/queued.mp4";
const LATER = "https://example.com/later.mp4";
const NEXT = "https://example.com/next.mkv";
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
let roomId: string;
let room: Room;
let a: Person;
let b: Person;
let c: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  room = app.room(roomId);
  a = await app.connect(browser, roomId);
  b = await app.connect(await app.guest(roomId), roomId);
  c = await app.connect(await app.guest(roomId), roomId);
  a.emit("CMD:name", "Alex");
  a.emit("CMD:roomSettings", { readyCheck: false });
  a.emit("CMD:host", SHOW);
  // Past the chat line, and the second in which positions are ignored
  await app.advance(2000);
  clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clear = () => [a, b, c].forEach((p) => p.clear());
const urls = () => room.playlist.map((v) => v.url);

describe("play, pause and seek", () => {
  it("say who it was to everyone but them, and where they were in the chat", async () => {
    a.emit("CMD:ts", 30);
    a.emit("CMD:pause");
    await app.settle();
    const alex = { id: a.clientId, name: "Alex" };
    const at = String(room.tsMap[a.clientId]);
    for (const p of [b, c]) {
      expect(p.heard()).toEqual([
        { event: "REC:pause", args: [alex] },
        { event: "REC:chat", args: [expect.objectContaining({ msg: at })] },
      ]);
    }
    expect(a.events()).toEqual(["REC:chat"]);
    expect(room.paused).toBe(true);
    clear();
    b.emit("CMD:play");
    await app.settle();
    expect(a.got("REC:play")).toEqual([SHOW]);
    expect(a.log.find((e) => e.event === "REC:play")!.args[1]).toEqual({
      id: b.clientId,
    });
    expect(b.got("REC:play")).toEqual([]);
    expect(room.paused).toBe(false);
  });

  it("a seek moves everyone and forgets where they were", async () => {
    for (const p of [a, b, c]) {
      p.emit("CMD:ts", 500);
    }
    await app.settle();
    clear();
    b.emit("CMD:seek", 42.5);
    // Sent before the seek reached them
    c.emit("CMD:ts", 501);
    await app.settle();
    expect(a.got("REC:seek")).toEqual([42.5]);
    expect(c.got("REC:seek")).toEqual([42.5]);
    expect(b.got("REC:seek")).toEqual([]);
    expect(a.got("REC:tsMap")).toEqual([{}]);
    expect(a.lines()).toEqual([[b.clientId, "seek", "42.5"]]);
    expect(room).toMatchObject({ videoTS: 42.5, tsMap: {} });
    await app.advance(1100);
    c.emit("CMD:ts", 43);
    await app.settle();
    expect(room.videoTS).toBe(43);
  });

  it("a second change starts a new second of ignoring old positions", async () => {
    a.emit("CMD:seek", 100);
    await app.advance(700);
    a.emit("CMD:seek", 10);
    await app.advance(500);
    b.emit("CMD:ts", 100);
    await app.settle();
    expect(room.videoTS).toBe(10);
    await app.advance(600);
    b.emit("CMD:ts", 11);
    await app.settle();
    expect(room.videoTS).toBe(11);
  });

  it("only take numbers a player can use", async () => {
    for (const bad of [null, "12", {}, true]) {
      a.emit("CMD:seek", bad);
      a.emit("CMD:playbackRate", bad);
      a.emit("CMD:ts", bad);
    }
    for (const rate of [0, -1, 0.06, 16.1]) {
      a.emit("CMD:playbackRate", rate);
    }
    a.emit("CMD:loop", "yes");
    await app.settle();
    expect(b.heard()).toEqual([]);
    a.emit("CMD:playbackRate", 0.0625);
    a.emit("CMD:playbackRate", 16);
    await app.settle();
    expect(b.got("REC:playbackRate")).toEqual([0.0625, 16]);
  });

  it("holding Space speeds everyone up and back without a chat line", async () => {
    b.emit("CMD:playbackRate", 2, { hold: true });
    b.emit("CMD:playbackRate", 1, { hold: true });
    await app.settle();
    expect(c.heard()).toEqual([
      { event: "REC:playbackRate", args: [2] },
      { event: "REC:playbackRate", args: [1] },
    ]);
    b.emit("CMD:playbackRate", 1.5);
    await app.settle();
    expect(c.lines()).toEqual([[b.clientId, "playbackRate", "1.5"]]);
  });
});

it("pausing keeps the place in the history at once", async () => {
  a.emit("CMD:ts", 75);
  a.emit("CMD:pause");
  await app.settle();
  expect(app.db.prepare("SELECT position FROM history").all()).toEqual([
    { position: 75 },
  ]);
});

describe("positions", () => {
  it("the room follows whoever is furthest, and a lagging viewer doesn't pull it back", async () => {
    a.emit("CMD:ts", 50);
    b.emit("CMD:ts", 47);
    await app.settle();
    expect(room.videoTS).toBe(50);
    await app.advance(1000);
    expect(c.last("REC:tsMap")).toEqual({
      [a.clientId]: expect.any(Number),
      [b.clientId]: expect.any(Number),
    });
  });

  it("are all counted to the same moment, however long ago they came in", async () => {
    // Right after the once-a-second broadcast
    await app.advance(1000);
    await vi.advanceTimersByTimeAsync(400);
    a.emit("CMD:ts", 10);
    await app.settle();
    // 10 s at 400 ms is 10.6 s when the second is over
    expect(room.tsMap[a.clientId]).toBeCloseTo(10.6, 5);
  });

  it("before the live edge of a stream can go back", async () => {
    a.emit("CMD:ts", -5);
    await app.settle();
    a.emit("CMD:ts", -9);
    await app.settle();
    expect(room.videoTS).toBe(-9);
  });
});

describe("the video ends", () => {
  /** Everyone's player reaches the end and says so */
  const allEnded = async (url = SHOW) => {
    for (const p of [a, b, c]) {
      p.emit("CMD:nextEpisode", { action: "ended", url });
      p.emit("CMD:playlistNext", url);
    }
    await app.settle();
  };
  const nowPlaying = (p: Person) =>
    p
      .got<ChatMessage>("REC:chat")
      .filter((m) => m.cmd === "nowPlaying")
      .map((m) => ({ id: m.id, ...JSON.parse(m.msg!) }));

  it("with three people reporting it: the queue moves on once", async () => {
    a.emit("CMD:playlistAdd", QUEUED);
    a.emit("CMD:playlistAdd", LATER);
    await app.settle();
    clear();
    await allEnded();
    expect(room.video).toBe(QUEUED);
    expect(urls()).toEqual([LATER]);
    expect(b.got("REC:host")).toHaveLength(1);
    expect(nowPlaying(b)).toEqual([{ id: "", via: "queue", url: QUEUED }]);
  });

  it("with nothing next: the room stays on it, and the history says it's finished", async () => {
    a.emit("CMD:seek", 100);
    await allEnded();
    expect(room.video).toBe(SHOW);
    expect(b.got("REC:host")).toEqual([]);
    // Written with the next regular save
    await app.advance(31_000);
    const row = app.db.prepare("SELECT finished FROM history").get();
    expect(row).toEqual({ finished: 1 });
  });

  it("one with a name in the queue starts under that name, and the ended one is finished", async () => {
    a.emit("CMD:playlistAdd", { url: QUEUED, name: "Holiday film" });
    await app.settle();
    clear();
    b.emit("CMD:playlistNext", SHOW);
    await app.settle();
    expect(nowPlaying(b)).toMatchObject([
      { via: "queue", title: "Holiday film" },
    ]);
    expect(app.db.prepare("SELECT finished FROM history").all()).toEqual([
      { finished: 1 },
    ]);
  });

  it("the same video twice in the queue plays twice", async () => {
    a.emit("CMD:playlistAdd", SHOW);
    await app.settle();
    clear();
    await allEnded();
    // The other two reports were about the play that's over
    expect(b.got("REC:host")).toHaveLength(1);
    expect(room.video).toBe(SHOW);
    expect(urls()).toEqual([]);
  });

  it("hosted again just now: a late end is the earlier play's, a second later it counts", async () => {
    a.emit("CMD:playlistAdd", QUEUED);
    a.emit("CMD:host", SHOW);
    b.emit("CMD:playlistNext", SHOW);
    await app.settle();
    expect(room.video).toBe(SHOW);
    await app.advance(1100);
    b.emit("CMD:playlistNext", SHOW);
    await app.settle();
    expect(room.video).toBe(QUEUED);
  });

  it("within its first second: still moves on", async () => {
    a.emit("CMD:host", LATER);
    a.emit("CMD:playlistAdd", QUEUED);
    await app.settle();
    b.emit("CMD:playlistNext", LATER);
    await app.settle();
    expect(room.video).toBe(QUEUED);
  });

  it("a report about some other video is ignored", async () => {
    a.emit("CMD:playlistAdd", QUEUED);
    await app.settle();
    clear();
    b.emit("CMD:playlistNext", LATER);
    await app.settle();
    expect(room.video).toBe(SHOW);
    expect(a.heard()).toEqual([]);
  });

  describe("with a next episode", () => {
    let found: (typeof META & { url: string }) | null;
    const offer = async () => {
      for (const p of [a, b, c]) {
        p.emit("CMD:nextEpisode", {
          action: "offer",
          url: SHOW,
          time: 980,
          duration: 1000,
        });
      }
      await app.settle();
    };
    beforeEach(async () => {
      found = { ...NEXT_META, url: NEXT };
      Room.nextEpisodeResolver = vi.fn(async () =>
        found
          ? {
              kind: "found" as const,
              meta: NEXT_META,
              thumbnail: null,
              url: NEXT,
            }
          : { kind: "none" as const },
      );
      a.emit("CMD:videoMeta", { url: SHOW, meta: META });
      a.emit("CMD:seek", 970);
      await app.advance(1100);
      clear();
    });

    it("everyone near the end: looked up once, offered once, played once", async () => {
      await offer();
      expect(Room.nextEpisodeResolver).toHaveBeenCalledTimes(1);
      expect(b.got("REC:nextEpisode")).toEqual([
        {
          state: "offered",
          next: { meta: NEXT_META, thumbnail: null },
          startAt: 1000,
        },
      ]);
      clear();
      await allEnded();
      expect(room).toMatchObject({ video: NEXT, videoMeta: NEXT_META });
      expect(b.got("REC:host")).toHaveLength(1);
      expect(nowPlaying(b)).toMatchObject([{ id: "", via: "nextEpisode" }]);
      // The URL is only for the players
      expect(JSON.stringify(b.got("REC:nextEpisode"))).not.toContain(NEXT);
      expect(app.db.prepare("SELECT finished FROM history").get()).toEqual({
        finished: 1,
      });
    });

    it("a queue wins: no card, and the queue plays", async () => {
      a.emit("CMD:playlistAdd", QUEUED);
      await app.settle();
      await offer();
      expect(Room.nextEpisodeResolver).not.toHaveBeenCalled();
      await allEnded();
      expect(room.video).toBe(QUEUED);
    });

    it("something queued while the card is up takes its place", async () => {
      await offer();
      a.emit("CMD:playlistAdd", QUEUED);
      await app.settle();
      clear();
      b.emit("CMD:ts", 985);
      await app.settle();
      expect(a.got("REC:nextEpisode")).toEqual([{ state: "none" }]);
      await allEnded();
      expect(room.video).toBe(QUEUED);
      expect(b.got("REC:host")).toHaveLength(1);
    });

    it("loop wins over both the card and a start at the end", async () => {
      await offer();
      a.emit("CMD:loop", true);
      await app.settle();
      clear();
      b.emit("CMD:ts", 999.9);
      await app.settle();
      expect(room.video).toBe(SHOW);
      expect(a.got("REC:nextEpisode")).toEqual([{ state: "none" }]);
    });

    it("someone cancels it: everyone hears who, and the end doesn't start it", async () => {
      await offer();
      clear();
      a.emit("CMD:nextEpisode", { action: "cancel" });
      await app.settle();
      expect(b.got("REC:nextEpisode")).toEqual([
        { state: "cancelled", by: { id: a.clientId, name: "Alex" } },
      ]);
      await offer();
      await allEnded();
      expect(room.video).toBe(SHOW);
    });

    it("seeking back takes the card away, and it comes back near the end", async () => {
      await offer();
      clear();
      b.emit("CMD:seek", 200);
      await app.settle();
      expect(a.got("REC:nextEpisode")).toEqual([{ state: "none" }]);
      await app.advance(1100);
      await offer();
      expect(a.last("REC:nextEpisode")).toMatchObject({ state: "offered" });
    });

    it("the end, or Play now, before it's found: it starts as soon as it is", async () => {
      let answer!: () => void;
      Room.nextEpisodeResolver = () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              kind: "found",
              meta: NEXT_META,
              thumbnail: null,
              url: NEXT,
            });
        });
      await offer();
      // A report about another video doesn't count as this one's end
      b.emit("CMD:nextEpisode", { action: "ended", url: LATER });
      await app.settle();
      await allEnded();
      expect(room.video).toBe(SHOW);
      answer();
      await app.settle();
      expect(room.video).toBe(NEXT);
      expect(nowPlaying(b)).toHaveLength(1);
    });

    it("a report about another video's end neither starts it nor finishes this one", async () => {
      await offer();
      b.emit("CMD:nextEpisode", { action: "ended", url: LATER });
      a.emit("CMD:pause");
      await app.settle();
      expect(room.video).toBe(SHOW);
      expect(app.db.prepare("SELECT finished FROM history").get()).toEqual({
        finished: 0,
      });
    });

    it("the last episode: nothing is offered and nothing starts", async () => {
      found = null;
      await offer();
      await allEnded();
      expect(room.video).toBe(SHOW);
      expect(b.got("REC:nextEpisode")).toEqual([]);
    });
  });
});

describe("the episode list", () => {
  const answers: ((r: "ok" | "no_stream") => void)[] = [];
  const play = (p: Person, mode = "play", episode = 3) =>
    p.emit("CMD:episodePlay", { id: `tt0903747:1:${episode}`, mode });
  beforeEach(async () => {
    answers.length = 0;
    Room.episodeResolver = (_meta, id) =>
      new Promise((resolve) =>
        answers.push((r) =>
          resolve(
            r === "ok"
              ? {
                  kind: "found",
                  meta: { ...META, id, episode: Number(id.split(":")[2]) },
                  name: "The Show · " + id,
                  url: "https://example.com/" + id,
                }
              : { kind: "failed", reason: r },
          ),
        ),
      );
    a.emit("CMD:videoMeta", { url: SHOW, meta: META });
    await app.settle();
    clear();
  });
  const answer = async (i: number, r: "ok" | "no_stream" = "ok") => {
    answers[i](r);
    await app.settle();
  };

  it("two people pick one at the same time: the last pick plays, the other hears why not", async () => {
    play(a, "play", 3);
    await app.settle();
    play(b, "play", 4);
    await app.settle();
    await answer(0);
    expect(room.video).toBe(SHOW);
    expect(a.got("REC:episodePlay")).toEqual([
      {
        id: "tt0903747:1:3",
        mode: "play",
        status: "failed",
        reason: "changed",
      },
    ]);
    await answer(1);
    expect(room.videoMeta).toMatchObject({ episode: 4 });
    expect(b.got("REC:episodePlay")).toEqual([
      { id: "tt0903747:1:4", mode: "play", status: "done" },
    ]);
    expect(c.got("REC:episodePlay")).toEqual([]);
    expect(c.got("REC:host")).toHaveLength(1);
  });

  it("another video chosen meanwhile stays; a queued episode is still queued", async () => {
    play(a);
    play(a, "queue", 5);
    await app.settle();
    b.emit("CMD:host", LATER);
    await app.settle();
    await answer(0);
    await answer(1);
    expect(room.video).toBe(LATER);
    expect(room.playlist).toMatchObject([
      { name: "The Show · tt0903747:1:5", meta: { episode: 5 } },
    ]);
    expect(a.got("REC:episodePlay").map((r) => r.status)).toEqual([
      "failed",
      "done",
    ]);
  });

  it("a failed lookup, no show playing and too many at once each say so", async () => {
    play(a);
    await app.settle();
    await answer(0, "no_stream");
    for (let i = 0; i < 6; i++) {
      play(a);
    }
    await app.settle();
    b.emit("CMD:host", LATER);
    await app.settle();
    play(b);
    await app.settle();
    expect(a.got("REC:episodePlay").map((r) => r.reason)).toEqual([
      "no_stream",
      "busy",
    ]);
    expect(b.got("REC:episodePlay").map((r) => r.reason)).toEqual([
      "unavailable",
    ]);
  });
});

describe("skipping", () => {
  const INTRO = { id: "i", kind: "intro" as const, start: 30, end: 90 };
  type Segments = NonNullable<typeof Room.episodeSegments>;

  it("timestamps of an episode the video turned out not to be aren't used", async () => {
    const answers = new Map<string, () => void>();
    Room.episodeSegments = {
      lookup: (id: string) =>
        new Promise((resolve) =>
          answers.set(id, () =>
            resolve({ segments: [{ ...INTRO, id }], noIntro: false }),
          ),
        ),
    } as unknown as Segments;
    a.emit("CMD:videoMeta", { url: SHOW, meta: META });
    await app.settle();
    a.emit("CMD:videoMeta", { url: SHOW, meta: NEXT_META });
    await app.settle();
    clear();
    answers.get(META.id)!();
    await app.settle();
    expect(b.heard()).toEqual([]);
  });

  it("can't be used to throw the room around", async () => {
    Room.episodeSegments = {
      lookup: async () => ({ segments: [INTRO], noIntro: false }),
    } as unknown as Segments;
    Room.sponsorBlock = {
      segments: async () => [
        { uuid: "s", category: "sponsor", start: 10, end: 20 },
      ],
    };
    a.emit("CMD:videoMeta", { url: SHOW, meta: META });
    await app.settle();
    clear();
    for (let i = 0; i < 30; i++) {
      b.emit("CMD:episodeSkip", { id: "i", action: "undo" });
    }
    await app.settle();
    expect(c.got("REC:seek")).toEqual(Array(20).fill(30));

    a.emit("CMD:host", "https://www.youtube.com/watch?v=aaaaaaaaaaa");
    await app.settle();
    clear();
    for (let i = 0; i < 30; i++) {
      b.emit("CMD:sponsorSkip", { uuid: "s", action: "undo" });
    }
    await app.settle();
    expect(c.got("REC:seek")).toEqual(Array(20).fill(10));
  });
});

it("a playback problem is shown to everyone, with a name, but not over and over", async () => {
  for (let i = 0; i < 30; i++) {
    b.emit("CMD:playbackIssue", { reason: " codec\n" });
  }
  a.emit("CMD:playbackIssue", { reason: "codec" });
  await app.settle();
  const issues = c.got<PlaybackIssue>("REC:playbackIssue");
  const from = (p: Person) => issues.filter((i) => i.userId === p.clientId);
  expect(from(b)[0]).toEqual({
    userId: b.clientId,
    name: "Someone",
    reason: "codec",
  });
  expect(from(b).length).toBeLessThan(10);
  // One person's reports don't use up another's
  expect(from(a)).toEqual([
    { userId: a.clientId, name: "Alex", reason: "codec" },
  ]);
});

describe("screen and file share", () => {
  it("one at a time, and only the sharer stops it", async () => {
    b.emit("CMD:joinScreenShare", { file: false });
    await app.settle();
    clear();
    c.emit("CMD:joinScreenShare", { file: true });
    c.emit("CMD:leaveScreenShare");
    await app.settle();
    expect(c.events()).toEqual(["REC:shareRefused", "errorMessage"]);
    expect(c.last("REC:shareRefused")).toEqual({
      message: "There is already an active share in this room",
    });
    expect(c.last("errorMessage")).toBe("Not the active sharer");
    expect(a.heard()).toEqual([]);
    expect(room.video).toBe("screenshare://" + b.clientId);
    const sharing = (p: Person) =>
      p
        .last<User[]>("roster")
        ?.filter((u) => u.isScreenShare)
        .map((u) => u.id);
    b.emit("CMD:leaveScreenShare");
    await app.settle();
    expect(room.video).toBe("");
    expect(sharing(a)).toEqual([]);
    c.emit("CMD:joinScreenShare", { file: true });
    await app.settle();
    expect(room.video).toBe("fileshare://" + c.clientId);
    expect(sharing(a)).toEqual([c.clientId]);
  });

  it("stopping it goes on with the queue", async () => {
    b.emit("CMD:joinScreenShare", { file: false });
    a.emit("CMD:playlistAdd", QUEUED);
    await app.settle();
    b.emit("CMD:leaveScreenShare");
    await app.settle();
    expect(room.video).toBe(QUEUED);
    expect(a.last("REC:host").video).toBe(QUEUED);
  });

  it("signals go to one person, with who really sent them", async () => {
    const signal = { to: b.clientId, msg: "sdp", sharer: true };
    a.emit("signalSS", { ...signal, from: "someone else" });
    for (const bad of [{ to: 5 }, { to: "nobody", msg: "x" }]) {
      a.emit("signalSS", bad);
    }
    await app.settle();
    expect(b.heard()).toEqual([
      {
        event: "signalSS",
        args: [{ from: a.clientId, msg: "sdp", sharer: true }],
      },
    ]);
    expect(c.heard()).toEqual([]);
  });
});

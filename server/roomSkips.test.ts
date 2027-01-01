// Skipping parts of a video for everyone: SponsorBlock on YouTube, intro/recap/credits timestamps of episodes, and the
// fixed intro skip, each alone and together. The real clients ask fake servers (test/outside.ts).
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
import { Room } from "./room.ts";
import { sponsorHashPrefix } from "./sponsorBlock.ts";
import {
  episodeMeta,
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  serveShow,
  SITES,
} from "./test/outside.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const yt = (id: string) => `https://www.youtube.com/watch?v=${id}`;
/** A new video per test: answers are cached for 30 minutes */
let n = 0;
let id1: string;
let id2: string;
const FILE = "https://example.com/movie.mp4";
const EP = "https://example.com/ep.mkv";
const EP2 = "https://example.com/ep2.mkv";

let app: TestApp;
let outside: Outside;
let hostBrowser: Browser;
let roomId: string;
let host: Person;
let ann: Person;
let ben: Person;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({
    clock: true,
    config: { ...OUTSIDE_CONFIG, GHOST_SPECTATE: true },
  });
  hostBrowser = await app.member("hana");
});
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  n++;
  id1 = `video${String(n).padStart(4, "0")}aa`;
  id2 = `video${String(n).padStart(4, "0")}bb`;
  serveShow(outside);
  outside.serve(SITES.sponsorBlock, 404);
  outside.serve(SITES.introDb, {});
  outside.serve(SITES.theIntroDb, 404);
  outside.forget();
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  ann = await app.connect(await app.guest(roomId), roomId);
  ben = await app.connect(await app.guest(roomId), roomId);
  await send(host, "CMD:roomSettings", { readyCheck: false });
  clearAll();
});
afterEach(async () => {
  await app.clearRooms();
  // The lookups' caches: half an hour is over before the next test
  await app.jump(31 * 60_000);
  warn.mockRestore();
});
afterAll(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

const clearAll = () => app.people.forEach((p) => p.clear());
async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
const everyone = () => [host, ann, ben];
const roomTime = () => app.room(roomId).videoTS;
const chat = (p: Person) => p.lines().map(([id, cmd, msg]) => [id, cmd, msg]);

/** SponsorBlock's answer for one video */
const sponsorAnswer = (
  videoID: string,
  ...segments: [string, string, number, number][]
) => [
  // The prefix matches others too
  { videoID: "zzzzzzzzzzz", segments: [] },
  {
    videoID,
    segments: segments.map(([UUID, category, a, b]) => ({
      UUID,
      category,
      actionType: "skip",
      segment: [a, b],
    })),
  },
];
const SPONSOR = { uuid: "s1", category: "sponsor", start: 10, end: 40 };
const OUTRO = { uuid: "o1", category: "outro", start: 200, end: 230 };

describe("SponsorBlock", () => {
  const serveSegments = (id = id1) =>
    outside.serve(
      SITES.sponsorBlock,
      sponsorAnswer(id, ["s1", "sponsor", 10, 40], ["o1", "outro", 200, 230]),
    );
  async function playing(id = id1) {
    serveSegments(id);
    host.emit("CMD:host", yt(id));
    await app.until(() =>
      expect(ben.last("REC:sponsorSegments")?.video).toBe(yt(id)),
    );
    clearAll();
  }

  it("a page that asks for the video again gets its segments again too", async () => {
    await playing();
    ben.emit("CMD:askHost");
    await app.settle();
    expect(ben.last("REC:host").video).toBe(yt(id1));
    expect(ben.last("REC:sponsorSegments")).toEqual({
      video: yt(id1),
      segments: [SPONSOR, OUTRO],
      unskipped: [],
    });
    expect(host.heard()).toEqual([]);
  });

  it("finds a video's segments for everyone, telling SponsorBlock only part of a hash", async () => {
    serveSegments();
    host.emit("CMD:host", yt(id1));
    const info = {
      video: yt(id1),
      segments: [SPONSOR, OUTRO],
      unskipped: [],
    };
    await app.until(() => {
      for (const p of everyone()) {
        expect(p.got("REC:sponsorSegments")).toEqual([info]);
      }
    });
    const [asked, ...more] = outside.asked(SITES.sponsorBlock);
    expect(more).toEqual([]);
    expect(asked).toMatch(
      new RegExp(`^/api/skipSegments/${sponsorHashPrefix(id1)}\\?`),
    );
    expect(asked).not.toContain(id1);
    // Somebody joining later gets them right away
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.got("REC:sponsorSegments")).toEqual([info]);
  });

  it("asks nothing for other videos, or while the room skips nothing", async () => {
    await send(host, "CMD:host", FILE);
    await send(host, "CMD:roomSettings", { sponsorBlock: [] });
    await send(host, "CMD:host", yt(id1));
    await app.quiet();
    expect(outside.asked(SITES.sponsorBlock)).toEqual([]);

    // Turning it on looks up what's playing
    serveSegments();
    await send(host, "CMD:roomSettings", { sponsorBlock: ["sponsor"] });
    await app.until(() =>
      expect(ben.last("REC:sponsorSegments")?.video).toBe(yt(id1)),
    );
    // Choosing other categories doesn't ask, or tell, again
    await send(host, "CMD:roomSettings", { sponsorBlock: ["outro"] });
    await app.quiet();
    expect(outside.asked(SITES.sponsorBlock)).toHaveLength(1);
    expect(ben.got("REC:sponsorSegments").filter(Boolean)).toHaveLength(1);
  });

  it("skips everyone once, whoever gets there first, like a seek without a chat line", async () => {
    await playing();
    await app.advance(1100);
    await send(host, "CMD:ts", 10);
    clearAll();
    ann.emit("CMD:sponsorSkip", { uuid: "s1" });
    ben.emit("CMD:sponsorSkip", { uuid: "s1" });
    await app.settle();
    for (const p of everyone()) {
      expect(p.log).toEqual([
        { event: "REC:tsMap", args: [{}] },
        { event: "REC:seek", args: [40] },
        { event: "REC:sponsorSkip", args: [SPONSOR] },
      ]);
    }
    expect(roomTime()).toBe(40);
    // A position sent before the jump doesn't count
    await send(host, "CMD:ts", 9999);
    expect(roomTime()).toBe(40);
    // The history has it
    expect(app.dump().history.map((h: any) => [h.roomId, h.position])).toEqual([
      [roomId, 40],
    ]);
  });

  it("only skips the room's categories, as they are at that moment", async () => {
    await playing();
    ann.emit("CMD:sponsorSkip", { uuid: "o1" });
    ann.emit("CMD:sponsorSkip", { uuid: "nope" });
    ann.emit("CMD:sponsorSkip", "s1");
    ann.emit("CMD:sponsorSkip", null);
    await app.settle();
    expect(ben.events()).toEqual([]);

    await send(host, "CMD:roomSettings", { sponsorBlock: ["outro"] });
    clearAll();
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    expect(ben.events()).toEqual([]);
    await send(ann, "CMD:sponsorSkip", { uuid: "o1" });
    expect(ben.got("REC:seek")).toEqual([230]);

    await send(host, "CMD:roomSettings", { sponsorBlock: [] });
    await app.advance(6000);
    clearAll();
    await send(ann, "CMD:sponsorSkip", { uuid: "o1" });
    expect(ben.got("REC:seek")).toEqual([]);
  });

  it("undo takes everyone back, as that person's seek, and that one is left alone from then on", async () => {
    await playing();
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    clearAll();
    await send(ben, "CMD:sponsorSkip", { action: "undo", uuid: "s1" });
    for (const p of everyone()) {
      expect(p.got("REC:sponsorSegments")[0].unskipped).toEqual(["s1"]);
      expect(p.got("REC:sponsorSkip")).toEqual([null]);
      // Once each, also for who asked
      expect(p.got("REC:seek")).toEqual([10]);
      expect(chat(p)).toEqual([[ben.clientId, "seek", "10"]]);
    }
    await app.advance(10_000);
    clearAll();
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    await send(ben, "CMD:sponsorSkip", { action: "undo", uuid: "nope" });
    expect(ben.events()).toEqual([]);
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.last("REC:sponsorSegments").unskipped).toEqual(["s1"]);

    // The same video played again starts afresh
    host.emit("CMD:host", yt(id1));
    await app.until(() =>
      expect(ben.last("REC:sponsorSegments")?.unskipped).toEqual([]),
    );
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    expect(ben.last("REC:seek")).toBe(40);
  });

  it("a segment reached again later is skipped again", async () => {
    await playing();
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    await app.advance(4000);
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    expect(ben.got("REC:seek")).toEqual([40]);
    await app.advance(1100);
    await send(host, "CMD:seek", 5);
    await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
    expect(ben.got("REC:seek")).toEqual([40, 5, 40]);
  });

  it("drops an answer for a video the room has left, or a room that's gone", async () => {
    outside.hold(SITES.sponsorBlock);
    await send(host, "CMD:host", yt(id1));
    await send(host, "CMD:host", FILE);
    clearAll();
    serveSegments();
    await app.quiet();
    expect(ben.events()).toEqual([]);

    outside.hold(SITES.sponsorBlock);
    await send(host, "CMD:host", yt(id2));
    await send(host, "CMD:deleteRoom");
    serveSegments(id2);
    await app.quiet();
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  });

  it("the next video's answer isn't mistaken for the last one's", async () => {
    outside.hold(SITES.sponsorBlock);
    await send(host, "CMD:host", yt(id1));
    await send(host, "CMD:host", yt(id2));
    outside.serve(SITES.sponsorBlock, [
      ...sponsorAnswer(id1, ["s1", "sponsor", 10, 40]),
      ...sponsorAnswer(id2, ["s2", "sponsor", 5, 8]),
    ]);
    await app.until(() =>
      expect(ben.got("REC:sponsorSegments").filter(Boolean)).toHaveLength(1),
    );
    await app.quiet();
    expect(ben.got("REC:sponsorSegments").filter(Boolean)).toMatchObject([
      { video: yt(id2), segments: [{ uuid: "s2" }] },
    ]);
  });

  it("being down or too slow is no more than a warning, and isn't remembered", async () => {
    outside.down(SITES.sponsorBlock);
    await send(host, "CMD:host", yt(id1));
    await app.until(() => expect(warn).toHaveBeenCalledTimes(1));
    outside.hold(SITES.sponsorBlock);
    await send(host, "CMD:host", yt(id1));
    await app.advance(9000);
    await app.until(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(warn.mock.calls).toEqual([
      ["SponsorBlock lookup failed:", "sponsorblock: network"],
      ["SponsorBlock lookup failed:", "sponsorblock: timeout"],
    ]);
    expect(ben.got("REC:sponsorSegments").filter(Boolean)).toEqual([]);
    await playing();
  });

  it("still works for what the queue plays, and after the room was unloaded", async () => {
    await send(host, "CMD:host", FILE);
    await send(host, "CMD:playlistAdd", yt(id1));
    serveSegments();
    ann.emit("CMD:playlistNext", FILE);
    await app.until(() =>
      expect(ben.last("REC:sponsorSegments")?.video).toBe(yt(id1)),
    );
    await app.unload(roomId);
    const back = await app.connect(hostBrowser, roomId);
    await app.until(() =>
      expect(back.last("REC:sponsorSegments")?.segments).toEqual([
        SPONSOR,
        OUTRO,
      ]),
    );
  });

  it("limits how often one person can ask for a skip", async () => {
    outside.serve(
      SITES.sponsorBlock,
      sponsorAnswer(
        id1,
        ...Array.from(
          { length: 25 },
          (_, i) =>
            [`s${i}`, "sponsor", i * 10, i * 10 + 5] as [
              string,
              string,
              number,
              number,
            ],
        ),
      ),
    );
    host.emit("CMD:host", yt(id1));
    await app.until(() =>
      expect(ben.last("REC:sponsorSegments")?.segments).toHaveLength(25),
    );
    for (let i = 0; i < 25; i++) {
      ann.emit("CMD:sponsorSkip", { uuid: `s${i}` });
    }
    await app.settle();
    expect(ben.got("REC:seek")).toHaveLength(20);
    await send(ben, "CMD:sponsorSkip", { uuid: "s24" });
    expect(ann.got("REC:seek")).toHaveLength(21);
  });
});

const INTRO = { id: "introdb:intro", kind: "intro", start: 60, end: 120 };
const RECAP = { id: "introdb:recap", kind: "recap", start: 0, end: 40 };
const CREDITS = {
  id: "introdb:credits",
  kind: "credits",
  start: 1300,
  end: 1400,
};
const introDbAnswer = {
  intro: { start_sec: 60, end_sec: 120 },
  recap: { start_sec: 0, end_sec: 40 },
};

/** Plays episode 1x`episode` from a link, whose metadata the picker sends right after */
async function playEpisode(episode = 1, url = EP) {
  await send(host, "CMD:host", url);
  await send(host, "CMD:videoMeta", { url, meta: episodeMeta(1, episode) });
}
async function segmentsArrive(url = EP) {
  await app.until(() =>
    expect(ben.last("REC:episodeSegments")?.video).toBe(url),
  );
}

describe("episode timestamps", () => {
  beforeEach(() => outside.serve(SITES.introDb, introDbAnswer));

  it("are looked up once the room knows which episode it is, for everyone", async () => {
    await send(host, "CMD:host", EP);
    await app.quiet();
    expect(outside.asked(SITES.introDb)).toEqual([]);
    await send(host, "CMD:videoMeta", { url: EP, meta: episodeMeta(1, 2) });
    await segmentsArrive();
    const info = { video: EP, segments: [RECAP, INTRO], unskipped: [] };
    for (const p of everyone()) {
      expect(p.got("REC:episodeSegments")).toEqual([info]);
    }
    expect(outside.asked(SITES.introDb)).toEqual([
      "/segments?imdb_id=tt0903747&season=1&episode=2",
    ]);
    // Saying it again doesn't ask again
    await send(ann, "CMD:videoMeta", { url: EP, meta: episodeMeta(1, 2) });
    await app.quiet();
    expect(outside.asked(SITES.introDb)).toHaveLength(1);
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.got("REC:episodeSegments")).toEqual([info]);
  });

  it("credits that run to the end appear once the length is known", async () => {
    outside.serve(SITES.introDb, {
      intro: { start_sec: 60, end_sec: 120 },
    });
    outside.serve(SITES.theIntroDb, {
      credits: [{ start_ms: 1_300_000, end_ms: null }],
    });
    // IntroDB has the intro, so the other one isn't asked
    await playEpisode(1);
    await segmentsArrive();
    expect(outside.asked(SITES.theIntroDb)).toEqual([]);

    outside.serve(SITES.introDb, {});
    await playEpisode(2, EP2);
    await app.until(() =>
      expect(outside.asked(SITES.theIntroDb)).toHaveLength(1),
    );
    await app.quiet();
    clearAll();
    await send(ben, "CMD:duration", 1400);
    for (const p of everyone()) {
      expect(p.got("REC:episodeSegments")).toEqual([
        {
          video: EP2,
          segments: [{ ...CREDITS, id: "theintrodb:credits" }],
          unskipped: [],
        },
      ]);
    }
    // The same length again is no news
    await send(ann, "CMD:duration", 1400.4);
    expect(ben.got("REC:episodeSegments")).toHaveLength(1);
  });

  it("an intro is skipped for everyone while the room skips intros, once", async () => {
    await playEpisode();
    await segmentsArrive();
    clearAll();
    await send(ann, "CMD:episodeSkip", { id: INTRO.id });
    expect(ben.events()).toEqual([]);

    await send(host, "CMD:roomSettings", { skipIntro: true });
    clearAll();
    for (const p of [ann, ben]) {
      p.emit("CMD:episodeSkip", { id: INTRO.id });
      // Never by itself
      p.emit("CMD:episodeSkip", { id: RECAP.id });
    }
    ann.emit("CMD:episodeSkip", { id: "nope" });
    ann.emit("CMD:episodeSkip", "junk");
    await app.settle();
    for (const p of everyone()) {
      expect(p.heard()).toEqual([
        { event: "REC:seek", args: [120] },
        { event: "REC:episodeSkip", args: [{ ...INTRO, manual: false }] },
      ]);
    }
    expect(roomTime()).toBe(120);
    await send(ann, "CMD:ts", 9999);
    expect(roomTime()).toBe(120);
  });

  it("anyone may press Skip intro or Skip recap, and chat says who; credits can't be skipped", async () => {
    outside.serve(SITES.introDb, {
      ...introDbAnswer,
      outro: { start_sec: 1300, end_sec: 1400 },
    });
    await playEpisode();
    await segmentsArrive();
    expect(ben.last("REC:episodeSegments").segments).toEqual([
      RECAP,
      INTRO,
      CREDITS,
    ]);
    clearAll();
    await send(ann, "CMD:episodeSkip", { id: RECAP.id, manual: true });
    await send(ben, "CMD:episodeSkip", { id: INTRO.id, manual: true });
    await send(ann, "CMD:episodeSkip", { id: CREDITS.id, manual: true });
    expect(host.got("REC:seek")).toEqual([40, 120]);
    expect(host.got("REC:episodeSkip")).toEqual([
      { ...RECAP, manual: true },
      { ...INTRO, manual: true },
    ]);
    expect(chat(host)).toEqual([
      [ann.clientId, "episodeSkip", "recap"],
      [ben.clientId, "episodeSkip", "intro"],
    ]);
  });

  it("undo takes everyone back and stops skipping it by itself; the button still does", async () => {
    await send(host, "CMD:roomSettings", { skipIntro: true });
    await playEpisode();
    await segmentsArrive();
    await send(ann, "CMD:episodeSkip", { id: INTRO.id });
    clearAll();
    await send(ben, "CMD:episodeSkip", { action: "undo", id: INTRO.id });
    await send(ben, "CMD:episodeSkip", { action: "undo", id: "nope" });
    for (const p of everyone()) {
      expect(p.got("REC:episodeSegments")).toMatchObject([
        { unskipped: [INTRO.id] },
      ]);
      expect(p.got("REC:episodeSkip")).toEqual([null]);
      expect(p.got("REC:seek")).toEqual([60]);
      expect(chat(p)).toEqual([[ben.clientId, "seek", "60"]]);
    }
    await app.advance(6000);
    clearAll();
    await send(ann, "CMD:episodeSkip", { id: INTRO.id });
    expect(ben.events()).toEqual([]);
    await send(ann, "CMD:episodeSkip", { id: INTRO.id, manual: true });
    expect(ben.got("REC:seek")).toEqual([120]);
  });

  it("drops an answer for an episode the room has left, or was wrong about", async () => {
    // Another video
    outside.hold(SITES.introDb);
    await playEpisode(1);
    await send(host, "CMD:host", FILE);
    outside.serve(SITES.introDb, introDbAnswer);
    await app.quiet();
    expect(ben.got("REC:episodeSegments").filter(Boolean)).toEqual([]);

    // The same link, but it turned out to be another episode
    outside.hold(SITES.introDb);
    await playEpisode(2, EP2);
    await send(host, "CMD:videoMeta", { url: EP2, meta: episodeMeta(1, 3) });
    outside.serve(SITES.introDb, (url: string) =>
      url.endsWith("episode=3")
        ? { intro: { start_sec: 5, end_sec: 25 } }
        : introDbAnswer,
    );
    await segmentsArrive(EP2);
    await app.quiet();
    expect(ben.got("REC:episodeSegments").filter(Boolean)).toMatchObject([
      { segments: [{ kind: "intro", start: 5, end: 25 }] },
    ]);

    // A room that's gone
    await app.jump(31 * 60_000);
    outside.hold(SITES.introDb);
    await playEpisode(1);
    await send(host, "CMD:deleteRoom");
    outside.serve(SITES.introDb, introDbAnswer);
    await app.quiet();
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  });

  it("both databases down or slow is a warning; the next time it's asked again", async () => {
    outside.down(SITES.introDb);
    outside.hold(SITES.theIntroDb);
    await playEpisode(1);
    await app.until(() =>
      expect(outside.asked(SITES.theIntroDb)).toHaveLength(1),
    );
    await app.advance(9000);
    await app.until(() =>
      expect(warn.mock.calls.map((c: unknown[]) => c.join(" "))).toEqual([
        "IntroDB lookup failed: introdb: network",
        "TheIntroDB lookup failed: theintrodb: timeout",
        "Episode segments lookup failed: episode segments: network",
      ]),
    );
    expect(ben.got("REC:episodeSegments").filter(Boolean)).toEqual([]);
    outside.serve(SITES.introDb, introDbAnswer);
    await send(host, "CMD:videoMeta", { url: EP, meta: episodeMeta(1, 1) });
    await segmentsArrive();
  });

  it("only one database down: what the other has is used", async () => {
    outside.down(SITES.introDb);
    outside.serve(SITES.theIntroDb, {
      intro: [{ start_ms: 30_000, end_ms: 90_000 }],
    });
    await playEpisode(1);
    await segmentsArrive();
    expect(ben.last("REC:episodeSegments").segments).toEqual([
      { id: "theintrodb:intro", kind: "intro", start: 30, end: 90 },
    ]);
  });

  it("are there for episodes the server starts, resumes or brings back", async () => {
    await send(host, "CMD:host", FILE);
    await send(host, "CMD:playlistAdd", {
      url: EP,
      name: "One",
      meta: episodeMeta(1, 1),
    });
    await send(ann, "CMD:playlistNext", FILE);
    await segmentsArrive();
    await app.unload(roomId);
    const back = await app.connect(hostBrowser, roomId);
    await app.until(() =>
      expect(back.last("REC:episodeSegments")?.segments).toEqual([
        RECAP,
        INTRO,
      ]),
    );
  });

  it("limits how often one person can ask for a skip; ghosts can't at all", async () => {
    await playEpisode();
    await segmentsArrive();
    const ghost = await app.connect(await app.owner(), roomId);
    clearAll();
    await send(ghost, "CMD:episodeSkip", { id: INTRO.id, manual: true });
    expect(ben.events()).toEqual([]);
    for (let i = 0; i < 20; i++) {
      ann.emit("CMD:episodeSkip", { id: "nope" });
    }
    await send(ann, "CMD:episodeSkip", { id: INTRO.id, manual: true });
    expect(ben.events()).toEqual([]);
    await app.advance(10_000);
    await send(ann, "CMD:episodeSkip", { id: INTRO.id, manual: true });
    expect(ben.got("REC:seek")).toEqual([120]);
  });
});

describe("the fixed intro skip", () => {
  beforeEach(async () => {
    await send(host, "CMD:roomSettings", {
      skipIntro: true,
      skipIntroFallback: 90,
    });
    clearAll();
  });
  const startOf = (p: Person) => p.last<HostState>("REC:host")!.videoTS;

  it("starts what someone picks, what the queue plays and what Play now plays past the intro", async () => {
    await send(ann, "CMD:host", FILE);
    for (const p of everyone()) {
      expect(startOf(p)).toBe(90);
      expect(p.got("REC:introSkip")).toEqual([{ seconds: 90 }]);
    }
    await send(ann, "CMD:playlistAdd", { url: EP, name: "One" });
    await send(ann, "CMD:playlistAdd", { url: EP2, name: "Two" });
    await send(ann, "CMD:playlistNext", FILE);
    expect([ben.last("REC:host").video, startOf(ben)]).toEqual([EP, 90]);
    await send(ann, "CMD:playlistPlay", { index: 0, url: EP2 });
    expect([ben.last("REC:host").video, startOf(ben)]).toEqual([EP2, 90]);
    // People who come later just see where the room is
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.got("REC:introSkip")).toEqual([]);
  });

  it("not with the setting off, without a length, for shares, or a queue item known to be short", async () => {
    await send(ann, "CMD:joinScreenShare", { file: false });
    expect([startOf(ben), ben.got("REC:introSkip")]).toEqual([0, []]);
    await send(ann, "CMD:leaveScreenShare");
    await send(ann, "CMD:joinScreenShare", { file: true });
    expect([startOf(ben), ben.got("REC:introSkip")]).toEqual([0, []]);

    app.room(roomId).playlist.push({
      name: "Short clip",
      channel: "YouTube",
      duration: 200,
      url: yt(id1),
      type: "youtube",
    });
    await send(ann, "CMD:leaveScreenShare");
    expect([ben.last("REC:host").video, startOf(ben)]).toEqual([yt(id1), 0]);

    await send(host, "CMD:roomSettings", { skipIntro: false });
    await send(ann, "CMD:host", FILE);
    expect(startOf(ben)).toBe(0);
    await send(host, "CMD:roomSettings", {
      skipIntro: true,
      skipIntroFallback: 0,
    });
    await send(ann, "CMD:host", FILE);
    expect(startOf(ben)).toBe(0);
    expect(ben.got("REC:introSkip")).toEqual([]);
  });

  it("a position someone resumes at is kept", async () => {
    await send(host, "CMD:host", FILE);
    await send(host, "CMD:seek", 1234);
    await send(host, "CMD:host", EP);
    await send(ann, "CMD:historyList");
    const [entry] = ann
      .last("REC:history")
      .items.filter((i: RoomHistoryItem) => i.position === 1234);
    clearAll();
    await send(ann, "CMD:historyPlay", { id: entry.id });
    expect(startOf(ben)).toBe(1234);
    expect(ben.got("REC:introSkip")).toEqual([]);
  });

  it("so is the one the host resumes at from Home, in the empty room", async () => {
    await send(host, "CMD:host", FILE);
    await send(host, "CMD:seek", 1234);
    await send(host, "CMD:host", EP);
    const entry = (await hostBrowser.get("/history")).json.find(
      (i: { position: number }) => i.position === 1234,
    );
    for (const p of everyone()) {
      await app.leave(p);
    }
    const r = await hostBrowser.post(`/history/${entry.id}/resume`, {
      roomId: roomId.slice(1),
    });
    expect(r.status).toBe(200);
    const back = await app.connect(hostBrowser, roomId);
    expect(back.last("REC:host")).toMatchObject({
      video: FILE,
      videoTS: 1234,
      paused: true,
    });
    expect(back.got("REC:introSkip")).toEqual([]);
  });

  it("is undone when the video turns out to be too short, and players that overran play again", async () => {
    await send(ann, "CMD:host", FILE);
    clearAll();
    await send(ben, "CMD:duration", 200);
    for (const p of everyone()) {
      expect(p.got("REC:introSkip")).toEqual([null]);
      expect(p.got("REC:seek")).toEqual([0]);
      expect(p.got("REC:play")).toEqual([FILE]);
      expect(p.lines()).toEqual([]);
    }
    expect(roomTime()).toBe(0);
  });

  it("the end of a short video that started past its end isn't a real end", async () => {
    await send(ann, "CMD:host", FILE);
    await send(ann, "CMD:playlistAdd", { url: EP, name: "Next" });
    await app.advance(1100);
    await send(ann, "CMD:duration", 60);
    await send(ann, "CMD:playlistNext", FILE);
    expect(app.room(roomId).video).toBe(FILE);
    await app.advance(1100);
    await send(ann, "CMD:playlistNext", FILE);
    expect(app.room(roomId).video).toBe(EP);
  });

  it("stands for a long video, and once someone paused, played or watched on", async () => {
    await send(ann, "CMD:host", FILE);
    await send(ben, "CMD:duration", 1440);
    // Only the first length counts
    await send(ben, "CMD:duration", 100);
    await send(ann, "CMD:host", EP);
    await send(ann, "CMD:pause");
    await send(ben, "CMD:duration", 200);
    await send(ann, "CMD:host", EP2);
    await app.advance(1100);
    await send(ann, "CMD:ts", 125);
    await send(ben, "CMD:duration", 200);
    expect(ben.got("REC:seek")).toEqual([]);
    expect(roomTime()).toBe(125);
  });

  it("the notice goes when someone seeks, or it turns out to be a live stream", async () => {
    await send(ann, "CMD:host", FILE);
    clearAll();
    await send(ben, "CMD:seek", 0);
    for (const p of everyone()) {
      expect(p.got("REC:introSkip")).toEqual([null]);
    }
    expect(roomTime()).toBe(0);
    // Its length doesn't matter any more
    clearAll();
    await send(ben, "CMD:duration", 60);
    expect(ann.events()).toEqual([]);

    await send(ann, "CMD:host", "https://example.com/live.m3u8");
    await app.advance(1100);
    clearAll();
    await send(ben, "CMD:ts", -5);
    expect(ann.got("REC:introSkip")).toEqual([null]);
  });

  it("the part that was skipped isn't watched: nothing in the history until someone watches on", async () => {
    const entries = () =>
      app.dump().history.map((h: any) => Math.round(h.position));
    await playEpisode();
    await send(ann, "CMD:duration", 1440);
    await send(ann, "CMD:pause");
    expect(entries()).toEqual([]);
    await send(ann, "CMD:play");
    await app.advance(1100);
    await send(ann, "CMD:ts", 130);
    await send(ann, "CMD:pause");
    expect(entries()).toEqual([130]);
  });
});

describe("timestamps and the fixed skip together", () => {
  beforeEach(async () => {
    await send(host, "CMD:roomSettings", {
      skipIntro: true,
      skipIntroFallback: 90,
    });
    clearAll();
  });

  it("a known intro takes over: back to the start, and skipped when players reach it", async () => {
    outside.serve(SITES.introDb, introDbAnswer);
    await playEpisode();
    await app.until(() => expect(ben.got("REC:seek")).toEqual([0]));
    expect(ben.got("REC:introSkip")).toEqual([{ seconds: 90 }, null]);
    clearAll();
    await send(ann, "CMD:episodeSkip", { id: INTRO.id });
    expect(ben.got("REC:seek")).toEqual([120]);
  });

  it("an intro right at the start is skipped straight away, without going back", async () => {
    outside.serve(SITES.introDb, { intro: { start_sec: 2, end_sec: 31 } });
    await playEpisode();
    await app.until(() => expect(ben.got("REC:seek")).toEqual([31]));
    expect(ben.got("REC:introSkip")).toEqual([{ seconds: 90 }, null]);
    expect(ben.got("REC:episodeSkip")).toEqual([
      { id: INTRO.id, kind: "intro", start: 2, end: 31, manual: false },
    ]);
    expect(ben.got("REC:play")).toEqual([EP]);
    expect(roomTime()).toBe(31);
  });

  it("with intro skipping turned off meanwhile it only goes back to the start", async () => {
    outside.hold(SITES.introDb);
    await playEpisode();
    await send(host, "CMD:roomSettings", { skipIntro: false });
    outside.serve(SITES.introDb, { intro: { start_sec: 0, end_sec: 31 } });
    await app.until(() => expect(ben.got("REC:seek")).toEqual([0]));
    expect(ben.got("REC:episodeSkip")).toEqual([]);
  });

  it("IntroDB knowing there is no intro undoes it; not knowing leaves it", async () => {
    outside.serve(SITES.introDb, { no_intro: true });
    await playEpisode(1);
    await app.until(() => expect(ben.got("REC:seek")).toEqual([0]));
    outside.serve(SITES.introDb, {});
    await playEpisode(2, EP2);
    await app.quiet();
    expect(ben.got("REC:seek")).toEqual([0]);
    expect(roomTime()).toBe(90);
  });

  it.each([
    ["played", "CMD:play", undefined, 90],
    ["paused", "CMD:pause", undefined, 90],
    ["seeked", "CMD:seek", 300, 300],
  ])(
    "once someone %s, late timestamps move nobody",
    async (_name, event, arg, at) => {
      outside.hold(SITES.introDb);
      await playEpisode();
      await send(ann, event, arg);
      clearAll();
      outside.serve(SITES.introDb, { intro: { start_sec: 0, end_sec: 31 } });
      await segmentsArrive();
      await app.quiet();
      expect(ben.got("REC:seek")).toEqual([]);
      expect(roomTime()).toBe(at);
    },
  );
});

describe("without the services", () => {
  it("nothing is looked up and nothing skips", async () => {
    const before = [Room.sponsorBlock, Room.episodeSegments] as const;
    Room.sponsorBlock = null;
    Room.episodeSegments = null;
    try {
      await send(host, "CMD:host", yt(id1));
      await send(ann, "CMD:sponsorSkip", { uuid: "s1" });
      await send(ann, "CMD:sponsorSkip", { action: "undo", uuid: "s1" });
      await playEpisode();
      await send(ann, "CMD:episodeSkip", { id: INTRO.id, manual: true });
      await app.quiet();
      expect(outside.requests).toEqual([]);
      expect(ben.got("REC:seek")).toEqual([]);
    } finally {
      [Room.sponsorBlock, Room.episodeSegments] = before;
    }
  });
});

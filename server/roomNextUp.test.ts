// What comes after an episode: the next-episode card, together with the queue, looping, seeking, other video changes,
// the episode list, history and intro skipping. The real catalog and AIOStreams clients ask fake servers
// (test/outside.ts). The card's own rules are in nextEpisodeController.test.ts.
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
import {
  AIO_SECRET,
  episodeMeta,
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  playbackUrl,
  serveShow,
  SHOW,
  SHOW_ID,
  SITES,
  streamsFor,
} from "./test/outside.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const EP1 = playbackUrl(`${SHOW_ID}:1:1`);
const FILM = "https://example.com/film.mp4";
const LENGTH = 1200;
/** The URL the room gets for an episode: the stream with a readable name */
const urlOf = (season: number, episode: number) =>
  `${playbackUrl(`${SHOW_ID}:${season}:${episode}`)}#wp-name=` +
  encodeURIComponent(`Example Show · S0${season}E0${episode}`);
/** The metadata the next episode gets */
const metaOf = episodeMeta;

let app: TestApp;
let outside: Outside;
let hostBrowser: Browser & { userId: string };
let roomId: string;
let host: Person;
let ann: Person;
let ben: Person;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({ clock: true, config: OUTSIDE_CONFIG });
  hostBrowser = await app.member("hana");
});
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  serveShow(outside);
  outside.serve(SITES.introDb, {});
  outside.serve(SITES.theIntroDb, 404);
  app.db.exec("DELETE FROM series_progress");
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  ann = await app.connect(await app.guest(roomId), roomId);
  ben = await app.connect(await app.guest(roomId), roomId);
  await send(host, "CMD:roomSettings", { readyCheck: false });
  await send(ann, "CMD:name", "Ann");
  await watch(EP1, metaOf(1, 1));
  outside.forget();
});
afterEach(async () => {
  await app.clearRooms();
  // Everything cached is over before the next test
  await app.jump(7 * 3600_000);
  warn.mockRestore();
});
afterAll(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

const clearAll = () => app.people.forEach((p) => p.clear());
const everyone = () => [host, ann, ben];
async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
async function watch(url: string, meta: VideoMeta) {
  await send(host, "CMD:host", url);
  await send(host, "CMD:videoMeta", { url, meta });
  await app.advance(1100);
  clearAll();
}
const offer = (p: Person, time = LENGTH - 20, url = EP1) =>
  send(p, "CMD:nextEpisode", { action: "offer", url, time, duration: LENGTH });
const card = (p: Person) => p.last<NextEpisodeState>("REC:nextEpisode");
const cards = (p: Person) =>
  p.got<NextEpisodeState>("REC:nextEpisode").map((s) => s.state);
async function offered(p = ann) {
  await offer(p);
  await app.until(() => expect(card(ben)?.state).toBe("offered"));
  clearAll();
}
const playing = () => app.room(roomId).video;
const history = () =>
  app
    .dump()
    .history.map((h: any) => ({ video: h.url, finished: Boolean(h.finished) }));
const OFFER = {
  state: "offered",
  next: {
    meta: metaOf(1, 2),
    thumbnail: "https://images.example/1x2.jpg",
  },
  startAt: LENGTH,
};

describe("the card", () => {
  it("is offered to everyone near the end, without the stream's link; also to who joins then", async () => {
    await offer(ann);
    await offer(ben);
    await app.until(() => expect(card(ben)).toBeDefined());
    await app.quiet();
    for (const p of everyone()) {
      expect(p.got("REC:nextEpisode")).toEqual([OFFER]);
    }
    expect(JSON.stringify(ben.log)).not.toMatch(/STREAMSECRET|aio\.example/);
    // One lookup, whoever offers
    expect(outside.asked(SITES.aio)).toEqual(["series/tt0903747:1:2.json"]);
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.got("REC:nextEpisode")).toEqual([OFFER]);
  });

  it("isn't offered too early, for another video, or for something that isn't an episode", async () => {
    await offer(ann, LENGTH - 60);
    await offer(ann, LENGTH - 20, FILM);
    await send(host, "CMD:host", FILM);
    await offer(ann, LENGTH - 20, FILM);
    await app.quiet();
    expect(outside.requests).toEqual([]);
    expect(cards(ben)).toEqual([]);
  });

  it("comes when the room's setting says", async () => {
    await send(host, "CMD:roomSettings", { nextEpisodeOffset: 60 });
    await offer(ann, LENGTH - 60);
    await app.until(() => expect(card(ben)).toEqual(OFFER));
  });

  it("comes with the credits when they're known, and stays while seeking inside them", async () => {
    outside.serve(SITES.introDb, {
      outro: { start_sec: LENGTH - 120, end_sec: LENGTH },
    });
    await send(host, "CMD:videoMeta", { url: EP1, meta: metaOf(1, 3) });
    await app.until(() =>
      expect(ben.last("REC:episodeSegments")?.segments).toHaveLength(1),
    );
    clearAll();
    await offer(ann, LENGTH - 130);
    await app.quiet();
    expect(cards(ben)).toEqual([]);
    await offer(ann, LENGTH - 120);
    await app.until(() => expect(cards(ben)).toEqual(["offered"]));
    // Two seasons: the third episode leads into the second season
    expect(card(ben)).toMatchObject({
      next: { meta: { season: 2, episode: 1 } },
    });
    await send(ann, "CMD:seek", LENGTH - 100);
    expect(cards(ben)).toEqual(["offered"]);
    await send(ann, "CMD:seek", 300);
    expect(cards(ben)).toEqual(["offered", "none"]);
    // And again on the way to the end
    await offer(ann, LENGTH - 120);
    await app.until(() =>
      expect(cards(ben)).toEqual(["offered", "none", "offered"]),
    );
  });

  it("isn't shown for a finale, or an episode that hasn't aired", async () => {
    await watch(EP1, metaOf(2, 2));
    await offer(ann);
    await app.until(() =>
      expect(outside.asked(SITES.cinemeta)).toHaveLength(1),
    );
    await app.quiet();
    expect(cards(ben)).toEqual([]);
    expect(outside.asked(SITES.aio)).toEqual([]);
    await send(ann, "CMD:nextEpisode", { action: "ended", url: EP1 });
    expect(playing()).toBe(EP1);
  });

  it("says so once when there's no stream, or a server is down, without naming it in the log", async () => {
    const failed = {
      state: "failed",
      next: { ...OFFER.next, meta: { ...metaOf(1, 2), bingeGroup: null } },
    };
    outside.serve(SITES.aio, { streams: [] });
    await offer(ann);
    await app.until(() => expect(card(ben)).toEqual(failed));
    clearAll();
    await offer(ann);
    await app.quiet();
    expect(cards(ben)).toEqual([]);

    await app.jump(7 * 3600_000);
    outside.down(SITES.aio);
    await watch(EP1, metaOf(1, 1));
    await offer(ann);
    await app.until(() => expect(card(ben)).toEqual(failed));
    await app.jump(7 * 3600_000);
    outside.down(SITES.cinemeta);
    await watch(EP1, metaOf(1, 1));
    await offer(ann);
    await app.until(() =>
      expect(card(ben)).toEqual({ state: "failed", next: null }),
    );
    expect(warn.mock.calls).toEqual([
      ["[next-episode] streams failed: aiostreams: network"],
      ["[next-episode] lookup failed: cinemeta meta: network"],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(AIO_SECRET);
  });

  it("is never there without AIOStreams", async () => {
    const before = Room.nextEpisodeResolver;
    Room.nextEpisodeResolver = null;
    try {
      await offer(ann);
      await app.quiet();
      expect(outside.requests).toEqual([]);
      expect(cards(ben)).toEqual([]);
    } finally {
      Room.nextEpisodeResolver = before;
    }
  });
});

describe("starting it", () => {
  const started = (via: "person" | "itself") => {
    for (const p of everyone()) {
      expect(cards(p)).toEqual(["starting", "none"]);
      expect(p.last("REC:host")).toMatchObject({
        video: urlOf(1, 2),
        videoTS: 0,
        paused: false,
      });
      expect(p.last("REC:videoMeta")).toEqual(metaOf(1, 2));
      const line =
        via === "person"
          ? [ann.clientId, "host", urlOf(1, 2)]
          : [
              "",
              "nowPlaying",
              JSON.stringify({
                via: "nextEpisode",
                title: "Example Show · S01E02",
              }),
            ];
      expect(p.lines()).toEqual([line]);
    }
  };

  it("a guest's Play now starts it for everyone, as their choice", async () => {
    await offered(ben);
    await send(ann, "CMD:nextEpisode", { action: "playNow" });
    started("person");
    expect(ben.got("REC:nextEpisode")[0]).toMatchObject({
      by: { id: ann.clientId, name: "Ann" },
    });
  });

  it("the first player to end starts it, and the others' ends don't start the one after", async () => {
    await offered();
    for (const p of everyone()) {
      p.emit("CMD:nextEpisode", { action: "ended", url: EP1 });
      p.emit("CMD:playlistNext", EP1);
    }
    await app.settle();
    started("itself");
    expect(playing()).toBe(urlOf(1, 2));
  });

  it("the room's time reaching the end starts it without anyone's player ending", async () => {
    await offered();
    await send(ben, "CMD:ts", LENGTH - 1);
    expect(cards(ann)).toEqual([]);
    await send(ben, "CMD:ts", LENGTH);
    started("itself");
  });

  it("the finished episode is finished in the history, and the account goes on with the next", async () => {
    await send(host, "CMD:ts", 700);
    await offered();
    // A file shorter than reported: it ends well before the room's time gets there
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    expect(history()).toEqual([{ video: EP1, finished: true }]);
    const progress = app.dump().series_progress as any[];
    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({
      userId: hostBrowser.userId,
      season: 1,
      episode: 1,
      finished: 1,
    });
  });

  it("an end reported for some other video finishes and starts nothing", async () => {
    await send(host, "CMD:ts", 700);
    await offered();
    await send(ben, "CMD:nextEpisode", { action: "ended", url: FILM });
    await send(ben, "CMD:nextEpisode", { action: "ended" });
    expect(cards(ann)).toEqual([]);
    await send(ann, "CMD:pause");
    expect(history()).toEqual([{ video: EP1, finished: false }]);
  });

  it("pressing Play now, or reaching the end, while it's still being looked up starts it when it's found", async () => {
    outside.hold(SITES.aio);
    await offer(ann);
    await send(ann, "CMD:nextEpisode", { action: "playNow" });
    expect(playing()).toBe(EP1);
    serveShow(outside);
    await app.until(() => expect(playing()).toBe(urlOf(1, 2)));
    started("person");

    await app.jump(7 * 3600_000);
    await watch(EP1, metaOf(1, 1));
    outside.hold(SITES.aio);
    await offer(ann);
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    serveShow(outside);
    await app.until(() => expect(playing()).toBe(urlOf(1, 2)));
    started("itself");
  });

  it("prefers the release that's playing, and never something the browser can't play", async () => {
    const [stream] = streamsFor("x").streams;
    const other = {
      ...stream,
      url: "https://aio.example.com/other.mp4",
      behaviorHints: { ...stream.behaviorHints, bingeGroup: "other" },
    };
    outside.serve(SITES.aio, {
      streams: [other, { ...stream, url: "https://aio.example.com/same.mp4" }],
    });
    await offered();
    await send(ann, "CMD:nextEpisode", { action: "playNow" });
    expect(playing()).toMatch(/^https:\/\/aio\.example\.com\/same\.mp4#/);
  });

  it("starts past the intro, and looks up the new episode's own timestamps", async () => {
    await send(host, "CMD:roomSettings", {
      skipIntro: true,
      skipIntroFallback: 90,
    });
    await offered();
    outside.serve(SITES.introDb, (url: string) =>
      url.endsWith("episode=2")
        ? { intro: { start_sec: 1, end_sec: 45 } }
        : undefined,
    );
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    expect(ben.last("REC:host")).toMatchObject({ videoTS: 90 });
    await app.until(() => expect(ben.got("REC:seek")).toEqual([45]));
    expect(ben.last("REC:episodeSegments")).toMatchObject({
      video: urlOf(1, 2),
      segments: [{ start: 1, end: 45 }],
    });
  });

  it("goes on episode after episode", async () => {
    await offered();
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    await app.advance(1100);
    await offer(ben, LENGTH - 20, urlOf(1, 2));
    await app.until(() => expect(card(ann)?.state).toBe("offered"));
    await send(ann, "CMD:nextEpisode", { action: "ended", url: urlOf(1, 2) });
    expect(playing()).toBe(urlOf(1, 3));
  });
});

describe("not starting it", () => {
  const nothingStarts = async () => {
    for (const p of everyone()) {
      p.emit("CMD:nextEpisode", { action: "ended", url: EP1 });
      p.emit("CMD:ts", LENGTH);
    }
    await app.settle();
    expect(playing()).toBe(EP1);
  };

  it("anyone's Cancel holds for everyone until the video changes", async () => {
    await offered();
    await send(ann, "CMD:nextEpisode", { action: "cancel" });
    for (const p of everyone()) {
      expect(p.got("REC:nextEpisode")).toEqual([
        { state: "cancelled", by: { id: ann.clientId, name: "Ann" } },
      ]);
    }
    await offer(ben);
    await app.quiet();
    expect(cards(ann)).toEqual(["cancelled"]);
    await nothingStarts();
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(card(late)).toEqual({ state: "none" });
  });

  it("looping wins, turned on before or after the card", async () => {
    await offered();
    await send(ann, "CMD:loop", true);
    await nothingStarts();
    expect(cards(ben)).toEqual(["none"]);
    await offer(ann);
    await app.quiet();
    expect(cards(ben)).toEqual(["none"]);
    await send(ann, "CMD:loop", false);
    await offer(ann);
    await app.until(() => expect(cards(ben)).toEqual(["none", "offered"]));
  });

  it("the queue wins, filled before or after the card", async () => {
    await offered();
    await send(ann, "CMD:playlistAdd", { url: FILM, name: "Film" });
    await send(ben, "CMD:nextEpisode", { action: "playNow" });
    expect(cards(ben)).toEqual(["none"]);
    expect(playing()).toBe(EP1);
    await offer(ann);
    await app.quiet();
    expect(cards(ben)).toEqual(["none"]);
    await send(ben, "CMD:playlistNext", EP1);
    expect(playing()).toBe(FILM);
  });

  it.each([
    ["during the lookup", true],
    ["when it's showing", false],
  ])("another video chosen %s is the one that stays", async (_when, early) => {
    if (early) {
      outside.hold(SITES.aio);
      await offer(ann);
    } else {
      await offered();
    }
    clearAll();
    await send(ben, "CMD:host", FILM);
    serveShow(outside);
    await app.quiet();
    // The card goes for everyone, and nothing comes after
    expect(cards(ann)).toEqual(["none"]);
    await send(ben, "CMD:nextEpisode", { action: "playNow" });
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    expect(playing()).toBe(FILM);
  });

  it("seeking back during the lookup, or deleting the room, drops what it finds", async () => {
    outside.hold(SITES.aio);
    await offer(ann);
    await send(ben, "CMD:seek", 60);
    serveShow(outside);
    await app.quiet();
    expect(cards(ann)).toEqual([]);

    await app.jump(7 * 3600_000);
    outside.hold(SITES.aio);
    await offer(ann);
    await send(ann, "CMD:nextEpisode", { action: "playNow" });
    await send(host, "CMD:deleteRoom");
    serveShow(outside);
    await app.quiet();
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    expect(app.saved(roomId)).toBeUndefined();
  });
});

describe("the episode list", () => {
  const ask = (p: Person, id: string, mode = "play") =>
    send(p, "CMD:episodePlay", { id, mode });
  const answers = (p: Person) => p.got<EpisodePlayResult>("REC:episodePlay");
  const E3 = `${SHOW_ID}:1:3`;

  it("plays an episode instead of the offered one, and the card is for the one after it", async () => {
    await offered();
    await ask(ann, E3);
    await app.until(() => expect(playing()).toBe(urlOf(1, 3)));
    expect(cards(ben)).toEqual(["none"]);
    expect(answers(ann)).toEqual([{ id: E3, mode: "play", status: "done" }]);
    expect([answers(ben), answers(host)]).toEqual([[], []]);
    expect(ben.lines()).toEqual([[ann.clientId, "host", urlOf(1, 3)]]);
    await app.advance(1100);
    await offer(ben, LENGTH - 20, urlOf(1, 3));
    await app.until(() =>
      expect(card(ben)).toMatchObject({
        next: { meta: { season: 2, episode: 1 } },
      }),
    );
  });

  it("queues one, which then plays instead of the next episode, with its timestamps", async () => {
    await ask(ann, E3, "queue");
    await app.until(() => expect(answers(ann)).toHaveLength(1));
    expect(ben.last("playlist")).toMatchObject([
      {
        url: urlOf(1, 3),
        name: "Example Show · S01E03",
        img: SHOW.poster,
        meta: { id: E3 },
      },
    ]);
    outside.serve(SITES.introDb, {
      intro: { start_sec: 10, end_sec: 20 },
    });
    await send(ben, "CMD:playlistNext", EP1);
    expect(playing()).toBe(urlOf(1, 3));
    expect(ben.last("REC:videoMeta")).toEqual(metaOf(1, 3));
    await app.until(() =>
      expect(ben.last("REC:episodeSegments")?.video).toBe(urlOf(1, 3)),
    );
  });

  it("only takes aired episodes of this show", async () => {
    for (const [id, reason] of [
      [`${SHOW_ID}:2:3`, "not_aired"],
      [`${SHOW_ID}:9:9`, "not_found"],
      ["tt0111161:1:1", "not_found"],
      ["https://example.com/x", "not_found"],
    ]) {
      clearAll();
      await ask(ann, id);
      await app.until(() =>
        expect(answers(ann)).toEqual([
          { id, mode: "play", status: "failed", reason },
        ]),
      );
    }
    expect(playing()).toBe(EP1);
    expect(outside.asked(SITES.aio)).toEqual([]);
  });

  it("the later choice wins over a slow earlier one, and over the card's own start", async () => {
    await offered();
    outside.hold(SITES.aio);
    await ask(ann, E3);
    await send(ben, "CMD:nextEpisode", { action: "ended", url: EP1 });
    expect(playing()).toBe(urlOf(1, 2));
    serveShow(outside);
    await app.until(() =>
      expect(answers(ann)).toMatchObject([
        { status: "failed", reason: "changed" },
      ]),
    );
    expect(playing()).toBe(urlOf(1, 2));
  });

  it("does nothing for someone who was removed during the lookup, or in a deleted room", async () => {
    outside.hold(SITES.aio);
    await ask(ann, E3);
    await send(host, "CMD:kickUser", { userToBeKicked: ann.clientId });
    serveShow(outside);
    await app.quiet();
    expect(playing()).toBe(EP1);

    await app.jump(7 * 3600_000);
    outside.hold(SITES.aio);
    await ask(ben, E3);
    await send(host, "CMD:deleteRoom");
    serveShow(outside);
    await app.quiet();
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
    expect(app.saved(roomId)).toBeUndefined();
  });
});

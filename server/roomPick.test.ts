// Pick together with a host, a guest, another member and someone who only watches: who sees what, how a picked title
// gets to play, and what happens when people come and go or the catalogs fail. Catalogs are test/outside.ts's fake
// servers. The session's rules are in pickTogether.test.ts and pickController.test.ts, its time limit in
// pickTimeLimit.test.ts.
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
import {
  episodeMeta,
  film,
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  playbackUrl,
  popular,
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

const NOW = "https://example.com/now.mp4";
const queued = (name: string) => `https://files.example.com/secret/${name}.mp4`;
const FULL = /Watch later list is full/;

let app: TestApp;
let outside: Outside;
let ownerBrowser: Browser;
let hostBrowser: Browser & { userId: string };
let meiBrowser: Browser & { userId: string };
let roomId: string;
let host: Person;
let guest: Person;
let mei: Person;
/** In the room, but not in the session */
let watcher: Person;
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({
    clock: true,
    config: { ...OUTSIDE_CONFIG, GHOST_SPECTATE: true },
  });
  ownerBrowser = await app.owner();
  hostBrowser = await app.member("hana");
  meiBrowser = await app.member("mei");
});
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  serveShow(outside);
  outside.serve(popular("movie"), { metas: [] });
  outside.serve(popular("series"), { metas: [] });
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  watcher = await app.connect(await app.guest(roomId), roomId);
  mei = await app.connect(meiBrowser, roomId);
  await send(host, "CMD:roomSettings", { readyCheck: false });
  await send(host, "CMD:host", NOW);
  clearAll();
});
afterEach(async () => {
  await app.clearRooms();
  for (const table of ["watchlist", "taste_swipes", "series_progress"]) {
    app.db.exec(`DELETE FROM ${table}`);
  }
  // Every cached list is out of date in the next test
  await app.jump(7 * 3600_000);
  outside.forget();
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
const pick = (p: Person, cmd: unknown) => send(p, "CMD:pick", cmd);
const queue = async (...names: string[]) => {
  for (const name of names) {
    await send(host, "CMD:playlistAdd", { url: queued(name), name });
  }
  clearAll();
};
const state = (p = watcher) => p.last<any>("REC:pick");
/** The cards someone holds, from the decks they were sent */
const cards = (p: Person) =>
  p
    .got<PickDeck>("REC:pickDeck")
    .reduce<PickCard[]>(
      (held, d) => (d.replace ? d.cards : [...held, ...d.cards]),
      [],
    );
const names = (p: Person) => cards(p).map((c) => c.name);
const idOf = (p: Person, name: string) =>
  cards(p).find((c) => c.name === name)!.id;
const swipe = (p: Person, id: string, vote: PickVote) =>
  pick(p, { action: "swipe", id, vote });
const ready = (p: Person, types: string[], genres: string[] = []) =>
  pick(p, { action: "genres", genres, types });
/** A session of these people, all of them ready; every list has loaded */
async function session(people: Person[], types: string[] = ["movie"]) {
  await pick(people[0], { action: "start", types });
  for (const p of people.slice(1)) {
    await pick(p, { action: "join" });
  }
  for (const p of people) {
    await ready(p, types);
  }
  await app.until(() => expect(state()).toMatchObject({ loading: false }));
}
const signals = (p: Person) =>
  state(p).participants.map((x: PickParticipant) => [
    x.clientId,
    x.swiped,
    x.away,
  ]);

describe("a session", () => {
  it("three people swipe in private, a fourth only sees how far they are, and the film they agree on is everyone's", async () => {
    outside.serve(popular("movie"), { metas: [1, 2, 3].map((n) => film(n)) });
    await session([guest, host, mei]);
    expect(watcher.lines()).toEqual([[guest.clientId, "pickStart", ""]]);
    for (const p of [guest, host, mei]) {
      expect(names(p).sort()).toEqual(["Film 1", "Film 2", "Film 3"]);
    }
    const { id } = film(2);
    clearAll();
    await swipe(guest, id, "yes");
    await swipe(host, film(1).id, "no");
    await swipe(host, id, "yes");
    for (const p of app.people) {
      expect(state(p)).toMatchObject({ status: "active", poolSize: 3 });
      expect(signals(p)).toEqual([
        [guest.clientId, 1, false],
        [host.clientId, 2, false],
        [mei.clientId, 0, false],
      ]);
      expect(JSON.stringify(p.log)).not.toMatch(/"(yes|no)"/);
    }
    expect(watcher.got("REC:pickDeck")).toEqual([]);
    await swipe(mei, id, "yes");
    for (const p of app.people) {
      expect(state(p)).toMatchObject({
        status: "matched",
        result: {
          card: { name: "Film 2", year: 2001, source: "catalog" },
          via: "match",
          by: null,
          play: {
            kind: "streams",
            resolving: false,
            meta: { type: "movie", id, imdbId: id, title: "Film 2" },
          },
        },
      });
      expect(p.lines()).toEqual([
        ["", "pickMatch", JSON.stringify({ title: "Film 2", via: "match" })],
      ]);
    }
    // Someone opens it in the picker: it plays, and the session is over for everyone
    await send(guest, "CMD:host", "https://example.com/film-2.mp4");
    for (const p of app.people) {
      expect(state(p)).toEqual({ status: "none", ended: "played", by: null });
    }
  });

  it("nobody agrees: a guest who only watched chooses from the shortlist, and it says so", async () => {
    await queue("Alpha", "Bravo");
    await session([host, guest]);
    const alpha = idOf(host, "Alpha");
    const bravo = idOf(host, "Bravo");
    await swipe(host, alpha, "yes");
    await swipe(host, bravo, "no");
    await swipe(guest, alpha, "no");
    await swipe(guest, bravo, "no");
    expect(state()).toMatchObject({
      status: "shortlist",
      shortlist: [
        { card: { name: "Alpha" }, yes: 1, no: 1 },
        { card: { name: "Bravo" }, yes: 0, no: 2 },
      ],
    });
    await send(watcher, "CMD:name", "Wu");
    clearAll();
    await pick(watcher, { action: "choose", id: alpha });
    expect(state(host)).toMatchObject({
      status: "matched",
      result: {
        card: { name: "Alpha" },
        via: "shortlist",
        by: { id: watcher.clientId, name: "Wu" },
        play: { kind: "room" },
      },
    });
    expect(host.lines()).toEqual([
      ["", "pickMatch", JSON.stringify({ title: "Alpha", via: "shortlist" })],
    ]);
  });

  it("only one at a time; anyone ends it, everyone hears who, and the next one starts from nothing", async () => {
    await queue("Alpha");
    await session([host, guest]);
    await swipe(host, idOf(host, "Alpha"), "yes");
    clearAll();
    await pick(mei, { action: "start", types: ["movie"] });
    expect(mei.got("errorMessage")).toEqual([
      "Pick together is already running in this room.",
    ]);
    expect(host.events()).toEqual([]);
    await send(watcher, "CMD:name", "Wu");
    await pick(watcher, { action: "end" });
    for (const p of app.people) {
      expect(state(p)).toEqual({
        status: "none",
        ended: "ended",
        by: { id: watcher.clientId, name: "Wu" },
      });
    }
    clearAll();
    await session([guest]);
    expect(signals(host)).toEqual([[guest.clientId, 0, false]]);
    expect(names(guest)).toEqual(["Alpha"]);
    // The earlier yes isn't in it, and one person doesn't decide for a room with others
    await swipe(guest, idOf(guest, "Alpha"), "yes");
    expect(state()).toMatchObject({
      status: "shortlist",
      shortlist: [{ card: { name: "Alpha" }, yes: 1, no: 0 }],
    });
  });

  it("goes on when the room gets another host or video, until something matched", async () => {
    await queue("Alpha", "Bravo");
    await session([host, guest]);
    await send(host, "CMD:transferHost", { clientId: mei.clientId });
    expect(mei.last("REC:roomHost")).toMatchObject({ isHost: true });
    await send(mei, "CMD:host", "https://example.com/meanwhile.mp4");
    expect(state()).toMatchObject({ status: "active" });
    const id = idOf(host, "Bravo");
    await swipe(host, id, "yes");
    await swipe(guest, id, "yes");
    expect(state()).toMatchObject({ status: "matched" });
    await send(mei, "CMD:host", "https://example.com/other.mp4");
    expect(state()).toEqual({ status: "none", ended: "played", by: null });
  });

  it("ghosts see how it goes, can't take part, and don't count as people", async () => {
    await queue("Alpha");
    for (const p of [guest, watcher, mei]) {
      await app.leave(p);
    }
    const ghost = await app.connect(ownerBrowser, roomId);
    await pick(ghost, { action: "start", types: ["movie"] });
    expect(host.got("REC:pick")).toEqual([]);
    await pick(host, { action: "start", types: ["movie"] });
    await ready(host, ["movie"]);
    await app.until(() => expect(state(ghost).loading).toBe(false));
    await pick(ghost, { action: "join" });
    await pick(ghost, { action: "end" });
    expect(signals(ghost)).toEqual([[host.clientId, 0, false]]);
    // Alone in the room, one yes is enough
    await swipe(host, idOf(host, "Alpha"), "yes");
    expect(state(ghost)).toMatchObject({ status: "matched" });
    expect(ghost.got("REC:pickDeck")).toEqual([]);
  });

  it("ignores what makes no sense, and more than 60 commands in 10 seconds", async () => {
    for (const bad of [
      null,
      "start",
      { action: "start", types: ["tv"] },
      { action: "join" },
      { action: "play" },
      { action: "end" },
    ]) {
      await pick(guest, bad);
    }
    expect(guest.events()).toEqual([]);
    await pick(host, { action: "start", types: ["movie"] });
    clearAll();
    // The junk that could be read counts too: 57 left, each of which is heard
    for (let i = 0; i < 40; i++) {
      guest.emit("CMD:pick", { action: "join" });
      guest.emit("CMD:pick", { action: "leave" });
    }
    await app.settle();
    expect(watcher.got("REC:pick")).toHaveLength(57);
    await app.advance(10_000);
    clearAll();
    await pick(guest, { action: "leave" });
    expect(signals(watcher)).toEqual([[host.clientId, 0, false]]);
  });
});

describe("coming and going", () => {
  beforeEach(() => queue("Alpha", "Bravo", "Charlie", "Delta"));
  const rejoin = (p: Person) =>
    app.connect(p.browser, roomId, {
      clientId: p.clientId,
      sessionId: p.sessionId,
    });

  it("someone who reconnects goes on with the cards they had left", async () => {
    await session([host, guest]);
    const [first, ...rest] = cards(guest);
    await swipe(guest, first.id, "yes");
    clearAll();
    await app.leave(guest);
    expect(signals(watcher)).toEqual([
      [host.clientId, 0, false],
      [guest.clientId, 1, true],
    ]);
    const back = await rejoin(guest);
    expect(back.got<PickDeck>("REC:pickDeck")).toMatchObject([
      { cards: rest, replace: true, done: false },
    ]);
    expect(signals(watcher)).toEqual([
      [host.clientId, 0, false],
      [guest.clientId, 1, false],
    ]);
    expect(host.got("REC:pickDeck")).toEqual([]);
    // Back for good: the 20 seconds don't count anymore
    await app.jump(25_000);
    expect(signals(watcher)).toHaveLength(2);
    // And the yes from before still counts
    await swipe(host, first.id, "yes");
    expect(state(back)).toMatchObject({
      status: "matched",
      result: { card: { id: first.id } },
    });
  });

  it("someone still choosing genres comes back to that", async () => {
    await pick(host, { action: "start", types: ["movie"] });
    await app.leave(host);
    const back = await rejoin(host);
    expect(back.got("REC:pickDeck")).toEqual([]);
    expect(state(back).participants).toMatchObject([{ choosing: true }]);
  });

  it("someone who doesn't come back is out after 20 seconds, which can make it a match", async () => {
    await session([host, guest, mei]);
    const id = idOf(host, "Charlie");
    await swipe(host, id, "yes");
    await swipe(mei, id, "yes");
    await app.leave(guest);
    await app.advance(18_000);
    expect(state()).toMatchObject({ status: "active" });
    await app.advance(3000);
    expect(state()).toMatchObject({
      status: "matched",
      result: { card: { name: "Charlie" } },
    });
    expect(signals(watcher).map((x: unknown[]) => x[0])).toEqual([
      host.clientId,
      mei.clientId,
    ]);
  });

  it("leaving, or being removed from the room, doesn't hold up the others", async () => {
    await session([host, guest, mei]);
    for (const p of [host, guest]) {
      for (const c of cards(p)) {
        await swipe(p, c.id, "no");
      }
    }
    expect(state()).toMatchObject({ status: "active" });
    await pick(mei, { action: "leave" });
    expect(state()).toMatchObject({ status: "shortlist" });
    expect(signals(watcher)).toHaveLength(2);

    await pick(host, { action: "end" });
    clearAll();
    await session([host, guest, mei]);
    const id = idOf(host, "Alpha");
    await swipe(host, id, "yes");
    await swipe(mei, id, "yes");
    await send(host, "CMD:kickUser", { userToBeKicked: guest.clientId });
    await app.advance(21_000);
    expect(state()).toMatchObject({ status: "matched" });
  });

  it("the last one leaving ends it", async () => {
    await session([host, guest]);
    await pick(host, { action: "leave" });
    await pick(guest, { action: "leave" });
    expect(state()).toEqual({ status: "none", ended: "empty", by: null });
  });

  it("a joiner gets the state, and can still join: then they have to agree too", async () => {
    await session([host, guest]);
    const id = idOf(host, "Alpha");
    await swipe(host, id, "yes");
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(state(late)).toMatchObject({ status: "active", poolSize: 4 });
    await pick(late, { action: "join" });
    await ready(late, ["movie"]);
    await swipe(guest, id, "yes");
    expect(state()).toMatchObject({ status: "active" });
    await swipe(late, idOf(late, "Alpha"), "yes");
    expect(state()).toMatchObject({ status: "matched" });
  });
});

describe("the room's own videos in it", () => {
  const match = async (name: string, ...people: Person[]) => {
    const id = idOf(people[0], name);
    for (const p of people) {
      await swipe(p, id, "yes");
    }
    expect(state()).toMatchObject({
      status: "matched",
      result: { card: { name }, play: { kind: "room" } },
    });
    expect(JSON.stringify(app.people.map((p) => p.log))).not.toMatch(/secret/);
  };

  it("a queued one plays for anyone who presses it, and leaves the queue", async () => {
    await queue("Alpha", "Bravo");
    await session([host, guest]);
    expect(cards(guest)[0]).toMatchObject({
      source: "queue",
      note: "In the queue",
    });
    await match("Alpha", host, guest);
    await pick(watcher, { action: "play" });
    expect(host.last("REC:host")).toMatchObject({ video: queued("Alpha") });
    expect(host.lines().at(-1)).toEqual([
      watcher.clientId,
      "host",
      queued("Alpha"),
    ]);
    expect(host.last("playlist")).toMatchObject([{ url: queued("Bravo") }]);
    expect(state()).toEqual({ status: "none", ended: "played", by: null });
  });

  it("one that left the queue meanwhile can't, and only who pressed it hears that", async () => {
    await queue("Alpha");
    await session([host, guest]);
    await match("Alpha", host, guest);
    await send(mei, "CMD:playlistDelete", { index: 0, url: queued("Alpha") });
    clearAll();
    await pick(guest, { action: "play" });
    expect(guest.got("errorMessage")).toEqual([
      "That video isn't in the queue anymore.",
    ]);
    expect([host, mei, watcher].map((p) => p.events())).toEqual([[], [], []]);
    expect(app.room(roomId).video).toBe(NOW);
  });

  it("a half-watched one goes on where the room was, not past an intro", async () => {
    await send(host, "CMD:host", queued("long"));
    await app.advance(1100);
    await send(host, "CMD:duration", 6000);
    await send(host, "CMD:ts", 1234);
    await send(host, "CMD:host", NOW);
    await send(host, "CMD:roomSettings", {
      skipIntro: true,
      skipIntroFallback: 1500,
    });
    clearAll();
    await session([host, guest]);
    expect(cards(host)).toMatchObject([
      { source: "continue", note: "Continue watching", name: "long.mp4" },
    ]);
    await match("long.mp4", host, guest);
    await pick(guest, { action: "play" });
    expect(watcher.last("REC:host")).toMatchObject({
      video: queued("long"),
      videoTS: 1234,
    });
    expect(watcher.got("REC:introSkip")).toEqual([]);
  });
});

describe("accounts in it", () => {
  const save = async (p: Person, n: number) => {
    await send(p, "CMD:watchlist", {
      action: "add",
      item: { type: "movie", catalogId: film(n).id, title: `Film ${n}` },
    });
  };
  const list = (p: Person) =>
    p.last<WatchlistItem[]>("REC:watchlist")?.map((i) => i.title);

  it("bring their Watch later lists, also when they join later; people who aren't in it don't", async () => {
    await save(host, 1);
    await send(host, "CMD:watchlist", {
      action: "addLink",
      url: queued("clip"),
      name: "Clip",
    });
    await save(mei, 2);
    await session([host, guest]);
    expect(names(guest).sort()).toEqual(["Clip", "Film 1"]);
    expect(cards(guest).map((c) => c.note)).toEqual([
      "On Watch later",
      "On Watch later",
    ]);
    await pick(mei, { action: "join" });
    expect(names(guest).sort()).toEqual(["Clip", "Film 1", "Film 2"]);
    await pick(mei, { action: "leave" });

    // A saved link plays for the room, from the list of the one who saved it
    const id = idOf(guest, "Clip");
    clearAll();
    await swipe(host, id, "yes");
    await swipe(guest, id, "yes");
    await pick(watcher, { action: "play" });
    expect(watcher.last("REC:host")).toMatchObject({ video: queued("clip") });
    expect(list(host)).toEqual(["Film 1"]);
    for (const p of [guest, watcher, mei]) {
      expect(p.got("REC:watchlist")).toEqual([]);
    }
  });

  it("a saved link that was taken off the list meanwhile can't play", async () => {
    await send(host, "CMD:watchlist", {
      action: "addLink",
      url: queued("clip"),
    });
    const [item] = host.last<WatchlistItem[]>("REC:watchlist")!;
    await session([host, guest]);
    const id = idOf(host, "clip.mp4");
    await swipe(host, id, "yes");
    await swipe(guest, id, "yes");
    await send(host, "CMD:watchlist", { action: "remove", id: item.id });
    await pick(guest, { action: "play" });
    expect(guest.got("errorMessage")).toEqual([
      "That video isn't on the Watch later list anymore.",
    ]);
    expect(app.room(roomId).video).toBe(NOW);
  });

  it("save a card for later to their own list; guests can't, and the room's own videos can't be", async () => {
    await queue("Alpha");
    outside.serve(popular("movie"), { metas: [film(1), film(2)] });
    await session([host, guest]);
    clearAll();
    await swipe(guest, film(1).id, "later");
    await swipe(host, "queue:unknown", "later");
    const alpha = app.room(roomId).pick.snapshot();
    expect(alpha).toMatchObject({ participants: [{ swiped: 0 }, {}] });
    await swipe(host, film(1).id, "later");
    expect(list(host)).toEqual(["Film 1"]);
    expect(signals(host)).toEqual([
      [host.clientId, 1, false],
      [guest.clientId, 0, false],
    ]);
    for (const p of [guest, mei, watcher]) {
      expect(p.got("REC:watchlist")).toEqual([]);
      expect(p.lines()).toEqual([]);
    }
    // No yes from the host: guest's alone isn't a match
    await swipe(guest, film(1).id, "yes");
    expect(state()).toMatchObject({ status: "active" });
  });

  it("hear that their list is full, and nobody else does", async () => {
    outside.serve(popular("movie"), { metas: [film(1)] });
    await session([host, mei]);
    for (let n = 0; n < 100; n++) {
      addWatchlistTitle(app.db, meiBrowser.userId, {
        type: "movie",
        catalogId: `tt5${n}`,
        title: "Old",
      });
    }
    clearAll();
    await swipe(mei, film(1).id, "later");
    expect(mei.got("errorMessage")).toEqual([expect.stringMatching(FULL)]);
    expect(host.got("errorMessage")).toEqual([]);
  });

  it("never get a title again that they marked as seen; guests in the same session do", async () => {
    outside.serve(popular("movie"), { metas: [film(1), film(2)] });
    await session([host, guest]);
    await swipe(host, film(1).id, "seen");
    await swipe(guest, film(1).id, "seen");
    expect(app.dump().taste_swipes).toMatchObject([
      { userId: hostBrowser.userId, itemId: film(1).id, vote: "seen" },
    ]);
    await pick(host, { action: "end" });
    clearAll();
    await session([host, guest]);
    expect(names(host)).toEqual(["Film 2"]);
    expect(names(guest).sort()).toEqual(["Film 1", "Film 2"]);
  });

  it.each([
    ["nobody knows it", undefined, [1, 1]],
    ["a participant is in the middle of one", { finished: false }, [1, 2]],
    ["a participant finished one", { finished: true }, [1, 3]],
  ])(
    "a series starts at the right episode when %s",
    async (_name, seen, [season, episode]) => {
      // Mei is further, but left the session
      await watchElsewhere(meiBrowser, 2, 1, 700);
      if (seen) {
        await watchElsewhere(hostBrowser, 1, 2, seen.finished ? 1190 : 600);
      }
      outside.serve(popular("series"), {
        metas: [{ ...film(1), ...SHOW, videos: undefined }],
      });
      await session([host, guest, mei], ["series"]);
      await pick(mei, { action: "leave" });
      clearAll();
      await swipe(host, SHOW_ID, "yes");
      await swipe(guest, SHOW_ID, "yes");
      await app.until(() =>
        expect(state().result.play).toEqual({
          kind: "streams",
          resolving: false,
          meta: { ...episodeMeta(season, episode), bingeGroup: null },
        }),
      );
      expect(JSON.stringify(watcher.log)).not.toMatch(/STREAMSECRET/);
    },
  );

  async function watchElsewhere(
    browser: Browser,
    season: number,
    episode: number,
    position: number,
  ) {
    const other = await app.createRoom(browser);
    const p = await app.connect(browser, other);
    const url = playbackUrl(`${SHOW_ID}:${season}:${episode}`);
    await send(p, "CMD:host", url);
    await send(p, "CMD:videoMeta", { url, meta: episodeMeta(season, episode) });
    await send(p, "CMD:duration", 1200);
    await app.advance(1100);
    await send(p, "CMD:ts", position);
    await send(p, "CMD:pause");
    await app.leave(p);
  }
});

describe("the catalogs", () => {
  it("fill the decks as they answer: people can swipe the room's own meanwhile", async () => {
    await queue("Alpha");
    outside.hold(popular("movie"));
    await pick(host, { action: "start", types: ["movie"] });
    await ready(host, ["movie"]);
    expect(names(host)).toEqual(["Alpha"]);
    await swipe(host, idOf(host, "Alpha"), "no");
    // Through what there is, but not done
    expect(state()).toMatchObject({
      status: "active",
      loading: true,
      participants: [{ swiped: 1, done: false }],
    });
    outside.serve(popular("movie"), { metas: [film(1)] });
    await app.until(() => expect(names(host)).toContain("Film 1"));
    expect(state()).toMatchObject({ loading: false, poolSize: 2 });
  });

  it("are asked for the genres someone picked, once each", async () => {
    outside.serve(popular("movie"), { metas: [film(1, ["Drama"])] });
    outside.serve(popular("movie", "Comedy"), { metas: [film(2, ["Comedy"])] });
    await pick(host, { action: "start", types: ["movie"] });
    await pick(guest, { action: "join" });
    await ready(host, ["movie"], ["Comedy", "nonsense"]);
    await ready(guest, ["movie"], ["comedy"]);
    await app.until(() => expect(cards(guest)).toHaveLength(2));
    // Best match first
    expect(names(host).sort()).toEqual(["Film 1", "Film 2"]);
    expect(names(guest)[0]).toBe("Film 2");
    expect(outside.asked(`${SITES.cinemeta}/catalog`)).toEqual([
      "/movie/top.json",
      "/movie/top/genre=Comedy.json",
    ]);
  });

  it("being down leaves the room's own videos, and only a reason in the log", async () => {
    await queue("Alpha");
    outside.down(popular("movie"));
    await session([host, guest]);
    expect(names(guest)).toEqual(["Alpha"]);
    expect(warn.mock.calls).toEqual([
      ["[pick] catalog failed: cinemeta catalog: network"],
    ]);
    await swipe(host, idOf(host, "Alpha"), "no");
    await swipe(guest, idOf(guest, "Alpha"), "no");
    expect(state()).toMatchObject({ status: "shortlist" });
  });

  it("taking too long do too, after ten seconds", async () => {
    await queue("Alpha");
    outside.hold(popular("movie"));
    await pick(host, { action: "start", types: ["movie"] });
    await ready(host, ["movie"]);
    await app.advance(9000);
    expect(state()).toMatchObject({ loading: true });
    await app.advance(1500);
    await app.until(() => expect(state()).toMatchObject({ loading: false }));
  });

  it("with nothing at all to show, it's over at once: an empty shortlist", async () => {
    outside.down(popular("movie"));
    await session([host, guest]);
    expect(state()).toMatchObject({ status: "shortlist", shortlist: [] });
  });

  it("answering after the session ended change nothing in the next one", async () => {
    outside.hold(popular("movie"));
    await pick(host, { action: "start", types: ["movie"] });
    await ready(host, ["movie"]);
    await pick(host, { action: "end" });
    await queue("Alpha");
    await session([host], ["series"]);
    const before = state();
    clearAll();
    outside.serve(popular("movie"), { metas: [film(1)] });
    await app.quiet();
    expect(host.events()).toEqual([]);
    expect(app.room(roomId).pick.snapshot()).toEqual(before);
  });

  it("a series whose episodes can't be found still opens, by name", async () => {
    outside.serve(popular("series"), {
      metas: [{ ...film(5), type: "series" }],
    });
    await session([host, guest], ["series"]);
    await swipe(host, film(5).id, "yes");
    await swipe(guest, film(5).id, "yes");
    await app.until(() =>
      expect(state().result.play).toEqual({
        kind: "streams",
        meta: null,
        resolving: false,
      }),
    );
  });
});

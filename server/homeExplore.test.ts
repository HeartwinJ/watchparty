// Home for two accounts that use the site differently: what they like, finished and saved in rooms shapes what Explore
// shows each of them, and Continue watching goes on with the next episode. The catalogs are fake servers
// (test/outside.ts). Ranking and paging are in explore.test.ts, taste in taste.test.ts.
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

const MINUTE = 60_000;
const ART = { background: "https://images.example/wide.jpg" };

let app: TestApp;
let outside: Outside;
let hana: Browser & { userId: string };
let mei: Browser & { userId: string };
let warn: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({ clock: true, config: OUTSIDE_CONFIG });
  hana = await app.member("hana");
  mei = await app.member("mei");
});
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  outside.serve(SITES.cinemeta, { metas: [] });
  outside.serve(SITES.kitsu, { metas: [] });
  serveShow(outside);
  outside.serve(`${SITES.cinemeta}/catalog`, { metas: [] });
  outside.serve(popular("movie"), {
    metas: [
      film(1, ["Sci-Fi"], ART),
      film(2, ["Comedy"], ART),
      film(3, ["Drama"], ART),
    ],
  });
  outside.serve(popular("movie", "Sci-Fi"), {
    metas: [film(1, ["Sci-Fi"]), film(4, ["Sci-Fi"])],
  });
  outside.serve(popular("movie", "Comedy"), {
    metas: [film(2, ["Comedy"]), film(5, ["Comedy"])],
  });
});
afterEach(async () => {
  await app.clearRooms();
  for (const table of [
    "watchlist",
    "taste_swipes",
    "series_progress",
    "history",
  ]) {
    app.db.exec(`DELETE FROM ${table}`);
  }
  await app.jump(7 * 3600_000);
  outside.forget();
  warn.mockRestore();
});
afterAll(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
const explore = async (browser: Browser): Promise<ExploreResponse> => {
  const reply = await browser.get("/explore");
  expect(reply.status).toBe(200);
  return reply.json;
};
const row = (e: ExploreResponse, id: string) =>
  e.rows.find((r) => r.id === id)?.items?.map((i) => i.name);
const hero = (e: ExploreResponse) => e.hero.map((i) => i.name).sort();
const rowIds = (e: ExploreResponse) =>
  e.rows.filter((r) => r.items).map((r) => r.id);

/** Swipes on the popular films in a Pick together session of their own */
async function swipe(browser: Browser, votes: [number, PickVote][]) {
  const p = await app.connect(browser, await app.createRoom(browser));
  await send(p, "CMD:pick", { action: "start", types: ["movie"] });
  await send(p, "CMD:pick", { action: "genres", genres: [], types: ["movie"] });
  await app.until(() =>
    expect(JSON.stringify(p.got("REC:pickDeck"))).toContain("Film 3"),
  );
  for (const [n, vote] of votes) {
    await send(p, "CMD:pick", { action: "swipe", id: film(n).id, vote });
    await send(p, "CMD:pick", { action: "continue" });
  }
  await app.leave(p);
}
/** Watches something in a room of their own, and leaves */
async function watch(
  browser: Browser,
  url: string,
  meta: VideoMeta,
  position: number,
) {
  const roomId = await app.createRoom(browser);
  const p = await app.connect(browser, roomId);
  await send(p, "CMD:host", url);
  await send(p, "CMD:videoMeta", { url, meta });
  await send(p, "CMD:duration", 1200);
  await app.advance(1100);
  await send(p, "CMD:ts", position);
  await send(p, "CMD:pause");
  await app.leave(p);
  return roomId;
}
const filmMeta = (n: number): VideoMeta => ({
  ...episodeMeta(1, 1),
  type: "movie",
  id: film(n).id,
  imdbId: film(n).id,
  season: null,
  episode: null,
  title: `Film ${n}`,
  episodeTitle: null,
});

describe("Explore", () => {
  it("is the same popular titles for two accounts who never did anything", async () => {
    const [a, b] = [await explore(hana), await explore(mei)];
    expect(a.personalized).toBe(false);
    expect(row(a, "popular:movie")).toEqual(["Film 1", "Film 2", "Film 3"]);
    expect(hero(a)).toEqual(["Film 1", "Film 2", "Film 3"]);
    expect(a.rows).toEqual(b.rows);
  });

  it("follows what each of them liked in Pick together", async () => {
    await swipe(hana, [[1, "yes"]]);
    await swipe(mei, [[2, "yes"]]);
    const [a, b] = [await explore(hana), await explore(mei)];
    expect(a.rows[0]).toMatchObject({
      id: "taste:Sci-Fi",
      title: "Because you like Sci-Fi",
    });
    expect(row(a, "taste:Sci-Fi")).toEqual(["Film 1", "Film 4"]);
    expect(rowIds(b)[0]).toBe("taste:Comedy");
    expect([a.personalized, b.personalized]).toEqual([true, true]);
  });

  it("and what they watched in their own rooms; a film they finished is gone everywhere", async () => {
    outside.serve(`${SITES.cinemeta}/meta/movie/${film(1).id}.json`, {
      meta: film(1, ["Sci-Fi"]),
    });
    await watch(hana, playbackUrl(film(1).id), filmMeta(1), 1190);
    const [a, b] = [await explore(hana), await explore(mei)];
    expect(row(a, "taste:Sci-Fi")).toEqual(["Film 4"]);
    expect(row(a, "popular:movie")).toEqual(["Film 2", "Film 3"]);
    expect(hero(a)).not.toContain("Film 1");
    expect(row(b, "popular:movie")).toContain("Film 1");
    const like = await hana.get(
      `/explore/like/movie/${film(4).id}?genres=Sci-Fi`,
    );
    expect(like.json.items).toEqual([]);
  });

  it("a title on Watch later leaves the top at once, and comes back when it's removed", async () => {
    expect(hero(await explore(hana))).toContain("Film 2");
    const { json: saved } = await hana.post("/watchlist", {
      item: { type: "movie", catalogId: film(2).id, title: "Film 2" },
    });
    const now = await explore(hana);
    expect(hero(now)).toEqual(["Film 1", "Film 3"]);
    expect(row(now, "popular:movie")).toContain("Film 2");
    await hana.delete(`/watchlist/${saved.id}`);
    expect(hero(await explore(hana))).toContain("Film 2");
  });

  it("new swipes count after five minutes at most", async () => {
    await explore(hana);
    await swipe(hana, [[1, "seen"]]);
    await app.jump(5 * MINUTE);
    const later = await explore(hana);
    expect(row(later, "popular:movie")).toEqual(["Film 2", "Film 3"]);
    expect(later.rows[0].id).toBe("taste:Sci-Fi");
  });

  it("with one catalog down there's the other; with both, nothing, until they're back", async () => {
    const trending = `${SITES.kitsu}/catalog/anime/kitsu-anime-trending`;
    outside.serve(trending, {
      metas: [{ id: "kitsu:1", type: "series", name: "Anime 1" }],
    });
    for (const down of [`${SITES.cinemeta}/catalog`, popular("movie")]) {
      outside.down(down);
    }
    const half = await explore(hana);
    expect(rowIds(half)).toEqual(["trending:anime"]);
    expect(hero(half)).toEqual(["Anime 1"]);
    outside.down(trending);
    await app.jump(7 * 3600_000);
    const none = await explore(hana);
    expect([none.hero, rowIds(none)]).toEqual([[], []]);
    const one = await hana.get("/explore/row/popular:movie");
    expect([one.status, one.json]).toEqual([502, { error: "upstream_error" }]);
    outside.serve(popular("movie"), { metas: [film(1)] });
    expect(
      (await hana.get("/explore/row/popular:movie")).json.items,
    ).toHaveLength(1);
  });

  it("a catalog that hangs holds Home up for ten seconds, not for good", async () => {
    outside.hold(popular("movie"));
    const answer = explore(hana);
    await app.until(() =>
      expect(outside.asked(popular("movie"))).toHaveLength(1),
    );
    await app.advance(10_100);
    expect(rowIds(await answer)).not.toContain("popular:movie");
  });

  it("a row goes on where it stopped, through the catalog's own pages", async () => {
    const all = Array.from({ length: 70 }, (_, i) => film(100 + i));
    const list = `${SITES.cinemeta}/catalog/movie/top`;
    outside.serve(popular("movie"), { metas: all.slice(0, 50) });
    outside.serve(`${list}/skip=50.json`, { metas: all.slice(50) });
    outside.serve(`${list}/skip=100.json`, { metas: [] });
    const seen: string[] = [];
    let next: number | null = 0;
    for (let page = 0; next !== null && page < 5; page++) {
      const reply = await hana.get(`/explore/row/popular:movie?skip=${next}`);
      seen.push(...reply.json.items.map((i: ExploreItem) => i.name));
      next = reply.json.next;
    }
    expect(next).toBeNull();
    expect(seen).toEqual(all.map((f) => f.name));
  });
});

describe("Continue watching", () => {
  const SERIES = `/history/series/meta:${SHOW_ID}`;
  const url = (n: number) => playbackUrl(`${SHOW_ID}:1:${n}`);
  const series = async () => (await hana.get("/history/series")).json;

  it("offers the episode after a finished one, and starts it in a new room", async () => {
    await watch(hana, url(1), episodeMeta(1, 1), 1190);
    expect(await series()).toMatchObject([
      {
        title: SHOW.name,
        episode: 1,
        finished: true,
        next: { season: 1, episode: 2, title: "Part 1.2" },
      },
    ]);
    const reply = await hana.post(`${SERIES}/resume`);
    expect(reply.status).toBe(200);
    expect(reply.text).not.toMatch(/SECRET/);
    const p = await app.connect(hana, `/${reply.json.roomId}`);
    expect(p.last("REC:host")).toMatchObject({
      video: expect.stringContaining(url(2)),
      videoTS: 0,
      paused: true,
    });
    expect(p.last("REC:videoMeta")).toEqual(episodeMeta(1, 2));
    // Watching it moves the card on
    await send(p, "CMD:play");
    await app.advance(1100);
    await send(p, "CMD:ts", 300);
    await send(p, "CMD:pause");
    expect(await series()).toMatchObject([
      { episode: 2, position: 300, finished: false, next: null },
    ]);
  });

  it("an unfinished one goes on where they were, without asking any server", async () => {
    await watch(hana, url(2), episodeMeta(1, 2), 400);
    outside.down(SITES.aio);
    outside.forget();
    const reply = await hana.post(`${SERIES}/resume`);
    const p = await app.connect(hana, `/${reply.json.roomId}`);
    expect(p.last("REC:host")).toMatchObject({ video: url(2), videoTS: 400 });
    expect(outside.asked(SITES.aio)).toEqual([]);
  });

  it("without streams it says so and makes no room; without the catalog there's no next", async () => {
    await watch(hana, url(1), episodeMeta(1, 1), 1190);
    const rooms = app.dump().rooms.length;
    outside.down(SITES.aio);
    const reply = await hana.post(`${SERIES}/resume`);
    expect([reply.status, reply.json]).toEqual([502, { error: "no_stream" }]);
    expect(app.dump().rooms).toHaveLength(rooms);
    outside.down(SITES.cinemeta);
    await app.jump(25 * 3600_000);
    expect(await series()).toMatchObject([{ episode: 1, next: null }]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET|https?:/);
  });

  it("removing a show removes it from Home and from the rooms they host, not from others'", async () => {
    await watch(hana, url(1), episodeMeta(1, 1), 300);
    await watch(mei, url(1), episodeMeta(1, 1), 500);
    expect((await hana.delete(SERIES)).status).toBe(204);
    expect(await series()).toEqual([]);
    expect((await hana.get("/history")).json).toEqual([]);
    expect((await mei.get("/history/series")).json).toHaveLength(1);
    expect((await mei.get("/history")).json).toHaveLength(1);
    expect((await hana.delete(SERIES)).status).toBe(404);
  });
});

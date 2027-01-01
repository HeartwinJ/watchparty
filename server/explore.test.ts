// Home's Explore (explore.ts): row ids, taste ordering, paging through cached catalog pages, the hero picks and the
// routes with a fake catalog and taste data.
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiscoverItem, Discover } from "./addons/discover.ts";
import { AddonError } from "./addons/http.ts";
import {
  createExploreRouter,
  exploreRowDefs,
  interleave,
  likeSources,
  pickHero,
  rowDef,
  rowPage,
  similarTitles,
  tasteMatch,
  toExploreItem,
  topGenres,
  type ExploreTaste,
} from "./explore.ts";
import { openDatabase } from "./utils/db.ts";
import { recordTasteSwipe } from "./taste.ts";

const item = (id: string, extra: Partial<DiscoverItem> = {}): DiscoverItem => ({
  id,
  type: "movie",
  name: `Title ${id}`,
  year: 2020,
  poster: null,
  description: null,
  genres: [],
  rating: null,
  runtime: null,
  movie: true,
  background: "https://img.example.com/b.jpg",
  logo: null,
  ...extra,
});

const noTaste: ExploreTaste = {
  genres: {},
  exclude: new Set(),
  saved: new Set(),
};

/** A fake Discover: `pages[type:catalog:genre]` lists the pages of each list */
function fakeDiscover(
  pages: Record<string, DiscoverItem[][]>,
  fail: string[] = [],
) {
  const list = vi.fn(
    async (
      type: string,
      genre: string | null,
      o: { catalog?: string; skip?: number } = {},
    ) => {
      const key = `${type}:${o.catalog ?? "popular"}:${genre ?? ""}`;
      if (fail.includes(key)) {
        throw new AddonError("cinemeta catalog", "timeout");
      }
      const size = type === "anime" ? 20 : 50;
      return pages[key]?.[(o.skip ?? 0) / size] ?? [];
    },
  );
  return { list, supportsGenre: () => true, hasCatalog: () => true };
}

describe("rowDef", () => {
  it("knows our rows and nothing else", () => {
    expect(rowDef("taste:Sci-Fi")).toMatchObject({
      title: "Because you like Sci-Fi",
      kind: "mixed",
      sources: [
        { type: "movie", catalog: "popular", genre: "Sci-Fi" },
        { type: "series", catalog: "popular", genre: "Sci-Fi" },
      ],
    });
    expect(rowDef("popular:series")?.title).toBe("Popular series");
    expect(rowDef("trending:anime")?.sources).toEqual([
      { type: "anime", catalog: "trending", genre: null },
    ]);
    expect(rowDef("airing:anime")?.title).toBe("Airing now · Anime");
    expect(rowDef("rated")?.sources.map((s) => s.catalog)).toEqual([
      "rated",
      "rated",
    ]);
    expect(rowDef("genre:Comedy")?.title).toBe("Comedy");
    for (const bad of [
      "",
      "taste:Westerns",
      "taste:Comedy:x",
      "popular:anime",
      "trending:movie",
      "rated:movie",
      "genre:",
      "like:movie:Comedy",
      "a:b:c:d",
      "popular:movie:x",
      "airing:anime:x",
    ]) {
      expect(rowDef(bad)).toBeNull();
    }
  });
});

describe("taste ordering", () => {
  it("picks the strongest genres for taste rows and orders the genre rows", () => {
    const genres = { "sci-fi": 1, drama: 0.6, comedy: 0.1, horror: -0.8 };
    expect(topGenres(genres)).toEqual(["Sci-Fi", "Drama"]);
    expect(topGenres({ comedy: 0.2 })).toEqual([]);
    const ids = exploreRowDefs(genres).map((d) => d.id);
    expect(ids.slice(0, 7)).toEqual([
      "taste:Sci-Fi",
      "taste:Drama",
      "popular:movie",
      "popular:series",
      "trending:anime",
      "rated",
      "airing:anime",
    ]);
    const genreRows = ids.filter((id) => id.startsWith("genre:"));
    expect(genreRows[0]).toBe("genre:Comedy");
    expect(genreRows.at(-1)).toBe("genre:Horror");
    expect(genreRows).not.toContain("genre:Sci-Fi");
    // Without taste: no taste rows, genres in their usual order
    expect(exploreRowDefs({})[0].id).toBe("popular:movie");
    expect(
      exploreRowDefs({})
        .filter((d) => d.id.startsWith("genre:"))
        .map((d) => d.id)[0],
    ).toBe("genre:Action");
  });

  it("scores a title by its genres (anime counts as animation)", () => {
    expect(
      tasteMatch(
        { drama: 1, crime: 0 },
        item("a", { genres: ["Drama", "Crime"] }),
      ),
    ).toBe(0.5);
    expect(
      tasteMatch({ animation: 1 }, item("k", { type: "anime", genres: [] })),
    ).toBe(1);
    expect(tasteMatch({ drama: 1 }, item("x"))).toBe(0);
  });
});

describe("rowPage", () => {
  it("interleaves the sources and pages through them without repeats or excluded titles", async () => {
    const movies = [
      Array.from({ length: 3 }, (_, i) => item(`m${i}`)),
      [item("m3")],
    ];
    const series = [[item("s0"), item("m0"), item("s1")], []];
    const discover = fakeDiscover({
      "movie:popular:Drama": movies,
      "series:popular:Drama": series,
    }) as unknown as Discover;
    const def = rowDef("taste:Drama")!;
    const first = await rowPage(discover, def, 0, new Set(["s1"]), 3);
    expect(first.items.map((i) => i.id)).toEqual(["m0", "s0", "m1"]);
    expect(first.next).toBe(3);
    const second = await rowPage(
      discover,
      def,
      first.next!,
      new Set(["s1"]),
      3,
    );
    expect(second.items.map((i) => i.id)).toEqual(["m2", "m3"]);
    expect(second.next).toBeNull();
    expect(interleave([[1, 2, 3], [4]])).toEqual([1, 4, 2, 3]);
  });

  it("goes on with the next page of Kitsu's list, which has 20 titles a page", async () => {
    const titles = Array.from({ length: 30 }, (_, i) =>
      item(`k${i}`, { type: "anime" }),
    );
    const discover = fakeDiscover({
      "anime:trending:": [titles.slice(0, 20), titles.slice(20)],
    }) as unknown as Discover;
    const def = rowDef("trending:anime")!;
    const first = await rowPage(discover, def, 0, new Set(), 24);
    const rest = await rowPage(discover, def, first.next!, new Set(), 24);
    expect([...first.items, ...rest.items].map((i) => i.id)).toEqual(
      titles.map((i) => i.id),
    );
  });

  it("keeps the working source of a row and fails only when all of them do", async () => {
    const discover = fakeDiscover({ "series:rated:": [[item("s0")]] }, [
      "movie:rated:",
    ]) as unknown as Discover;
    const page = await rowPage(discover, rowDef("rated")!, 0, new Set());
    expect(page.items.map((i) => i.id)).toEqual(["s0"]);
    const down = fakeDiscover({}, ["anime:trending:"]) as unknown as Discover;
    await expect(
      rowPage(down, rowDef("trending:anime")!, 0, new Set()),
    ).rejects.toBeInstanceOf(AddonError);
  });
});

describe("pickHero", () => {
  it("prefers taste matches with art, leaves out seen and saved titles, mixes kinds", () => {
    const taste: ExploreTaste = {
      genres: { "sci-fi": 1, romance: -1 },
      exclude: new Set(["seen"]),
      saved: new Set(["saved"]),
    };
    const movies = [
      item("seen", { genres: ["Sci-Fi"] }),
      item("saved", { genres: ["Sci-Fi"] }),
      item("love", { genres: ["Romance"] }),
      item("noart", { genres: ["Sci-Fi"], background: null }),
      item("space1", { genres: ["Sci-Fi"], rating: 8 }),
      item("space2", { genres: ["Sci-Fi"] }),
      item("space3", { genres: ["Sci-Fi"] }),
      item("space4", { genres: ["Sci-Fi"] }),
    ];
    const anime = [item("k1", { type: "anime", genres: [] })];
    const series = [item("s1", { type: "series", genres: ["Sci-Fi"] })];
    const hero = pickHero([movies, anime, series], taste, "seed").map(
      (h) => h.id,
    );
    expect(hero).toHaveLength(5);
    expect(hero).not.toContain("seen");
    expect(hero).not.toContain("saved");
    // At most three movies
    expect(hero.filter((id) => id.startsWith("space")).length).toBe(3);
    expect(hero).toContain("k1");
    expect(hero).toContain("s1");
    expect(hero).not.toContain("love");
    // Only movies: the cap gives way
    expect(pickHero([movies], taste, "seed")).toHaveLength(5);
  });

  it("falls back to popular titles without taste", () => {
    const list = Array.from({ length: 8 }, (_, i) =>
      item(`p${i}`, { type: i % 2 ? "series" : "movie" }),
    );
    expect(pickHero([list], noTaste, "s")).toHaveLength(5);
    expect(toExploreItem(item("k", { type: "anime", movie: false }))).toEqual({
      id: "k",
      kind: "anime",
      type: "series",
      name: "Title k",
      year: 2020,
      poster: null,
      rating: null,
      genres: [],
    });
  });
});

describe("More like this", () => {
  const target = {
    id: "tt0",
    kind: "series" as const,
    genres: ["Crime", "Drama", "Thriller", "Western"],
    year: 2008,
  };

  it("reads up to three of the target's genres with lists, or its kind's popular list", () => {
    expect(likeSources(target)).toEqual([
      { type: "series", catalog: "popular", genre: "Crime" },
      { type: "series", catalog: "popular", genre: "Drama" },
      { type: "series", catalog: "popular", genre: "Thriller" },
    ]);
    expect(likeSources({ ...target, genres: ["Western"] })).toEqual([
      { type: "series", catalog: "popular", genre: null },
    ]);
  });

  it("ranks shared genres first, then the year, and leaves out the target and excluded titles", () => {
    const s = (id: string, genres: string[], year = 2008) =>
      item(id, { type: "series", movie: false, genres, year });
    const drama = [
      s("tt0", target.genres),
      s("drama-only", ["Drama"]),
      s("crime-drama-old", ["Crime", "Drama", "Thriller"], 1960),
      s("seen", ["Crime", "Drama", "Thriller"]),
    ];
    const crime = [
      s("crime-drama", ["Crime", "Drama", "Thriller", "Western"]),
      s("crime-drama-old", ["Crime", "Drama", "Thriller"], 1960),
      s("comedy", ["Comedy"]),
    ];
    const ids = similarTitles([drama, crime], target, new Set(["seen"])).map(
      (i) => i.id,
    );
    expect(ids[0]).toBe("crime-drama");
    expect(ids).not.toContain("tt0");
    expect(ids).not.toContain("seen");
    expect(ids.indexOf("crime-drama-old")).toBeLessThan(
      ids.indexOf("drama-only"),
    );
    expect(ids.at(-1)).toBe("comedy");
    expect(ids.filter((i) => i === "crime-drama-old")).toHaveLength(1);
  });

  it("gives neighbouring titles different picks from the same pool", () => {
    const pool = [
      Array.from({ length: 50 }, (_, i) =>
        item(`tt${i + 1}`, { genres: ["Drama"], year: 2000 }),
      ),
    ];
    const like = (id: string) =>
      similarTitles(
        pool,
        { id, kind: "movie", genres: ["Drama"], year: 2000 },
        new Set(),
      ).map((i) => i.id);
    expect(like("tt100")).toHaveLength(12);
    expect(like("tt100")).toEqual(like("tt100"));
    const overlap = like("tt100").filter((id) => like("tt200").includes(id));
    expect(overlap.length).toBeLessThan(12);
  });
});

describe("explore routes", () => {
  let server: import("node:http").Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  async function serve(
    discover: unknown,
    genresOf: (
      type: PickContentType,
      id: string,
    ) => Promise<string[]> = async () => ["Sci-Fi"],
    extra: { now?: () => number } = {},
  ) {
    const db = openDatabase(":memory:");
    const app = express();
    app.use((req, res, next) => {
      if (req.headers.authorization !== "yes") {
        res.status(401).json({ error: "unauthorized" });
        return;
      }
      const id = String(req.headers["x-user"] ?? "u1");
      res.locals.user = { id, username: "sam", platformOwner: false };
      next();
    });
    app.use(
      createExploreRouter({
        db,
        requireAccount: (_req, _res, next) => next(),
        discover: discover as Discover,
        genresOf,
        savedIds: () => ["tt-saved-elsewhere"],
        genreTimeoutMs: 50,
        tasteCacheMax: 2,
        ...extra,
      }),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server!.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (p: string, user = "u1") => {
      const r = await fetch(base + p, {
        headers: { authorization: "yes", "x-user": user },
      });
      return { status: r.status, json: (await r.json()) as any };
    };
    return { db, get };
  }

  it("personalises the rows from the account's swipes and drops failing ones", async () => {
    const scifi = [
      item("tt1", { genres: ["Sci-Fi"] }),
      item("tt-seen", { genres: ["Sci-Fi"] }),
    ];
    const discover = fakeDiscover(
      {
        "movie:popular:Sci-Fi": [scifi],
        "movie:popular:": [[item("tt2"), item("tt-saved-elsewhere")]],
        "series:popular:": [[item("tt3", { type: "series", movie: false })]],
      },
      ["anime:trending:", "anime:popular:Comedy"],
    );
    const { db, get } = await serve(discover);
    recordTasteSwipe(db, "u1", {
      itemId: "tt9",
      type: "movie",
      vote: "yes",
      genres: ["Sci-Fi"],
    });
    recordTasteSwipe(db, "u1", {
      itemId: "tt-seen",
      type: "movie",
      vote: "seen",
      genres: ["Sci-Fi"],
    });
    const r = await get("/explore");
    expect(r.status).toBe(200);
    const body = r.json as ExploreResponse;
    expect(body.personalized).toBe(true);
    const ids = body.rows.map((row) => row.id);
    expect(ids[0]).toBe("taste:Sci-Fi");
    // Kitsu's trending list failed: only its row is gone
    expect(ids).not.toContain("trending:anime");
    expect(ids).toContain("popular:series");
    expect(body.rows[0].items!.map((i) => i.id)).toEqual(["tt1"]);
    expect(body.hero.map((h) => h.id)).not.toContain("tt-saved-elsewhere");
    expect(body.hero[0]).toMatchObject({
      background: "https://img.example.com/b.jpg",
    });

    const like = await get(
      "/explore/like/movie/tt9?genres=Sci-Fi,Space&year=2020",
    );
    expect(like.json.items.map((i: ExploreItem) => i.id)).toEqual(["tt1"]);
    expect(like.json.next).toBeNull();
    for (const bad of [
      "/explore/like/music/tt9",
      "/explore/like/movie/tt9?year=old",
      "/explore/like/movie/tt9?genres=a&genres=b",
      `/explore/like/movie/${"x".repeat(101)}`,
    ]) {
      expect((await get(bad)).status).toBe(400);
    }
    expect(
      (await get("/explore/like/anime/kitsu:1?genres=Comedy")).status,
    ).toBe(502);
    expect((await get("/explore/row/trending:anime")).status).toBe(502);
    expect((await get("/explore/row/rated?skip=abc")).status).toBe(400);
  });

  it("caches the taste for a while and answers 500 when it can't be read", async () => {
    const discover = fakeDiscover({});
    const { db, get } = await serve(discover);
    expect((await get("/explore")).status).toBe(200);
    db.exec("DROP TABLE taste_swipes");
    // The profile is cached for a few minutes: still fine
    expect((await get("/explore")).status).toBe(200);

    const broken = await serve(discover);
    broken.db.close();
    expect((await broken.get("/explore")).status).toBe(500);
    expect((await broken.get("/explore/row/rated")).status).toBe(502);
  });

  it("reads genres from the history of hosted rooms (slow lookups time out) and expires the cache", async () => {
    let t = 1_000_000;
    const discover = fakeDiscover({
      "movie:popular:": [[item("tt5", { genres: ["Horror"] }), item("tt6")]],
      "movie:popular:Horror": [[item("tt5", { genres: ["Horror"] })]],
    });
    const genresOf = vi.fn(async (_type: PickContentType, id: string) =>
      id === "tt100" ? new Promise<string[]>(() => {}) : ["Horror"],
    );
    const { db, get } = await serve(discover, genresOf, { now: () => t });
    db.prepare(
      "INSERT INTO rooms (roomId, lastUpdateTime, createdAt, hostUserId) VALUES ('/r', 1, 1, 'u1')",
    ).run();
    const addHistory = (id: string, n: number) =>
      db
        .prepare(
          `INSERT INTO history (roomId, itemKey, groupKey, kind, title, meta, url, position, duration, finished, updatedAt)
           VALUES ('/r', ?, ?, 'aiostreams', 'x', ?, 'https://aio.example.com/p', 10, 100, 1, ?)`,
        )
        .run(id, id, JSON.stringify({ type: "movie", id, title: "x" }), n);
    addHistory("tt100", 1);
    addHistory("tt7", 2);
    recordTasteSwipe(db, "u1", {
      itemId: "tt6",
      type: "movie",
      vote: "later",
      genres: [],
    });
    const body = (await get("/explore")).json as ExploreResponse;
    expect(body.rows[0].id).toBe("taste:Horror");
    // Saved for later: in the rows, not in the hero
    expect(body.hero.map((h) => h.id)).toEqual(["tt5"]);
    expect(genresOf).toHaveBeenCalledTimes(2);
    // Other accounts push it out of the (tiny) cache; time expires it too
    await get("/explore", "u2");
    await get("/explore", "u3");
    await get("/explore");
    expect(genresOf).toHaveBeenCalledTimes(4);
    t += 10 * 60 * 1000;
    await get("/explore");
    expect(genresOf).toHaveBeenCalledTimes(6);
  });

  it("shows the same top titles all day, and others on another day", async () => {
    const midnight = Date.UTC(2026, 0, 5);
    let now = midnight;
    const discover = fakeDiscover({
      "movie:popular:": [
        Array.from({ length: 40 }, (_, i) => item(`tt${1_000_000 + i * 7919}`)),
      ],
    });
    const { get } = await serve(discover, undefined, { now: () => now });
    const hero = async () =>
      ((await get("/explore")).json as ExploreResponse).hero.map((h) => h.id);
    const monday = await hero();
    now = midnight + 86_399_000;
    expect(await hero()).toEqual(monday);
    now = midnight + 86_400_000;
    expect(await hero()).not.toEqual(monday);
  });

  it("stops paging when a later page fails", async () => {
    const discover = {
      list: vi.fn(
        async (_t: string, _g: string | null, o: { skip?: number }) => {
          if (o.skip) {
            throw new AddonError("kitsu catalog", "timeout");
          }
          return [item("k1", { type: "anime" })];
        },
      ),
    } as unknown as Discover;
    const page = await rowPage(discover, rowDef("airing:anime")!, 0, new Set());
    expect(page).toMatchObject({ items: [{ id: "k1" }], next: null });
  });
});

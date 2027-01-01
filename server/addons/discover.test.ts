// Pick together's catalog lists (discover.ts) against a stubbed fetch: URLs per type/genre, normalization, caching.
import { describe, expect, it, vi } from "vitest";
import { TtlCache } from "./cache.ts";
import { CINEMETA_URL, KITSU_URL } from "./catalog.ts";
import { createDiscover, PICK_GENRES } from "./discover.ts";
import { AddonError } from "./http.ts";

function setup(body: unknown | ((url: string) => Response)) {
  const fetchFn = vi.fn(async (input: string | URL) =>
    typeof body === "function"
      ? (body as (u: string) => Response)(String(input))
      : Response.json(body),
  );
  const discover = createDiscover({
    fetchFn: fetchFn as unknown as typeof fetch,
    cache: new TtlCache({ maxEntries: 50 }),
  });
  return { discover, fetchFn };
}

describe("discover", () => {
  it("builds the catalog URL per type and genre", async () => {
    const { discover, fetchFn } = setup({ metas: [] });
    await discover.list("movie");
    await discover.list("series", "Sci-Fi");
    await discover.list("anime", "Comedy");
    // Kitsu has no "Animation" genre (anime is all animation): the unfiltered list
    await discover.list("anime", "Animation");
    // Not one of ours: unfiltered
    await discover.list("movie", "Westerns & more");
    expect(fetchFn.mock.calls.map((c) => c[0])).toEqual([
      `${CINEMETA_URL}/catalog/movie/top.json`,
      `${CINEMETA_URL}/catalog/series/top/genre=Sci-Fi.json`,
      `${KITSU_URL}/catalog/anime/kitsu-anime-popular/genre=Comedy.json`,
      `${KITSU_URL}/catalog/anime/kitsu-anime-popular.json`,
    ]);
    expect(discover.supportsGenre("anime", "Animation")).toBe(false);
    expect(discover.supportsGenre("movie", "Animation")).toBe(true);
    expect(PICK_GENRES).toContain("Comedy");
  });

  it("uses the configured base URLs", async () => {
    const fetchFn = vi.fn(async () => Response.json({ metas: [] }));
    const discover = createDiscover({
      fetchFn: fetchFn as unknown as typeof fetch,
      cache: new TtlCache({ maxEntries: 5 }),
      cinemetaUrl: "http://127.0.0.1:1/c",
      kitsuUrl: "http://127.0.0.1:1/k",
    });
    await discover.list("movie");
    await discover.list("anime");
    expect(fetchFn.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "http://127.0.0.1:1/c/catalog/movie/top.json",
      "http://127.0.0.1:1/k/catalog/anime/kitsu-anime-popular.json",
    ]);
  });

  it("normalizes items and drops invalid or duplicate ones", async () => {
    const { discover } = setup({
      metas: [
        {
          id: "tt1",
          name: " Heat ",
          releaseInfo: "1995",
          poster: "https://img.example.com/p.jpg",
          description: "x".repeat(500),
          genres: ["Crime", "Drama", "Crime", 3, ""],
          imdbRating: "8.3",
          runtime: "170 min",
          background: "https://img.example.com/b.jpg",
          logo: "javascript:alert(1)",
        },
        { id: "tt1", name: "Duplicate" },
        {
          id: "tt2",
          name: "No extras",
          year: 2001,
          genre: ["Comedy"],
          poster: "ftp://x",
          imdbRating: "",
        },
        { id: "tt3", name: "Rated zero", imdbRating: "0" },
        { id: "kitsu:1", name: "Wrong id for movies" },
        { id: "tt4" },
        null,
        "garbage",
      ],
    });
    const items = await discover.list("movie");
    expect(items).toEqual([
      {
        id: "tt1",
        type: "movie",
        name: "Heat",
        year: 1995,
        poster: "https://img.example.com/p.jpg",
        description: "x".repeat(400),
        genres: ["Crime", "Drama"],
        rating: 8.3,
        runtime: "170 min",
        movie: true,
        background: "https://img.example.com/b.jpg",
        logo: null,
      },
      {
        id: "tt2",
        type: "movie",
        name: "No extras",
        year: 2001,
        poster: null,
        description: null,
        genres: ["Comedy"],
        rating: null,
        runtime: null,
        movie: true,
        background: null,
        logo: null,
      },
      expect.objectContaining({ id: "tt3", rating: null, year: null }),
    ]);
  });

  it("pages the other lists with skip and a genre", async () => {
    const { discover, fetchFn } = setup({ metas: [] });
    await discover.list("movie", "Drama", { catalog: "rated", skip: 50 });
    await discover.list("series", null, { catalog: "rated" });
    await discover.list("anime", "Comedy", { catalog: "airing", skip: 20 });
    // Kitsu's trending list has no genre filter
    await discover.list("anime", "Comedy", { catalog: "trending" });
    await discover.list("anime", null, { catalog: "rated", skip: 9999 });
    await discover.list("movie", null, { skip: -3 });
    expect(fetchFn.mock.calls.map((c) => c[0])).toEqual([
      `${CINEMETA_URL}/catalog/movie/imdbRating/genre=Drama&skip=50.json`,
      `${CINEMETA_URL}/catalog/series/imdbRating.json`,
      `${KITSU_URL}/catalog/anime/kitsu-anime-airing/genre=Comedy&skip=20.json`,
      `${KITSU_URL}/catalog/anime/kitsu-anime-trending.json`,
      `${KITSU_URL}/catalog/anime/kitsu-anime-rating/skip=500.json`,
      `${CINEMETA_URL}/catalog/movie/top.json`,
    ]);
    // The first popular page uses Pick together's cache key
    await discover.list("movie");
    expect(fetchFn).toHaveBeenCalledTimes(6);
    expect(discover.hasCatalog("movie", "airing")).toBe(false);
    expect(discover.hasCatalog("anime", "trending")).toBe(true);
    await expect(
      discover.list("series", null, { catalog: "trending" }),
    ).rejects.toBeInstanceOf(AddonError);
  });

  it("keeps the pages of a list apart", async () => {
    const { discover, fetchFn } = setup((url: string) =>
      Response.json({
        metas: [{ id: url.includes("skip=50") ? "tt2" : "tt1", name: "A" }],
      }),
    );
    const page = async (catalog: "popular" | "rated", skip: number) =>
      (await discover.list("movie", null, { catalog, skip })).map((i) => i.id);
    for (const catalog of ["popular", "rated"] as const) {
      expect(await page(catalog, 0)).toEqual(["tt1"]);
      expect(await page(catalog, 50)).toEqual(["tt2"]);
      expect(await page(catalog, 0)).toEqual(["tt1"]);
    }
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it("reads Kitsu items: anime films and series", async () => {
    const { discover } = setup({
      metas: [
        { id: "kitsu:11", name: "Show", type: "series", genres: ["Action"] },
        { id: "kitsu:12", name: "Film", type: "movie" },
        { id: "tt5", name: "Not a kitsu id" },
      ],
    });
    const items = await discover.list("anime");
    expect(items.map((i) => [i.id, i.type, i.movie])).toEqual([
      ["kitsu:11", "anime", false],
      ["kitsu:12", "anime", true],
    ]);
  });

  it("caches each list and fails on a bad response", async () => {
    const { discover, fetchFn } = setup({ metas: [{ id: "tt1", name: "A" }] });
    await discover.list("series", "Drama");
    await discover.list("series", "Drama");
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const bad = setup({ nope: true });
    await expect(bad.discover.list("movie")).rejects.toBeInstanceOf(AddonError);
    const down = setup(() => new Response("", { status: 500 }));
    await expect(down.discover.list("anime")).rejects.toMatchObject({
      message: "kitsu catalog: http 500",
    });
  });
});

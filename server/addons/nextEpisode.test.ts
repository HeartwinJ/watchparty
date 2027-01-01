import { describe, expect, it, vi } from "vitest";
import { AddonError } from "./http.ts";
import { NotFoundError, type Episode, type Meta } from "./catalog.ts";
import {
  chooseNextStream,
  createEpisodeResolver,
  createNextEpisodeResolver,
  episodeCode,
  isEpisodeMeta,
  withDisplayName,
} from "./nextEpisode.ts";
import { createAddonServices } from "./routes.ts";
import type { StreamDTO, Tier } from "./streamParser.ts";

const dto = (
  tier: Tier,
  score: number,
  bingeGroup: string | null,
  n = score,
): StreamDTO =>
  ({
    url: `https://aio.example.com/api/v1/debrid/playback/${n}/file.mp4`,
    tier,
    score,
    bingeGroup,
  }) as StreamDTO;

describe("chooseNextStream", () => {
  it("prefers the same bingeGroup even in a worse tier", () => {
    const pick = chooseNextStream(
      [
        dto("direct", 100, "other"),
        dto("convert-heavy", 50, "same"),
        dto("convert-light", 60, "same"),
      ],
      "same",
    );
    expect(pick).toMatchObject({ tier: "convert-light", bingeGroup: "same" });
  });

  it("falls back to the best tier, then score", () => {
    const pick = chooseNextStream(
      [
        dto("convert-light", 500, "a"),
        dto("direct", 10, "b"),
        dto("direct", 30, "c"),
      ],
      "missing",
    );
    expect(pick).toMatchObject({ tier: "direct", score: 30 });
  });

  it("keeps AIOStreams order on ties", () => {
    const pick = chooseNextStream(
      [dto("direct", 10, "a", 1), dto("direct", 10, "b", 2)],
      null,
    );
    expect(pick?.bingeGroup).toBe("a");
  });

  it("never picks an unlikely stream, even in the same bingeGroup", () => {
    expect(chooseNextStream([dto("unlikely", 999, "same")], "same")).toBeNull();
    expect(
      chooseNextStream(
        [dto("unlikely", 999, "same"), dto("convert-heavy", 1, "x")],
        "same",
      ),
    ).toMatchObject({ tier: "convert-heavy" });
  });

  it("returns null for no streams", () => {
    expect(chooseNextStream([], "x")).toBeNull();
  });
});

describe("helpers", () => {
  it("episodeCode", () => {
    expect(episodeCode(1, 3)).toBe("S01E03");
    expect(episodeCode(null, 5)).toBe("E05");
    expect(episodeCode(2, null)).toBe("");
  });

  it("withDisplayName matches the client's fragment format", () => {
    expect(withDisplayName("https://x.example/a.mkv", "Show · S01E02")).toBe(
      "https://x.example/a.mkv#wp-name=Show%20%C2%B7%20S01E02",
    );
    expect(withDisplayName("https://x.example/a.mkv#t=1", "A")).toBe(
      "https://x.example/a.mkv#t=1&wp-name=A",
    );
  });

  it("isEpisodeMeta", () => {
    expect(isEpisodeMeta(current)).toBe(true);
    expect(isEpisodeMeta({ ...current, episode: null })).toBe(false);
    expect(isEpisodeMeta({ ...current, type: "movie" })).toBe(false);
    expect(isEpisodeMeta(null)).toBe(false);
  });
});

const current: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000001:1:2",
  imdbId: "tt0000001",
  season: 1,
  episode: 2,
  title: "Example Show",
  episodeTitle: "Second",
  poster: "https://images.example/p.jpg",
  bingeGroup: "aio|1080p|grp",
};

const EP3: Episode = {
  id: "tt0000001:1:3",
  season: 1,
  episode: 3,
  title: "Third",
  released: "2008-01-01T00:00:00.000Z",
  thumbnail: "https://images.example/e3.jpg",
};

const rawStream = (n: number, bingeGroup: string, desc = "🎞️ AVC\n🎧 AAC") => ({
  name: "FHD",
  description: desc,
  url: `https://aio.example.com/api/v1/debrid/playback/opaque${n}/file${n}.mp4`,
  behaviorHints: {
    filename: `Show.S01E03.1080p.WEB-DL.x264-G${n}.mp4`,
    bingeGroup,
  },
});

function resolverWith(opts: {
  next?: Episode | null | Error;
  streams?: unknown[] | Error;
}) {
  const logs: string[] = [];
  const nextEpisode = vi.fn(async () => {
    if (opts.next instanceof Error) {
      throw opts.next;
    }
    return opts.next === undefined ? EP3 : opts.next;
  });
  const rawStreams = vi.fn(async () => {
    if (opts.streams instanceof Error) {
      throw opts.streams;
    }
    return opts.streams ?? [];
  });
  const resolve = createNextEpisodeResolver({
    catalog: { nextEpisode },
    aio: { rawStreams },
    log: (m) => logs.push(m),
  });
  return { resolve, logs, nextEpisode, rawStreams };
}

describe("createNextEpisodeResolver", () => {
  it("finds the next episode and keeps the bingeGroup", async () => {
    const { resolve, rawStreams, nextEpisode } = resolverWith({
      streams: [rawStream(1, "other"), rawStream(2, "aio|1080p|grp")],
    });
    const r = await resolve(current);
    expect(nextEpisode).toHaveBeenCalledWith("series", "tt0000001:1:2");
    expect(rawStreams).toHaveBeenCalledWith("series", "tt0000001:1:3");
    expect(r).toEqual({
      kind: "found",
      thumbnail: "https://images.example/e3.jpg",
      url: "https://aio.example.com/api/v1/debrid/playback/opaque2/file2.mp4#wp-name=Example%20Show%20%C2%B7%20S01E03",
      meta: {
        ...current,
        id: "tt0000001:1:3",
        season: 1,
        episode: 3,
        episodeTitle: "Third",
        bingeGroup: "aio|1080p|grp",
      },
    });
  });

  it("keeps the release when more than 60 streams rank above it", async () => {
    const { resolve } = resolverWith({
      streams: [
        ...Array.from({ length: 65 }, (_, i) => rawStream(i, `other-${i}`)),
        // Needs converting, so every other one comes first
        rawStream(99, "aio|1080p|grp", "🎞️ HEVC\n🎧 AAC"),
      ],
    });
    expect(await resolve(current)).toMatchObject({
      kind: "found",
      url: expect.stringContaining("/opaque99/"),
      meta: { bingeGroup: "aio|1080p|grp" },
    });
  });

  it("is none for the finale / unknown ids, without a stream lookup", async () => {
    for (const next of [null, new NotFoundError()]) {
      const { resolve, rawStreams } = resolverWith({ next });
      expect(await resolve(current)).toEqual({ kind: "none" });
      expect(rawStreams).not.toHaveBeenCalled();
    }
  });

  it("is none for movies", async () => {
    const { resolve, nextEpisode } = resolverWith({});
    expect(await resolve({ ...current, type: "movie", episode: null })).toEqual(
      { kind: "none" },
    );
    expect(nextEpisode).not.toHaveBeenCalled();
  });

  it("fails without meta when the catalog lookup fails", async () => {
    const { resolve, logs } = resolverWith({
      next: new AddonError("cinemeta meta", "timeout"),
    });
    expect(await resolve(current)).toEqual({
      kind: "failed",
      meta: null,
      thumbnail: null,
    });
    expect(logs).toEqual([
      "[next-episode] lookup failed: cinemeta meta: timeout",
    ]);
  });

  it("fails with the episode's meta when no stream is playable", async () => {
    const { resolve } = resolverWith({
      streams: [rawStream(1, "x", "🎞️ VC-1\n🎧 TrueHD")],
    });
    const r = await resolve(current);
    expect(r).toMatchObject({
      kind: "failed",
      meta: { id: "tt0000001:1:3", bingeGroup: null },
    });
  });

  it("fails (and logs no URL) when AIOStreams errors", async () => {
    const { resolve, logs } = resolverWith({
      streams: new Error("https://aio.example.com/secret/manifest.json"),
    });
    const r = await resolve(current);
    expect(r.kind).toBe("failed");
    expect(logs.join("\n")).not.toContain("aio.example.com");
  });
});

describe("createEpisodeResolver", () => {
  const FUTURE: Episode = {
    ...EP3,
    id: "tt0000001:2:1",
    season: 2,
    episode: 1,
    released: new Date(Date.now() + 86_400_000).toISOString(),
  };
  function setup(
    opts: { meta?: Error; streams?: unknown[]; seasons?: string[] } = {},
  ) {
    const logs: string[] = [];
    const meta = vi.fn(async (_type: string, id: string) => {
      if (opts.meta) {
        throw opts.meta;
      }
      if (id === "kitsu:2") {
        return {
          name: "Example Anime 2",
          poster: "https://images.example/2.jpg",
          imdbId: "tt0000009",
          seasons: [{ season: 1, episodes: [{ ...EP3, id: "kitsu:2:3" }] }],
        } as unknown as Meta;
      }
      return {
        seasons: [
          { season: 1, episodes: [EP3] },
          { season: 2, episodes: [FUTURE] },
        ],
      } as unknown as Meta;
    });
    const rawStreams = vi.fn(async () => opts.streams ?? []);
    const resolve = createEpisodeResolver({
      catalog: { meta },
      animeSeasons: async () =>
        (opts.seasons ?? []).map((id) => ({
          id,
          name: id,
          year: null,
          poster: null,
        })),
      aio: { rawStreams },
      log: (m) => logs.push(m),
    });
    return { resolve, logs, meta, rawStreams };
  }

  it("finds the chosen episode's stream, same release first", async () => {
    const t = setup({
      streams: [rawStream(1, "other"), rawStream(2, "aio|1080p|grp")],
    });
    expect(await t.resolve(current, EP3.id)).toEqual({
      kind: "found",
      name: "Example Show · S01E03",
      url: "https://aio.example.com/api/v1/debrid/playback/opaque2/file2.mp4#wp-name=Example%20Show%20%C2%B7%20S01E03",
      meta: {
        ...current,
        id: EP3.id,
        episode: 3,
        episodeTitle: "Third",
      },
    });
    expect(t.meta).toHaveBeenCalledWith("series", "tt0000001");
  });

  it("only takes episodes of the current show", async () => {
    const t = setup();
    const notFound = { kind: "failed", reason: "not_found" };
    expect(await t.resolve(current, "tt0000002:1:1")).toEqual(notFound);
    expect(await t.resolve(current, "nonsense")).toEqual(notFound);
    expect(
      await t.resolve({ ...current, type: "movie", episode: null }, EP3.id),
    ).toEqual(notFound);
    expect(t.meta).not.toHaveBeenCalled();
    expect(await t.resolve(current, "tt0000001:9:9")).toEqual(notFound);
    expect(t.rawStreams).not.toHaveBeenCalled();
  });

  it("takes episodes of an anime's other seasons, under that season's name", async () => {
    const anime: VideoMeta = {
      ...current,
      type: "anime",
      id: "kitsu:1:3",
      title: "Example Anime",
    };
    const t = setup({
      streams: [rawStream(1, "aio|1080p|grp")],
      seasons: ["kitsu:1", "kitsu:2"],
    });
    expect(await t.resolve(anime, "kitsu:2:3")).toMatchObject({
      kind: "found",
      name: "Example Anime 2 · S01E03",
      meta: {
        id: "kitsu:2:3",
        title: "Example Anime 2",
        poster: "https://images.example/2.jpg",
        imdbId: "tt0000009",
      },
    });
    expect(await t.resolve(anime, "kitsu:3:1")).toEqual({
      kind: "failed",
      reason: "not_found",
    });
  });

  it("says when it hasn't aired, has no stream or can't be looked up", async () => {
    const t = setup();
    expect(await t.resolve(current, FUTURE.id)).toMatchObject({
      reason: "not_aired",
    });
    expect(await t.resolve(current, EP3.id)).toMatchObject({
      reason: "no_stream",
    });
    expect(
      await setup({ meta: new NotFoundError() }).resolve(current, EP3.id),
    ).toMatchObject({ reason: "not_found" });
    const down = setup({ meta: new AddonError("cinemeta meta", "timeout") });
    expect(await down.resolve(current, EP3.id)).toMatchObject({
      reason: "unavailable",
    });
    expect(down.logs).toEqual([
      "[episodes] lookup failed: cinemeta meta: timeout",
    ]);
  });
});

describe("createAddonServices", () => {
  it("has no next-episode resolver without AIOStreams", () => {
    const s = createAddonServices({
      manifestUrl: "",
      subtitleLangs: "en",
      fetchFn: vi.fn(),
    });
    expect(s.nextEpisode).toBeNull();
    expect(s.episode).toBeNull();
    const t = createAddonServices({
      manifestUrl: "https://aio.example.com/stremio/u/c/manifest.json",
      subtitleLangs: "en",
      fetchFn: vi.fn(),
    });
    expect(typeof t.nextEpisode).toBe("function");
    expect(typeof t.episode).toBe("function");
  });
});

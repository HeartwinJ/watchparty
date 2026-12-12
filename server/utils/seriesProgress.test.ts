import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./db.ts";
import {
  SERIES_PROGRESS_MAX_PER_USER,
  deleteSeriesProgress,
  deleteUserSeriesProgress,
  furthestEpisode,
  getSeriesProgress,
  isEpisode,
  isSeriesId,
  listSeriesProgress,
  recordSeriesProgress,
  seriesIdOf,
  seriesProgressOf,
  toProgressItem,
  type ProgressWrite,
} from "./seriesProgress.ts";

const SECRET = "eyFAKEBLOBsecretcredential";
const url = (code: string) =>
  `https://aio.example.com/api/v1/debrid/playback/${SECRET}/f.mkv#wp-name=Show%20${code}`;

const ep = (season: number | null, episode: number, id = "tt0000001") =>
  ({
    source: "aiostreams",
    type: "series",
    id: season === null ? `${id}:${episode}` : `${id}:${season}:${episode}`,
    imdbId: id.startsWith("tt") ? id : null,
    season,
    episode,
    title: "Example Show",
    episodeTitle: `Episode ${episode}`,
    poster: "https://images.example.com/p.jpg",
    bingeGroup: null,
  }) satisfies VideoMeta;

const write = (
  meta: VideoMeta,
  over: Partial<ProgressWrite> = {},
): ProgressWrite => ({
  meta,
  url: url(`S${meta.season}E${meta.episode}`),
  title: meta.title,
  poster: meta.poster,
  position: 300,
  duration: 1200,
  finished: false,
  ...over,
});

const dbs: ReturnType<typeof openDatabase>[] = [];
const newDb = () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  return db;
};
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close());
});

describe("series ids", () => {
  it("derives the series from episode metadata only", () => {
    expect(seriesIdOf(ep(2, 4))).toBe("meta:tt0000001");
    expect(seriesIdOf({ ...ep(null, 5), id: "kitsu:11:5", imdbId: null })).toBe(
      "meta:kitsu:11",
    );
    expect(seriesIdOf({ ...ep(1, 1), type: "movie" })).toBeNull();
    expect(seriesIdOf({ ...ep(1, 1), episode: null })).toBeNull();
    expect(seriesIdOf(null)).toBeNull();
    expect(seriesIdOf({ ...ep(1, 1), imdbId: null, id: "weird id" })).toBe(
      null,
    );
    expect(isEpisode(ep(1, 2))).toBe(true);
    expect(isSeriesId("meta:tt1")).toBe(true);
    expect(isSeriesId("meta:kitsu:12")).toBe(true);
    expect(isSeriesId("meta:../x")).toBe(false);
    expect(isSeriesId(5)).toBe(false);
  });

  it("finds the furthest episode, specials first and ties to the newest", () => {
    const at = (meta: VideoMeta | null, updatedAt: number) => ({
      meta,
      updatedAt,
    });
    expect(furthestEpisode([])).toBeUndefined();
    expect(
      furthestEpisode([at(ep(1, 9), 1), at(ep(2, 1), 2), at(ep(1, 10), 3)])!
        .meta,
    ).toEqual(ep(2, 1));
    expect(furthestEpisode([at(ep(0, 3), 5), at(ep(1, 1), 1)])!.meta).toEqual(
      ep(1, 1),
    );
    expect(
      furthestEpisode([at(ep(null, 3), 1), at(ep(1, 2), 9)])!.meta,
    ).toEqual(ep(null, 3));
    const newer = at(ep(1, 2), 9);
    expect(furthestEpisode([at(ep(1, 2), 1), newer, at(null, 99)])).toBe(newer);
    expect(
      furthestEpisode([at({ ...ep(1, 2), type: "movie" }, 1)]),
    ).toBeUndefined();
  });
});

describe("recordSeriesProgress", () => {
  it("keeps one row per account and series, newest write wins", () => {
    const db = newDb();
    recordSeriesProgress(db, ["alice", "bob", "alice"], write(ep(1, 2)), 10);
    recordSeriesProgress(db, ["alice"], write(ep(2, 4)), 20);
    expect(getSeriesProgress(db, "alice", "meta:tt0000001")).toMatchObject({
      season: 2,
      episode: 4,
      updatedAt: 20,
      finished: false,
    });
    expect(getSeriesProgress(db, "bob", "meta:tt0000001")).toMatchObject({
      season: 1,
      episode: 2,
    });
    // Back to an earlier episode: that's where they are now
    recordSeriesProgress(db, ["alice"], write(ep(1, 1)), 30);
    expect(listSeriesProgress(db, "alice")[0].episode).toBe(1);
    expect(listSeriesProgress(db, "carol")).toEqual([]);
  });

  it("keeps a known duration for the same episode and derives finished", () => {
    const db = newDb();
    recordSeriesProgress(db, ["a"], write(ep(1, 1)), 1);
    recordSeriesProgress(
      db,
      ["a"],
      write(ep(1, 1), { position: 1150, duration: null }),
      2,
    );
    expect(getSeriesProgress(db, "a", "meta:tt0000001")).toMatchObject({
      duration: 1200,
      finished: true,
    });
    // Another episode doesn't inherit it
    recordSeriesProgress(
      db,
      ["a"],
      write(ep(1, 2), { position: 50, duration: null }),
      3,
    );
    expect(getSeriesProgress(db, "a", "meta:tt0000001")).toMatchObject({
      duration: null,
      finished: false,
    });
    recordSeriesProgress(
      db,
      ["a"],
      write(ep(1, 2), { position: 50, duration: null, finished: true }),
      4,
    );
    expect(getSeriesProgress(db, "a", "meta:tt0000001")!.finished).toBe(true);
  });

  it("ignores non-episodes and empty rooms, and caps the rows per account", () => {
    const db = newDb();
    recordSeriesProgress(db, [], write(ep(1, 1)));
    recordSeriesProgress(db, ["a"], write({ ...ep(1, 1), type: "movie" }));
    expect(listSeriesProgress(db, "a")).toEqual([]);
    for (let i = 0; i < SERIES_PROGRESS_MAX_PER_USER + 3; i++) {
      recordSeriesProgress(db, ["a"], write(ep(1, 1, "tt" + (100 + i))), i);
    }
    expect(listSeriesProgress(db, "a", 1000)).toHaveLength(
      SERIES_PROGRESS_MAX_PER_USER,
    );
    expect(getSeriesProgress(db, "a", "meta:tt100")).toBeUndefined();
  });

  it("lists, looks up for several accounts, deletes and never exposes the URL", () => {
    const db = newDb();
    recordSeriesProgress(db, ["a", "b"], write(ep(1, 3)), 5);
    expect(
      seriesProgressOf(db, ["a", "b", "c", "a"], "meta:tt0000001"),
    ).toHaveLength(2);
    const entry = listSeriesProgress(db, "a")[0];
    expect(entry.url).toContain(SECRET);
    const item = toProgressItem(entry, {
      season: 1,
      episode: 4,
      title: "Next",
    });
    expect(item).toEqual({
      seriesId: "meta:tt0000001",
      title: "Example Show",
      poster: "https://images.example.com/p.jpg",
      season: 1,
      episode: 3,
      episodeTitle: "Episode 3",
      position: 300,
      duration: 1200,
      finished: false,
      updatedAt: 5,
      next: { season: 1, episode: 4, title: "Next" },
    });
    expect(JSON.stringify(item)).not.toContain(SECRET);
    expect(deleteSeriesProgress(db, "a", "meta:tt0000001")).toBe(true);
    expect(deleteSeriesProgress(db, "a", "meta:tt0000001")).toBe(false);
    deleteUserSeriesProgress(db, "b");
    expect(listSeriesProgress(db, "b")).toEqual([]);
  });

  it("skips rows whose metadata can't be read", () => {
    const db = newDb();
    recordSeriesProgress(db, ["a"], write(ep(1, 3)), 5);
    db.prepare("UPDATE series_progress SET meta = '{'").run();
    expect(listSeriesProgress(db, "a")).toEqual([]);
    expect(getSeriesProgress(db, "a", "meta:tt0000001")).toBeUndefined();
  });
});

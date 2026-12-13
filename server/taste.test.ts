// Pick together taste (taste.ts): stored swipes (capped, per account), what an account watched in the rooms it
// hosts, and the genre profile built from both.
import { afterEach, describe, expect, it, vi } from "vitest";
import { insertRoom, openDatabase } from "./utils/db.ts";
import { describeHistoryItem, upsertHistory } from "./utils/history.ts";
import {
  buildTasteProfile,
  deleteTasteSwipes,
  listTasteSwipes,
  recordTasteSwipe,
  TASTE_SWIPES_MAX,
  tasteFromSignals,
  watchedTitles,
} from "./taste.ts";

const dbs: ReturnType<typeof openDatabase>[] = [];
const newDb = () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  return db;
};
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close());
});

const meta = (id: string, over: Partial<VideoMeta> = {}): VideoMeta => ({
  source: "aiostreams",
  type: "movie",
  id,
  imdbId: null,
  season: null,
  episode: null,
  title: `Title ${id}`,
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
  ...over,
});

function watch(
  db: ReturnType<typeof openDatabase>,
  roomId: string,
  m: VideoMeta | null,
  finished: boolean,
  at: number,
  url = `https://example.com/${m?.id ?? "x"}.mp4`,
) {
  upsertHistory(
    db,
    {
      ...describeHistoryItem(url, m)!,
      roomId,
      url,
      meta: m,
      position: 100,
      duration: null,
      finished,
    },
    at,
  );
}

describe("taste swipes", () => {
  it("keeps one row per title, the newest vote, and the newest 500 per account", () => {
    const db = newDb();
    recordTasteSwipe(
      db,
      "u1",
      { itemId: "tt1", type: "movie", vote: "no", genres: ["Drama"] },
      1,
    );
    recordTasteSwipe(
      db,
      "u1",
      { itemId: "tt1", type: "movie", vote: "yes", genres: ["Drama", "War"] },
      2,
    );
    recordTasteSwipe(
      db,
      "u2",
      { itemId: "tt1", type: "movie", vote: "seen", genres: [] },
      3,
    );
    expect(listTasteSwipes(db, "u1")).toEqual([
      { itemId: "tt1", type: "movie", vote: "yes", genres: ["Drama", "War"] },
    ]);
    for (let i = 0; i < TASTE_SWIPES_MAX + 5; i++) {
      recordTasteSwipe(
        db,
        "u1",
        { itemId: `tt${100 + i}`, type: "series", vote: "no", genres: [] },
        10 + i,
      );
    }
    const list = listTasteSwipes(db, "u1");
    expect(list).toHaveLength(TASTE_SWIPES_MAX);
    expect(list[0].itemId).toBe(`tt${100 + TASTE_SWIPES_MAX + 4}`);
    expect(list.some((s) => s.itemId === "tt1")).toBe(false);
    expect(listTasteSwipes(db, "u2")).toHaveLength(1);
    deleteTasteSwipes(db, "u1");
    expect(listTasteSwipes(db, "u1")).toEqual([]);
    expect(listTasteSwipes(db, "u2")).toHaveLength(1);
  });

  it("survives a damaged genres column", () => {
    const db = newDb();
    db.prepare(
      "INSERT INTO taste_swipes (userId, itemId, type, vote, genres, at) VALUES ('u', 'tt1', 'movie', 'yes', ?, 1)",
    ).run("not json");
    db.prepare(
      "INSERT INTO taste_swipes (userId, itemId, type, vote, genres, at) VALUES ('u', 'tt2', 'movie', 'yes', ?, 2)",
    ).run('{"a":1}');
    db.prepare(
      "INSERT INTO taste_swipes (userId, itemId, type, vote, genres, at) VALUES ('u', 'tt3', 'movie', 'yes', ?, 3)",
    ).run('["Drama", 5]');
    expect(listTasteSwipes(db, "u").map((s) => s.genres)).toEqual([
      ["Drama"],
      [],
      [],
    ]);
  });
});

describe("watched titles", () => {
  it("only reads the history of rooms the account hosts, newest per title", () => {
    const db = newDb();
    insertRoom(db, "/mine", 1, "u1");
    insertRoom(db, "/theirs", 1, "u2");
    watch(db, "/mine", meta("tt1"), true, 10);
    watch(
      db,
      "/mine",
      meta("tt2:1:1", { type: "series", episode: 1, season: 1 }),
      true,
      20,
    );
    watch(
      db,
      "/mine",
      meta("tt2:1:2", { type: "series", episode: 2, season: 1 }),
      false,
      30,
    );
    watch(
      db,
      "/mine",
      meta("kitsu:5:3", { type: "anime", episode: 3 }),
      false,
      40,
    );
    watch(db, "/mine", meta("bad id"), true, 50);
    watch(db, "/mine", null, true, 60, "https://example.com/plain.mp4");
    watch(db, "/theirs", meta("tt9"), true, 70);
    db.prepare(
      "UPDATE history SET meta = 'broken' WHERE itemKey LIKE '%tt1%'",
    ).run();
    watch(db, "/mine", meta("tt3"), true, 5);
    expect(watchedTitles(db, "u1")).toEqual([
      { type: "anime", id: "kitsu:5", finishedMovie: false, weight: 0.5 },
      { type: "series", id: "tt2", finishedMovie: false, weight: 0.5 },
      { type: "movie", id: "tt3", finishedMovie: true, weight: 1 },
    ]);
    expect(watchedTitles(db, "nobody")).toEqual([]);
  });
});

describe("profile", () => {
  it("normalizes genre weights by the strongest", () => {
    expect(tasteFromSignals([])).toEqual({});
    expect(tasteFromSignals([{ genres: ["Drama"], weight: 0 }])).toEqual({});
    expect(
      tasteFromSignals([
        { genres: ["Drama", "Comedy"], weight: 1 },
        { genres: ["Drama"], weight: 1 },
        { genres: ["Horror"], weight: -0.7 },
      ]),
    ).toEqual({ drama: 1, comedy: 0.5, horror: -0.35 });
  });

  it("builds from history (via the catalog) and swipes, and leaves out what they've seen", async () => {
    const db = newDb();
    insertRoom(db, "/mine", 1, "u1");
    watch(db, "/mine", meta("tt1"), true, 10);
    watch(
      db,
      "/mine",
      meta("tt2:1:1", { type: "series", episode: 1, season: 1 }),
      true,
      20,
    );
    watch(db, "/mine", meta("tt3"), false, 30);
    recordTasteSwipe(db, "u1", {
      itemId: "tt7",
      type: "movie",
      vote: "seen",
      genres: ["Drama"],
    });
    recordTasteSwipe(db, "u1", {
      itemId: "tt8",
      type: "movie",
      vote: "no",
      genres: ["Horror"],
    });
    const genresOf = vi.fn(async (_type: PickContentType, id: string) => {
      if (id === "tt3") {
        throw new Error("upstream down");
      }
      return id === "tt1" ? ["Drama", "Comedy"] : ["Comedy"];
    });
    const profile = await buildTasteProfile(db, "u1", genresOf);
    expect(genresOf.mock.calls).toEqual([
      ["movie", "tt3"],
      ["series", "tt2"],
      ["movie", "tt1"],
    ]);
    // comedy 2, drama 1 + 0.5 (seen), horror −0.7
    expect(profile.genres).toEqual({ comedy: 1, drama: 0.75, horror: -0.35 });
    expect([...profile.exclude].sort()).toEqual(["tt1", "tt7"]);

    const empty = await buildTasteProfile(db, "nobody", genresOf);
    expect(empty).toEqual({ genres: {}, exclude: new Set() });
  });

  it("a Watch later swipe is interest (+0.5) and doesn't count as seen", async () => {
    const db = newDb();
    recordTasteSwipe(db, "u1", {
      itemId: "tt1",
      type: "movie",
      vote: "yes",
      genres: ["Comedy"],
    });
    recordTasteSwipe(db, "u1", {
      itemId: "tt2",
      type: "movie",
      vote: "later",
      genres: ["Thriller"],
    });
    const profile = await buildTasteProfile(db, "u1", async () => []);
    expect(profile.genres).toEqual({ comedy: 1, thriller: 0.5 });
    expect(profile.exclude.size).toBe(0);
  });
});

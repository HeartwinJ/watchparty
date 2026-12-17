import { describe, expect, it } from "vitest";
import type { Episode } from "../../api/addons";
import {
  episodeState,
  initialSeason,
  moreLikeThisRow,
  nextEpisode,
  orderedEpisodes,
  progressFor,
  shortEpisode,
} from "./titleDetail";

const ep = (season: number, episode: number): Episode => ({
  id: `tt1:${season}:${episode}`,
  season,
  episode,
  title: null,
  released: null,
  thumbnail: null,
});
const meta = {
  seasons: [
    { season: 2, episodes: [ep(2, 2), ep(2, 1)] },
    { season: 0, episodes: [ep(0, 1)] },
    { season: 1, episodes: [ep(1, 1), ep(1, 2)] },
  ],
};
const progress = (
  over: Partial<SeriesProgressItem> = {},
): SeriesProgressItem => ({
  seriesId: "meta:tt1",
  title: "Show",
  poster: null,
  season: 1,
  episode: 2,
  episodeTitle: null,
  position: 100,
  duration: 2000,
  finished: false,
  updatedAt: 1,
  next: null,
  ...over,
});

describe("the detail modal's series logic", () => {
  it("finds the account's progress by base id", () => {
    const p = progress();
    expect(progressFor([p], "tt1")).toBe(p);
    expect(progressFor([p], "tt2")).toBeNull();
  });

  it("orders episodes with specials last", () => {
    expect(orderedEpisodes(meta).map(shortEpisode)).toEqual([
      "S1 E1",
      "S1 E2",
      "S2 E1",
      "S2 E2",
      "S0 E1",
    ]);
  });

  it("marks episodes watched, current or not yet", () => {
    const all = orderedEpisodes(meta);
    const states = (p: SeriesProgressItem | null) =>
      all.map((e) => episodeState(all, e, p));
    expect(states(null)).toEqual(Array(5).fill("unwatched"));
    expect(states(progress())).toEqual([
      "watched",
      "current",
      "unwatched",
      "unwatched",
      "unwatched",
    ]);
    expect(states(progress({ finished: true }))[1]).toBe("watched");
    expect(states(progress({ season: 9 }))).toEqual(Array(5).fill("unwatched"));
    // Kitsu progress has no season
    expect(states(progress({ season: null, episode: 1 }))[0]).toBe("current");
  });

  it("knows what Watch plays", () => {
    expect(nextEpisode(meta, null)).toEqual({
      episode: ep(1, 1),
      resume: false,
    });
    expect(nextEpisode(meta, progress())).toEqual({
      episode: ep(1, 2),
      resume: true,
    });
    expect(nextEpisode(meta, progress({ finished: true }))).toEqual({
      episode: ep(2, 1),
      resume: false,
    });
    expect(
      nextEpisode(meta, progress({ season: 2, finished: true })),
    ).toBeNull();
    expect(nextEpisode(meta, progress({ season: 7 }))!.episode).toEqual(
      ep(1, 1),
    );
    expect(nextEpisode({ seasons: [] }, null)).toBeNull();
  });

  it("opens on the right season", () => {
    expect(initialSeason(meta, ep(2, 1))).toBe(2);
    expect(initialSeason(meta, null)).toBe(2);
    expect(
      initialSeason({ seasons: [{ season: 0, episodes: [] }] }, null),
    ).toBe(0);
    expect(initialSeason({ seasons: [] }, null)).toBeNull();
  });

  it("finds a More like this row", () => {
    expect(moreLikeThisRow("anime", ["Isekai", "Comedy"])).toBe(
      "like:anime:Comedy",
    );
    expect(moreLikeThisRow("movie", ["Isekai"])).toBeNull();
  });
});

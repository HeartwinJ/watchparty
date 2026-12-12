import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serverPath } from "./api";
import {
  continueCards,
  continueWatching,
  deleteSeriesProgress,
  episodeLabel,
  fetchSeriesProgress,
  resumeSeries,
  SeriesResumeError,
  deleteHistoryItem,
  fetchHistory,
  resumeHistoryItem,
  formatTimeLeft,
  historyProgress,
  type HistoryItem,
} from "./history";

const item = (over: Partial<HistoryItem>): HistoryItem => ({
  id: 1,
  roomId: "/room",
  kind: "aiostreams",
  title: "Show",
  subtitle: null,
  poster: null,
  position: 600,
  duration: 3000,
  updatedAt: 1,
  finished: false,
  group: "g1",
  ...over,
});

const series = (over: Partial<SeriesProgressItem>): SeriesProgressItem => ({
  seriesId: "meta:tt1",
  title: "Show",
  poster: null,
  season: 2,
  episode: 4,
  episodeTitle: "Fourth",
  position: 600,
  duration: 1320,
  finished: false,
  updatedAt: 5,
  next: null,
  ...over,
});

describe("continueCards", () => {
  it("shows one card per show from the series progress, and room entries for the rest", () => {
    const cards = continueCards(
      [
        // Another episode of the same show in a hosted room: the progress wins
        item({ id: 1, group: "meta:tt1", updatedAt: 9 }),
        item({ id: 2, group: "g2", title: "Movie", updatedAt: 3 }),
      ],
      [
        series({}),
        series({
          seriesId: "meta:tt2",
          title: "Other",
          finished: true,
          updatedAt: 8,
          next: { season: 3, episode: 1, title: "Premiere" },
        }),
        // Finished, no next episode known: nothing to continue
        series({ seriesId: "meta:tt3", finished: true, updatedAt: 7 }),
      ],
    );
    expect(
      cards.map((c) => [c.key, c.title, c.subtitle, c.left, c.progress]),
    ).toEqual([
      ["s:meta:tt2", "Other", "S03E01 · Premiere", "Next episode", null],
      ["s:meta:tt1", "Show", "S02E04 · Fourth", "12 min left", 600 / 1320],
      ["h:2", "Movie", null, "40 min left", 0.2],
    ]);
  });

  it("labels episodes without a season and caps the row", () => {
    expect(episodeLabel(null, 5)).toBe("E05");
    const cards = continueCards(
      [],
      [
        series({ season: null, episode: 5, episodeTitle: null }),
        series({ seriesId: "meta:tt9" }),
      ],
      1,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].subtitle).toBe("E05");
  });
});

describe("continueWatching", () => {
  it("keeps the newest entry per title and drops finished ones", () => {
    const items = [
      item({ id: 1, group: "show", updatedAt: 10, subtitle: "S01E01" }),
      item({ id: 2, group: "show", updatedAt: 30, subtitle: "S01E02" }),
      item({ id: 3, group: "movie", updatedAt: 20 }),
      item({ id: 4, group: "done", updatedAt: 40, finished: true }),
      item({ id: 5, group: "done", updatedAt: 5 }),
    ];
    expect(continueWatching(items).map((i) => i.id)).toEqual([2, 3]);
  });

  it("caps the row", () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      item({ id: i + 1, group: "g" + i, updatedAt: i }),
    );
    expect(continueWatching(many, 5)).toHaveLength(5);
  });
});

describe("progress and time left", () => {
  it("formats the remaining time", () => {
    expect(formatTimeLeft(item({ position: 600, duration: 3000 }))).toBe(
      "40 min left",
    );
    expect(formatTimeLeft(item({ position: 0, duration: 5400 }))).toBe(
      "1 h 30 min left",
    );
    expect(formatTimeLeft(item({ position: 0, duration: 7200 }))).toBe(
      "2 h left",
    );
    expect(formatTimeLeft(item({ position: 2990, duration: 3000 }))).toBe(
      "<1 min left",
    );
    expect(formatTimeLeft(item({ position: 754, duration: null }))).toBe(
      "At 12:34",
    );
    expect(formatTimeLeft(item({ position: 3723, duration: null }))).toBe(
      "At 1:02:03",
    );
  });

  it("computes progress", () => {
    expect(historyProgress(item({ position: 750, duration: 3000 }))).toBe(0.25);
    expect(historyProgress(item({ duration: null }))).toBeNull();
    expect(historyProgress(item({ position: 5000, duration: 3000 }))).toBe(1);
  });
});

describe("history API", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("fetches the history with a limit", async () => {
    fetchMock.mockResolvedValueOnce(json([item({ id: 7 })]));
    const ctrl = new AbortController();
    const items = await fetchHistory(20, ctrl.signal);
    expect(items.map((i) => i.id)).toEqual([7]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${serverPath}/history?limit=20`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      signal: ctrl.signal,
      credentials: "include",
    });
  });

  it("treats a non-array body as empty and throws on errors", async () => {
    fetchMock.mockResolvedValueOnce(json({ nope: true }));
    await expect(fetchHistory()).resolves.toEqual([]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${serverPath}/history?limit=50`);
    fetchMock.mockResolvedValueOnce(json({}, 500));
    await expect(fetchHistory()).rejects.toThrow("history 500");
  });

  it("deletes an entry; an already deleted one is fine", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteHistoryItem(3);
    expect(fetchMock.mock.calls[0]).toEqual([
      `${serverPath}/history/3`,
      expect.objectContaining({ method: "DELETE" }),
    ]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(deleteHistoryItem(3)).resolves.toBeUndefined();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(deleteHistoryItem(3)).rejects.toThrow("history delete 403");
  });

  it("resumes in a new room and goes there", async () => {
    window.history.replaceState(null, "", "/");
    fetchMock.mockResolvedValueOnce(json({ roomId: "calm-otter" }));
    await expect(resumeHistoryItem(5)).resolves.toBe("calm-otter");
    expect(fetchMock.mock.calls[0]).toEqual([
      `${serverPath}/history/5/resume`,
      expect.objectContaining({ method: "POST" }),
    ]);
    expect(window.location.pathname).toBe("/watch/calm-otter");
    fetchMock.mockResolvedValueOnce(json({}, 404));
    await expect(resumeHistoryItem(5)).rejects.toThrow("history resume 404");
  });

  it("fetches, removes and resumes series progress", async () => {
    window.history.replaceState(null, "", "/");
    fetchMock.mockResolvedValueOnce(json([series({})]));
    expect(await fetchSeriesProgress()).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${serverPath}/history/series`);
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(fetchSeriesProgress()).resolves.toEqual([]);
    fetchMock.mockResolvedValueOnce(json({}, 500));
    await expect(fetchSeriesProgress()).rejects.toThrow("series 500");

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await deleteSeriesProgress("meta:tt1");
    expect(fetchMock.mock.calls.at(-1)).toEqual([
      `${serverPath}/history/series/meta%3Att1`,
      expect.objectContaining({ method: "DELETE" }),
    ]);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(deleteSeriesProgress("meta:tt1")).rejects.toThrow(
      "series delete 500",
    );

    fetchMock.mockResolvedValueOnce(json({ roomId: "calm-otter" }));
    await expect(resumeSeries("meta:tt1")).resolves.toBe("calm-otter");
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      `${serverPath}/history/series/meta%3Att1/resume`,
    );
    expect(window.location.pathname).toBe("/watch/calm-otter");
    for (const [error, text] of [
      ["aiostreams_not_configured", "isn't set up"],
      ["no_stream", "Couldn't find a stream"],
      ["no_next_episode", "no next episode"],
      ["weird", "Try again"],
    ]) {
      fetchMock.mockResolvedValueOnce(json({ error }, 502));
      const e = await resumeSeries("meta:tt1").catch((x) => x);
      expect(e).toBeInstanceOf(SeriesResumeError);
      expect(e.message).toContain(text);
    }
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    await expect(resumeSeries("meta:tt1")).rejects.toThrow("Try again");
  });
});

// The Watch later list's pure parts (watchlist.ts): command parsing, stored-data validation and the list itself.
import { describe, expect, it } from "vitest";
import {
  cleanPoster,
  cleanTitle,
  isAddonPlaybackUrl,
  linkKind,
  normalizeWatchlist,
  parseLinkUrl,
  parseWatchlistCommand,
  publicItem,
  Watchlist,
  WATCHLIST_LIMITS,
  youTubeThumbnail,
} from "./watchlist.ts";

const title = {
  type: "movie",
  catalogId: "tt0111161",
  title: "  The Film ",
  year: 1994,
  poster: "https://img.example.com/p.jpg",
};
const by = { id: "c1", name: "Alex" };

describe("parseWatchlistCommand", () => {
  it("accepts titles and cleans them", () => {
    expect(parseWatchlistCommand({ action: "add", item: title })).toEqual({
      action: "add",
      item: { ...title, title: "The Film" },
    });
    // Kitsu ids are always anime; bad years/posters are dropped
    expect(
      parseWatchlistCommand({
        action: "add",
        item: {
          type: "series",
          catalogId: "kitsu:11",
          title: "Show‮",
          year: 3.5,
          poster: "http://insecure.example.com/p.jpg",
        },
      }),
    ).toEqual({
      action: "add",
      item: {
        type: "anime",
        catalogId: "kitsu:11",
        title: "Show",
        year: null,
        poster: null,
      },
    });
  });

  it("refuses bad titles", () => {
    for (const item of [
      null,
      "x",
      { ...title, type: "game" },
      { ...title, catalogId: "tt1:1:2" },
      { ...title, catalogId: "https://evil" },
      { ...title, title: "  \u0000 " },
      { ...title, title: 5 },
    ]) {
      expect(parseWatchlistCommand({ action: "add", item })).toBeNull();
    }
  });

  it("accepts links (canonical YouTube) with an optional name", () => {
    expect(
      parseWatchlistCommand({
        action: "addLink",
        url: " https://youtu.be/dQw4w9WgXcQ ",
      }),
    ).toEqual({
      action: "addLink",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
    expect(
      parseWatchlistCommand({
        action: "addLink",
        url: "https://example.com/a.mp4",
        name: "A film",
      }),
    ).toEqual({
      action: "addLink",
      url: "https://example.com/a.mp4",
      name: "A film",
    });
  });

  it("refuses bad links and addon playback URLs", () => {
    for (const url of [
      "",
      "javascript:alert(1)",
      "ftp://example.com/a.mp4",
      "not a url",
      "https://example.com/" + "a".repeat(WATCHLIST_LIMITS.urlMax),
      "https://aio.example.com/api/v1/debrid/playback/abc/file.mkv",
      "https://example.com/a.mkv#wp-name=Film",
      42,
    ]) {
      expect(parseWatchlistCommand({ action: "addLink", url })).toBeNull();
    }
  });

  it("checks ids and indexes", () => {
    expect(parseWatchlistCommand({ action: "remove", id: "abc_-1" })).toEqual({
      action: "remove",
      id: "abc_-1",
    });
    for (const action of ["play", "queue", "open"]) {
      expect(parseWatchlistCommand({ action, id: "x" })).toEqual({
        action,
        id: "x",
      });
    }
    expect(
      parseWatchlistCommand({ action: "move", id: "x", toIndex: 2 }),
    ).toEqual({ action: "move", id: "x", toIndex: 2 });
    for (const raw of [
      null,
      "remove",
      { action: "remove" },
      { action: "remove", id: "../x" },
      { action: "remove", id: "x".repeat(33) },
      { action: "move", id: "x", toIndex: -1 },
      { action: "move", id: "x", toIndex: 1.5 },
      { action: "move", id: "x", toIndex: WATCHLIST_LIMITS.max },
      { action: "move", id: "x" },
      { action: "nope", id: "x" },
    ]) {
      expect(parseWatchlistCommand(raw)).toBeNull();
    }
  });
});

describe("helpers", () => {
  it("cleans titles and posters", () => {
    expect(cleanTitle("a".repeat(500))).toHaveLength(WATCHLIST_LIMITS.titleMax);
    expect(cleanTitle(" \t ")).toBeNull();
    expect(cleanPoster("https://x.example.com/a b.jpg")).toBeNull();
    expect(cleanPoster("https://[bad")).toBeNull();
    expect(cleanPoster("https://x.example.com/" + "a".repeat(2000))).toBeNull();
  });

  it("tells links apart", () => {
    expect(
      isAddonPlaybackUrl("https://x.example.com/a.mp4#t=1&wp-name=A"),
    ).toBe(true);
    expect(isAddonPlaybackUrl("https://x.example.com/playback/a.mp4")).toBe(
      false,
    );
    expect(parseLinkUrl("https://x.example.com/a.mp4")).toBe(
      "https://x.example.com/a.mp4",
    );
    const yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    expect(linkKind(yt)).toBe("youtube");
    expect(linkKind("https://x.example.com/a.mp4")).toBe("link");
    expect(youTubeThumbnail(yt)).toBe(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg",
    );
    expect(youTubeThumbnail("https://x.example.com/a.mp4")).toBeNull();
  });
});

describe("Watchlist", () => {
  it("adds titles and links once, never shows URLs, and stops at the limit", () => {
    const w = new Watchlist();
    const a = w.addTitle(
      { type: "movie", catalogId: "tt1", title: "One" },
      by,
      5,
    );
    expect(a.result).toBe("added");
    expect(a.item).toMatchObject({
      kind: "title",
      catalogId: "tt1",
      year: null,
      poster: null,
      addedBy: by,
      addedAt: 5,
    });
    expect(
      w.addTitle({ type: "movie", catalogId: "tt1", title: "Again" }, by, 6),
    ).toEqual({ result: "duplicate", item: null });
    const link = w.addLink("https://example.com/a.mp4", "a.mp4", null, by, 7);
    expect(link.item).toMatchObject({
      kind: "link",
      type: null,
      url: "https://example.com/a.mp4",
    });
    expect(
      w.addLink("https://example.com/a.mp4", "a.mp4", null, by, 8).result,
    ).toBe("duplicate");
    expect(JSON.stringify(w.snapshot())).not.toContain("example.com");
    expect(publicItem(link.item!)).not.toHaveProperty("url");
    for (let i = w.items.length; i < WATCHLIST_LIMITS.max; i++) {
      w.addTitle(
        { type: "movie", catalogId: `tt${100 + i}`, title: "X" },
        by,
        9,
      );
    }
    expect(w.items).toHaveLength(WATCHLIST_LIMITS.max);
    expect(
      w.addTitle({ type: "movie", catalogId: "tt99999", title: "X" }, by, 9),
    ).toEqual({ result: "full", item: null });
    expect(
      w.addLink("https://example.com/b.mp4", "b", null, by, 9).result,
    ).toBe("full");
  });

  it("removes and moves by id", () => {
    const w = new Watchlist();
    const ids = ["tt1", "tt2", "tt3"].map(
      (catalogId) =>
        w.addTitle({ type: "movie", catalogId, title: catalogId }, by, 1).item!
          .id,
    );
    expect(w.move(ids[0], 99)).toBe(true);
    expect(w.items.map((i) => i.catalogId)).toEqual(["tt2", "tt3", "tt1"]);
    expect(w.move(ids[1], 0)).toBe(false);
    expect(w.move("nope", 0)).toBe(false);
    expect(w.get(ids[2])?.catalogId).toBe("tt3");
    expect(w.remove(ids[2])?.catalogId).toBe("tt3");
    expect(w.remove(ids[2])).toBeNull();
    expect(w.items).toHaveLength(2);
  });
});

describe("normalizeWatchlist", () => {
  const stored = {
    id: "a1",
    kind: "title",
    type: "series",
    catalogId: "tt5",
    title: "Show",
    year: 2010,
    poster: null,
    addedBy: { id: "c1", name: "Alex" },
    addedAt: 10,
  };
  it("keeps valid items and drops damaged ones", () => {
    const link = {
      ...stored,
      id: "a2",
      kind: "link",
      type: null,
      catalogId: null,
      url: "https://youtu.be/dQw4w9WgXcQ",
      addedBy: { id: "c2" },
    };
    expect(normalizeWatchlist(undefined)).toEqual([]);
    expect(normalizeWatchlist("x")).toEqual([]);
    expect(
      normalizeWatchlist([
        stored,
        { ...stored }, // duplicate id
        link,
        null,
        { ...stored, id: "b", kind: "title", type: "x" },
        { ...stored, id: "c", addedBy: null },
        { ...stored, id: "d", addedBy: { id: "" } },
        { ...stored, id: "e", addedAt: "x" },
        {
          ...link,
          id: "f",
          url: "https://aio.example.com/api/v1/x/playback/y",
        },
        { ...link, id: "g", kind: "other" },
        { ...stored, id: "h", title: "" },
      ]),
    ).toEqual([
      stored,
      {
        ...link,
        kind: "youtube",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      },
    ]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: WATCHLIST_LIMITS.max + 5 }, (_, i) => ({
      ...stored,
      id: `i${i}`,
    }));
    expect(normalizeWatchlist(many)).toHaveLength(WATCHLIST_LIMITS.max);
  });
});

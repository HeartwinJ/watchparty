// Watch later's pure parts (watchlist.ts): command parsing and validation of old room lists (the migration).
import { describe, expect, it } from "vitest";
import {
  cleanPoster,
  cleanTitle,
  isAddonPlaybackUrl,
  linkKind,
  normalizeWatchlist,
  parseLinkUrl,
  parseWatchlistCommand,
  isWatchlistId,
  publicItem,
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
    expect(parseWatchlistCommand({ action: "list", id: "x" })).toEqual({
      action: "list",
    });
    expect(isWatchlistId("abc_-1")).toBe(true);
    expect(isWatchlistId("../x")).toBe(false);
    expect(isWatchlistId(1)).toBe(false);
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
  // Old room lists had who added each item: it isn't kept
  const clean = ({ addedBy: _by, ...rest }: Record<string, unknown>) => rest;
  it("keeps valid items and drops damaged ones", () => {
    const link = {
      ...stored,
      id: "a2",
      kind: "link",
      type: null,
      catalogId: null,
      url: "https://youtu.be/dQw4w9WgXcQ",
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
      clean(stored),
      {
        ...clean(link),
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

  it("never shows a link's URL in the public item", () => {
    const [item] = normalizeWatchlist([
      {
        ...stored,
        kind: "link",
        type: null,
        catalogId: null,
        url: "https://example.com/a.mp4",
      },
    ]);
    expect(item.url).toBe("https://example.com/a.mp4");
    expect(publicItem(item)).not.toHaveProperty("url");
  });
});

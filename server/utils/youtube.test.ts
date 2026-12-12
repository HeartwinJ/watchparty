import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchYoutubeVideo,
  getVideoDuration,
  getYoutubeVideoID,
  isYouTube,
  parseYoutubeQuery,
  searchYoutube,
  setYoutubeClient,
  youtubePlaylist,
  clearPlaylistCache,
  expandYouTubeLink,
  fetchYouTubePlaylist,
} from "./youtube.ts";
import { lockup, playlistPageHtml, vid } from "../test/youtubePage.ts";

function mockFetch(body: unknown, status = 200) {
  const fn = vi.fn(
    async (_url: URL | string) =>
      new Response(JSON.stringify(body), { status }),
  );
  setYoutubeClient({ fetchFn: fn as unknown as typeof fetch, apiKey: "KEY" });
  return fn;
}

const snippet = (title: string) => ({
  title,
  channelTitle: "Chan",
  thumbnails: { default: { url: `https://i.ytimg.com/${title}.jpg` } },
});

describe("youtube client", () => {
  afterEach(() => {
    setYoutubeClient({ apiKey: "" });
  });

  it("returns nothing without an API key", async () => {
    const fn = vi.fn();
    setYoutubeClient({ fetchFn: fn as unknown as typeof fetch, apiKey: "" });
    expect(await searchYoutube("cats")).toEqual([]);
    expect(await fetchYoutubeVideo("abc")).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });

  it("maps search results", async () => {
    const fn = mockFetch({
      items: [{ id: { videoId: "vid1" }, snippet: snippet("One") }],
    });
    expect(await searchYoutube("cats & dogs")).toEqual([
      {
        channel: "Chan",
        url: "https://www.youtube.com/watch?v=vid1",
        name: "One",
        img: "https://i.ytimg.com/One.jpg",
        duration: 0,
        type: "youtube",
      },
    ]);
    const url = new URL(String(fn.mock.calls[0][0]));
    expect(url.pathname).toBe("/youtube/v3/search");
    expect(url.searchParams.get("q")).toBe("cats & dogs");
    expect(url.searchParams.get("type")).toBe("video");
    expect(url.searchParams.get("part")).toBe("snippet");
    expect(url.searchParams.get("key")).toBe("KEY");
  });

  it("maps video details with duration", async () => {
    const fn = mockFetch({
      items: [
        {
          id: "vid2",
          snippet: snippet("Two"),
          contentDetails: { duration: "PT1H2M3S" },
        },
      ],
    });
    expect(await fetchYoutubeVideo("vid2")).toEqual({
      url: "https://www.youtube.com/watch?v=vid2",
      name: "Two",
      img: "https://i.ytimg.com/Two.jpg",
      channel: "Chan",
      duration: 3723,
      type: "youtube",
    });
    const url = new URL(String(fn.mock.calls[0][0]));
    expect(url.pathname).toBe("/youtube/v3/videos");
    expect(url.searchParams.get("id")).toBe("vid2");
    expect(url.searchParams.get("part")).toBe("snippet,contentDetails");
  });

  it("returns null for an unknown video", async () => {
    mockFetch({ items: [] });
    expect(await fetchYoutubeVideo("nope")).toBeNull();
  });

  it("maps playlist items", async () => {
    const fn = mockFetch({
      items: [
        { snippet: { ...snippet("Three"), resourceId: { videoId: "v3" } } },
      ],
    });
    expect(await youtubePlaylist("PL123")).toEqual([
      {
        url: "https://www.youtube.com/watch?v=v3",
        name: "Three",
        img: "https://i.ytimg.com/Three.jpg",
        channel: "Chan",
        duration: 0,
        type: "youtube",
      },
    ]);
    const url = new URL(String(fn.mock.calls[0][0]));
    expect(url.pathname).toBe("/youtube/v3/playlistItems");
    expect(url.searchParams.get("playlistId")).toBe("PL123");
  });

  it("throws on API errors without leaking the key", async () => {
    mockFetch({ error: {} }, 403);
    await expect(searchYoutube("x")).rejects.toThrow(/403/);
    await expect(searchYoutube("x")).rejects.not.toThrow(/KEY/);
  });

  it("parses ISO 8601 durations", () => {
    expect(getVideoDuration("PT4M13S")).toBe(253);
    expect(getVideoDuration("")).toBe(0);
  });

  it("maps missing fields to empty values", async () => {
    mockFetch({ items: [{}] });
    expect(await searchYoutube("x")).toEqual([
      {
        channel: "",
        url: "https://www.youtube.com/watch?v=undefined",
        name: "",
        img: "",
        duration: 0,
        type: "youtube",
      },
    ]);
    expect(await youtubePlaylist("PL")).toMatchObject([
      { name: "", img: "", channel: "", duration: 0 },
    ]);
    mockFetch({ items: [{ id: "v9" }] });
    expect(await fetchYoutubeVideo("v9")).toMatchObject({
      name: "",
      img: "",
      channel: "",
      duration: 0,
    });
    mockFetch({});
    expect(await searchYoutube("x")).toEqual([]);
  });

  it("returns empty lists without an API key", async () => {
    setYoutubeClient({ apiKey: "" });
    expect(await youtubePlaylist("PL")).toEqual([]);
  });

  it("uses the global fetch by default", async () => {
    const real = globalThis.fetch;
    const fn = vi.fn(async () => Response.json({ items: [] }));
    vi.stubGlobal("fetch", fn);
    try {
      // A fresh module instance has the default client
      vi.resetModules();
      const fresh = await import("./youtube.ts");
      fresh.setYoutubeClient({ apiKey: "KEY" });
      expect(await fresh.searchYoutube("x")).toEqual([]);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      expect(globalThis.fetch).toBe(real);
    }
  });

  it("parses hours, minutes and seconds", () => {
    expect(getVideoDuration("PT1H2M3S")).toBe(3723);
    expect(getVideoDuration("PT2H")).toBe(7200);
    expect(getVideoDuration("P0D")).toBe(0);
  });

  it("extracts video ids and recognizes YouTube links", () => {
    expect(
      getYoutubeVideoID("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toBe("dQw4w9WgXcQ");
    expect(getYoutubeVideoID("https://youtu.be/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(getYoutubeVideoID("https://example.com/v.mp4")).toBeUndefined();
    expect(getYoutubeVideoID("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(isYouTube("https://www.youtube.com/watch?v=x")).toBe(true);
    expect(isYouTube("https://youtu.be/x")).toBe(true);
    expect(isYouTube("https://m.youtube.com/watch?v=x")).toBe(true);
    expect(isYouTube("https://example.com/youtube")).toBe(false);
  });
});

describe("parseYoutubeQuery", () => {
  it("accepts a search string and rejects missing, blank, repeated or huge ones", () => {
    expect(parseYoutubeQuery("cats & dogs")).toBe("cats & dogs");
    for (const raw of [undefined, "", "   ", ["a", "b"], { q: "a" }]) {
      expect(parseYoutubeQuery(raw)).toBeUndefined();
    }
    expect(parseYoutubeQuery("a".repeat(500))).toBe("a".repeat(500));
    expect(parseYoutubeQuery("a".repeat(501))).toBeUndefined();
  });
});

/** A fetch that answers the Data API from `api` (by resource) and youtube.com/playlist with `page` */
function fakeYouTube(opts: {
  api?: Record<string, unknown[] | number>;
  page?: string | number;
  key?: string;
}) {
  const fn = vi.fn(async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.hostname === "www.youtube.com") {
      const page = opts.page ?? 404;
      return typeof page === "number"
        ? new Response("", { status: page })
        : new Response(page);
    }
    const resource = url.pathname.split("/").pop()!;
    const answer = opts.api?.[resource];
    if (typeof answer === "number") {
      return new Response("", { status: answer });
    }
    const items = (answer ?? []) as unknown[];
    // Two items per page, to exercise paging
    const start = Number(url.searchParams.get("pageToken") ?? 0);
    const more = resource === "playlistItems" && start + 2 < items.length;
    return new Response(
      JSON.stringify({
        items:
          resource === "playlistItems" ? items.slice(start, start + 2) : items,
        ...(more ? { nextPageToken: String(start + 2) } : {}),
      }),
    );
  });
  setYoutubeClient({
    fetchFn: fn as unknown as typeof fetch,
    apiKey: opts.key ?? "",
  });
  return fn;
}

const apiItem = (id: string, title = `Video ${id}`) => ({
  snippet: { ...snippet(title), resourceId: { videoId: id } },
});

describe("YouTube playlists", () => {
  afterEach(() => {
    setYoutubeClient({ apiKey: "" });
    clearPlaylistCache();
    vi.restoreAllMocks();
  });

  it("reads the public playlist page without an API key, once per 10 minutes", async () => {
    const fn = fakeYouTube({
      page: playlistPageHtml("Mix", [lockup(vid("a")), lockup(vid("b"))]),
    });
    const list = await fetchYouTubePlaylist("PL1");
    expect(list?.title).toBe("Mix");
    expect(list?.items.map((v) => v.url)).toEqual([
      `https://www.youtube.com/watch?v=${vid("a")}`,
      `https://www.youtube.com/watch?v=${vid("b")}`,
    ]);
    const url = new URL(String(fn.mock.calls[0][0]));
    expect(url.pathname).toBe("/playlist");
    expect(url.searchParams.get("list")).toBe("PL1");
    await fetchYouTubePlaylist("PL1");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("uses the Data API with a key: every page, without private or deleted videos", async () => {
    const fn = fakeYouTube({
      key: "KEY",
      api: {
        playlistItems: [
          apiItem("a1"),
          apiItem("gone", "Deleted video"),
          apiItem("p", "Private video"),
          { snippet: snippet("No id") },
          apiItem("a2"),
        ],
        playlists: [{ snippet: { title: "From the API" } }],
      },
    });
    const list = await fetchYouTubePlaylist("PL2");
    expect(list?.title).toBe("From the API");
    expect(list?.items.map((v) => v.name)).toEqual(["Video a1", "Video a2"]);
    // 3 pages of playlistItems, then the title
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it("falls back to the page when the API fails or has nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = playlistPageHtml("Page", [lockup(vid("c"))]);
    fakeYouTube({ key: "KEY", api: { playlistItems: 403 }, page });
    expect((await fetchYouTubePlaylist("PL3"))?.title).toBe("Page");
    fakeYouTube({ key: "KEY", api: { playlistItems: [] }, page });
    expect((await fetchYouTubePlaylist("PL4"))?.title).toBe("Page");
    // No title from the API
    fakeYouTube({ key: "KEY", api: { playlistItems: [apiItem("x")] } });
    expect((await fetchYouTubePlaylist("PL5"))?.title).toBe("");
  });

  it("expands playlist links into the videos to play", async () => {
    fakeYouTube({
      page: playlistPageHtml("Mix", [
        lockup(vid("a")),
        lockup(vid("b")),
        lockup(vid("c")),
      ]),
    });
    const urls = (r: Awaited<ReturnType<typeof expandYouTubeLink>>) =>
      r && "videos" in r ? r.videos.map((v) => v.url.slice(-11)) : r;
    // Not a list: handled as before
    expect(
      await expandYouTubeLink(`https://www.youtube.com/watch?v=${vid("a")}`),
    ).toBeNull();
    expect(await expandYouTubeLink("https://example.com/a.mp4")).toBeNull();
    expect(
      urls(await expandYouTubeLink("https://www.youtube.com/playlist?list=PL")),
    ).toEqual([vid("a"), vid("b"), vid("c")]);
    // A video in the list starts there
    expect(
      urls(
        await expandYouTubeLink(
          `https://youtube.com/watch?v=${vid("b")}&list=PL&index=2`,
        ),
      ),
    ).toEqual([vid("b"), vid("c")]);
    // A video that isn't in the (first part of the) list plays first, then the list
    const outside = await expandYouTubeLink(
      `https://youtu.be/${vid("z")}?list=PL`,
    );
    expect(urls(outside)).toEqual([vid("z"), vid("a"), vid("b"), vid("c")]);
    expect(outside && "title" in outside && outside.title).toBe("Mix");
  });

  it("refuses links that can't play, but keeps a playlist's video when the list can't load", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeYouTube({ page: 404 });
    expect(await expandYouTubeLink("https://www.youtube.com/@someone")).toEqual(
      { error: "That YouTube link isn't a video or a playlist." },
    );
    expect(
      await expandYouTubeLink("https://www.youtube.com/playlist?list=RDmix"),
    ).toEqual({ error: expect.stringContaining("Couldn't load") });
    expect(
      await expandYouTubeLink(
        `https://www.youtube.com/watch?v=${vid("a")}&list=RDmix`,
      ),
    ).toBeNull();
    // A page without videos (private playlist) or one that's too big
    clearPlaylistCache();
    fakeYouTube({ page: "<html>private</html>" });
    expect(
      await expandYouTubeLink("https://www.youtube.com/playlist?list=PLp"),
    ).toEqual({ error: expect.stringContaining("Couldn't load") });
    fakeYouTube({ page: "x".repeat(8 * 1024 * 1024 + 1) });
    expect(await fetchYouTubePlaylist("PLbig")).toBeNull();
  });
});

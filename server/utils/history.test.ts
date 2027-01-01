import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "./db.ts";
import {
  HISTORY_MAX_ROWS,
  HISTORY_ROOM_MAX_ROWS,
  HISTORY_SAVE_INTERVAL_MS,
  HistoryRecorder,
  deleteHistory,
  describeHistoryItem,
  getAttachedDisplayName,
  getHistoryEntry,
  listRoomHistory,
  listRoomItems,
  isFinished,
  listHistory,
  parseDuration,
  pruneHistory,
  safeUrlName,
  upsertHistory,
  type HistoryWrite,
} from "./history.ts";
import { subtitleOffsetKey } from "./subtitleOffset.ts";

const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000001:2:4",
  imdbId: "tt0000001",
  season: 2,
  episode: 4,
  title: "Example Show",
  episodeTitle: "The Fourth",
  poster: "https://images.example.com/poster.jpg",
  bingeGroup: null,
};
const SECRET = "eyFAKEBLOBsecretcredential";
const AIO = `https://aio.example.com/api/v1/debrid/playback/${SECRET}/file.mkv#wp-name=Example%20Show%20%C2%B7%20S02E04`;

const dbs: ReturnType<typeof openDatabase>[] = [];
const newDb = () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  return db;
};
afterEach(() => {
  dbs.splice(0).forEach((db) => db.close());
});

const write = (over: Partial<HistoryWrite> = {}): HistoryWrite => ({
  ...describeHistoryItem("https://example.com/movie.mp4", null)!,
  roomId: "/room",
  url: "https://example.com/movie.mp4",
  meta: null,
  position: 100,
  duration: null,
  finished: false,
  ...over,
});

describe("describeHistoryItem", () => {
  it("uses the metadata for AIOStreams picks and never the URL", () => {
    const d = describeHistoryItem(AIO, meta)!;
    expect(d).toEqual({
      itemKey: "meta:tt0000001:2:4",
      groupKey: "meta:tt0000001",
      kind: "aiostreams",
      title: "Example Show",
      subtitle: "S02E04 · The Fourth",
      poster: meta.poster,
    });
    expect(JSON.stringify(d)).not.toContain(SECRET);
  });

  it("groups kitsu episodes by show and formats episode-only codes", () => {
    const d = describeHistoryItem(AIO, {
      ...meta,
      type: "anime",
      id: "kitsu:11:5",
      imdbId: null,
      season: null,
      episode: 5,
      episodeTitle: null,
    })!;
    expect(d.groupKey).toBe("meta:kitsu:11");
    expect(d.subtitle).toBe("E05");
  });

  it("uses the display name, a file name or the host for other URLs", () => {
    expect(describeHistoryItem(AIO, null)!.title).toBe("Example Show · S02E04");
    expect(
      describeHistoryItem("https://example.com/videos/My%20Movie.mp4", null)!
        .title,
    ).toBe("My Movie.mp4");
    expect(
      describeHistoryItem("https://cdn.example.com/stream?token=abc", null)!
        .title,
    ).toBe("cdn.example.com");
    // The URL key ignores the fragment
    expect(describeHistoryItem(AIO, null)!.itemKey).toBe(
      subtitleOffsetKey(AIO.split("#")[0], null),
    );
  });

  it("recognises YouTube and uses the queue item's name", () => {
    const d = describeHistoryItem(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      null,
      { name: "A song" },
    )!;
    expect(d.kind).toBe("youtube");
    expect(d.title).toBe("A song");
    expect(d.poster).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  });

  it("never uses a queue name that is an address", () => {
    const title = (url: string, name: string) =>
      describeHistoryItem(url, null, { name })!.title;
    expect(
      title(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ?si=token",
      ),
    ).toBe("YouTube video");
    expect(
      title("https://example.com/t/a.mp4", "https://example.com/t/a.mp4?sig=1"),
    ).toBe("a.mp4");
  });

  it("skips shares and empty videos", () => {
    expect(describeHistoryItem("", null)).toBeUndefined();
    expect(describeHistoryItem(null, null)).toBeUndefined();
    expect(describeHistoryItem("screenshare://abc", null)).toBeUndefined();
    expect(describeHistoryItem("fileshare://abc", null)).toBeUndefined();
  });
});

describe("helpers", () => {
  it("getAttachedDisplayName", () => {
    expect(getAttachedDisplayName("https://x/a#wp-name=Hi%20there")).toBe(
      "Hi there",
    );
    expect(getAttachedDisplayName("https://x/a#t=1&wp-name=B")).toBe("B");
    expect(getAttachedDisplayName("https://x/a")).toBeUndefined();
    expect(getAttachedDisplayName("https://x/a#wp-name=%E0")).toBeUndefined();
  });

  it("safeUrlName never returns path tokens", () => {
    expect(
      safeUrlName(`https://aio.example.com/playback/${SECRET}${SECRET}`),
    ).toBe("aio.example.com");
    expect(safeUrlName(`https://h.example.com/${"a".repeat(50)}.mkv`)).toBe(
      "h.example.com",
    );
    expect(safeUrlName("not a url")).toBe("Video");
  });

  it("isFinished and parseDuration", () => {
    expect(isFinished(90, 100)).toBe(true);
    expect(isFinished(89, 100)).toBe(false);
    expect(isFinished(10, null)).toBe(false);
    expect(isFinished(10, null, true)).toBe(true);
    expect(parseDuration(3600.04)).toBe(3600);
    for (const bad of [0, -1, NaN, Infinity, "10", null, 1e9]) {
      expect(parseDuration(bad)).toBeUndefined();
    }
  });
});

describe("history table", () => {
  it("upserts per room + item and lists newest first without URLs", () => {
    const db = newDb();
    upsertHistory(db, write(), 1000);
    upsertHistory(
      db,
      write({
        ...describeHistoryItem(AIO, meta)!,
        url: AIO,
        meta,
        position: 50,
      }),
      2000,
    );
    upsertHistory(db, write({ position: 200 }), 3000);
    const items = listHistory(db);
    expect(items.map((i) => [i.title, i.position])).toEqual([
      ["movie.mp4", 200],
      ["Example Show", 50],
    ]);
    expect(JSON.stringify(items)).not.toContain("aio.example.com");
    expect(JSON.stringify(items)).not.toContain("example.com/movie.mp4");
    expect(items[0]).not.toHaveProperty("url");
    // The full entry keeps the URL and metadata for resuming
    const entry = getHistoryEntry(db, items[1].id)!;
    expect(entry.url).toBe(AIO);
    expect(entry.meta).toEqual(meta);
    // One room's entries, newest first, with URLs (server-only)
    upsertHistory(db, write({ roomId: "/other" }), 4000);
    expect(listRoomHistory(db, "/room").map((e) => e.url)).toEqual([
      "https://example.com/movie.mp4",
      AIO,
    ]);
    expect(listRoomHistory(db, "/room", 1)).toHaveLength(1);
  });

  it("keeps a known duration and derives finished from it", () => {
    const db = newDb();
    upsertHistory(db, write({ duration: 1000 }), 1);
    upsertHistory(db, write({ position: 950, duration: null }), 2);
    const [item] = listHistory(db);
    expect(item.duration).toBe(1000);
    expect(item.finished).toBe(true);
    upsertHistory(db, write({ position: 100, duration: null }), 3);
    expect(listHistory(db)[0].finished).toBe(false);
  });

  it("keeps the poster when a later save has none", () => {
    const db = newDb();
    const poster = "https://images.example.com/poster.jpg";
    upsertHistory(db, write({ poster }), 1);
    upsertHistory(db, write({ position: 200, poster: null }), 2);
    expect(listHistory(db)).toMatchObject([{ position: 200, poster }]);
    const other = "https://images.example.com/other.jpg";
    upsertHistory(db, write({ poster: other }), 3);
    expect(listHistory(db)).toMatchObject([{ poster: other }]);
  });

  it("caps each room on its own, so a busy room can't push out the others", () => {
    const db = newDb();
    upsertHistory(db, write({ roomId: "/quiet" }), 0);
    for (let i = 0; i < HISTORY_ROOM_MAX_ROWS + 5; i++) {
      upsertHistory(
        db,
        write({ roomId: "/busy", itemKey: "k" + i, url: "https://e.com/" + i }),
        i + 1,
      );
    }
    expect(listRoomHistory(db, "/busy", 1000)).toHaveLength(
      HISTORY_ROOM_MAX_ROWS,
    );
    // The oldest of the busy room went, the quiet room's (older still) entry stayed
    expect(
      listRoomHistory(db, "/busy", 1000).map((e) => e.itemKey),
    ).not.toContain("k4");
    expect(listRoomHistory(db, "/quiet")).toHaveLength(1);
  });

  it("keeps a global bound and deletes by id", () => {
    const db = newDb();
    for (let i = 0; i < 30; i++) {
      upsertHistory(db, write({ roomId: "/r" + i }), i);
    }
    expect(HISTORY_MAX_ROWS).toBeGreaterThan(HISTORY_ROOM_MAX_ROWS);
    // Under the bound nothing goes
    expect(pruneHistory(db)).toBe(0);
    expect(pruneHistory(db, { max: 10 })).toBe(20);
    const items = listHistory(db, 1000);
    expect(items).toHaveLength(10);
    expect(items.at(-1)!.roomId).toBe("/r20");
    expect(pruneHistory(db, { roomId: "/r29", perRoom: 0 })).toBe(1);
    expect(deleteHistory(db, items[1].id)).toBe(true);
    expect(deleteHistory(db, items[1].id)).toBe(false);
  });

  it("lists a room's items without URLs, metadata or the room id", () => {
    const db = newDb();
    upsertHistory(
      db,
      write({
        ...describeHistoryItem(AIO, meta)!,
        url: AIO,
        meta,
        duration: 1000,
      }),
      5,
    );
    upsertHistory(db, write({ roomId: "/other" }), 6);
    const items = listRoomItems(db, "/room");
    expect(items).toEqual([
      {
        id: expect.any(Number),
        kind: "aiostreams",
        title: "Example Show",
        subtitle: "S02E04 · The Fourth",
        poster: meta.poster,
        position: 100,
        duration: 1000,
        updatedAt: 5,
        finished: false,
        group: "meta:tt0000001",
      },
    ]);
    expect(JSON.stringify(items)).not.toContain(SECRET);
  });
});

describe("HistoryRecorder", () => {
  const setup = () => {
    const db = newDb();
    let now = 1_000_000;
    const rec = new HistoryRecorder(db, "/room", { now: () => now });
    return {
      db,
      rec,
      advance: (ms: number) => (now += ms),
      rows: () => listHistory(db),
    };
  };
  const snap = (
    over: Partial<Parameters<HistoryRecorder["save"]>[0]> = {},
  ) => ({
    video: "https://example.com/movie.mp4",
    meta: null,
    position: 100,
    paused: false,
    ...over,
  });

  it("writes while playing at most every 30 s, and never under 10 s", () => {
    const { rec, advance, rows } = setup();
    rec.tick(snap({ position: 5 }));
    expect(rows()).toHaveLength(0);
    rec.tick(snap({ position: 11 }));
    expect(rows()[0].position).toBe(11);
    advance(1000);
    rec.tick(snap({ position: 12 }));
    expect(rows()[0].position).toBe(11);
    advance(HISTORY_SAVE_INTERVAL_MS);
    rec.tick(snap({ position: 42 }));
    expect(rows()[0].position).toBe(42);
    // Paused: the tick doesn't write, an explicit save (pause/seek) does
    advance(HISTORY_SAVE_INTERVAL_MS);
    rec.tick(snap({ position: 50, paused: true }));
    expect(rows()[0].position).toBe(42);
    rec.save(snap({ position: 50, paused: true }));
    expect(rows()[0].position).toBe(50);
  });

  it("skips live streams and shares", () => {
    const { rec, rows } = setup();
    rec.save(snap({ position: -30 }));
    rec.save(snap({ video: "screenshare://abc" }));
    rec.save(snap({ video: "" }));
    expect(rows()).toHaveLength(0);
  });

  it("uses the reported duration and marks ended items finished on host change", () => {
    const { rec, rows } = setup();
    rec.setDuration("https://example.com/movie.mp4", 1000);
    rec.save(snap({ position: 500 }));
    expect(rows()[0]).toMatchObject({ duration: 1000, finished: false });
    rec.save(snap({ position: 920 }));
    expect(rows()[0].finished).toBe(true);

    rec.markEnded("https://example.com/other.mp4");
    rec.beforeHostChange(
      snap({ video: "https://example.com/other.mp4", position: 300 }),
    );
    const other = rows().find((r) => r.title === "other.mp4")!;
    expect(other.finished).toBe(true);
    // The next video starts without the old duration
    rec.save(snap({ video: "https://example.com/third.mp4", position: 20 }));
    expect(rows().find((r) => r.title === "third.mp4")!.duration).toBeNull();
  });

  it("re-keys a URL entry when the metadata arrives", () => {
    const { rec, rows } = setup();
    rec.save(snap({ video: AIO, position: 30 }));
    expect(rows()[0].kind).toBe("url");
    rec.metaAttached(snap({ video: AIO, meta, position: 30 }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      kind: "aiostreams",
      title: "Example Show",
    });
  });

  it("uses the queue item's name hint", () => {
    const { rec, rows } = setup();
    rec.setHint("https://example.com/x.mp4", { name: "Holiday clip" });
    rec.save(snap({ video: "https://example.com/x.mp4", position: 20 }));
    expect(rows()[0].title).toBe("Holiday clip");
  });

  it("looks up YouTube titles in the background", async () => {
    const db = newDb();
    const lookupYoutube = vi.fn(async () => ({
      name: "Real title",
      duration: 200,
    }));
    const rec = new HistoryRecorder(db, "/room", { lookupYoutube });
    const yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    rec.save(snap({ video: yt, position: 20 }));
    expect(listHistory(db)[0].title).toBe("YouTube video");
    await vi.waitFor(() => expect(listHistory(db)[0].title).toBe("Real title"));
    expect(lookupYoutube).toHaveBeenCalledWith("dQw4w9WgXcQ");
    rec.save(snap({ video: yt, position: 190 }));
    expect(listHistory(db)[0]).toMatchObject({
      title: "Real title",
      finished: true,
    });
    expect(lookupYoutube).toHaveBeenCalledTimes(1);
  });

  it("tells the room about every write and change, and contains failing hooks", async () => {
    const db = newDb();
    const onWrite = vi.fn();
    const onChange = vi.fn();
    const rec = new HistoryRecorder(db, "/room", {
      onWrite,
      onChange,
      lookupYoutube: async () => ({ name: "Named" }),
    });
    rec.save(snap({ video: AIO, meta, position: 30 }));
    expect(onWrite).toHaveBeenCalledWith(
      expect.objectContaining({ roomId: "/room", meta, position: 30 }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    // Not recorded: no hooks
    rec.save(snap({ position: 3 }));
    expect(onWrite).toHaveBeenCalledTimes(1);
    // The YouTube title arriving later is a change too
    rec.save(snap({ video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onChange.mockImplementation(() => {
      throw new Error("boom");
    });
    expect(() => rec.save(snap({ position: 60 }))).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      "[history] hook failed:",
      expect.anything(),
    );
    warn.mockRestore();
  });
});

describe("history edge cases", () => {
  const snap = (
    over: Partial<Parameters<HistoryRecorder["save"]>[0]> = {},
  ) => ({
    video: "https://example.com/movie.mp4",
    meta: null,
    position: 0,
    paused: false,
    ...over,
  });
  const setup = () => {
    const db = newDb();
    const rec = new HistoryRecorder(db, "/room");
    return { rec, rows: () => listHistory(db) };
  };

  it("ignores fragments without a display name or with bad encoding", () => {
    expect(getAttachedDisplayName("https://x.example.com/a.mp4#t=5")).toBe(
      undefined,
    );
    expect(
      getAttachedDisplayName("https://x.example.com/a.mp4#wp-name=%E0%A4%A"),
    ).toBe(undefined);
    expect(
      getAttachedDisplayName("https://x.example.com/a.mp4#wp-name=%20%20"),
    ).toBe(undefined);
  });

  it("names undecodable or token-like paths by host, and garbage as Video", () => {
    expect(safeUrlName("https://cdn.example.com/%E0%A4%A.mp4")).toBe(
      "cdn.example.com",
    );
    expect(
      safeUrlName("https://cdn.example.com/" + "a".repeat(45) + ".mp4"),
    ).toBe("cdn.example.com");
    expect(safeUrlName("not a url")).toBe("Video");
  });

  it("describes Kitsu items by their show and untitled metadata", () => {
    const kitsu: VideoMeta = {
      ...meta,
      id: "kitsu:123:5",
      imdbId: null,
      season: null,
      episode: 5,
      title: "",
      episodeTitle: null,
    };
    const d = describeHistoryItem("https://aio.example.com/x.mkv", kitsu)!;
    expect(d.groupKey).toBe("meta:kitsu:123");
    expect(d.title).toBe("Untitled");
    const movie: VideoMeta = {
      ...meta,
      type: "movie",
      id: "tt0000009",
      imdbId: null,
      season: null,
      episode: null,
      episodeTitle: null,
    };
    expect(
      describeHistoryItem("https://aio.example.com/m.mkv", movie),
    ).toMatchObject({
      groupKey: "meta:tt0000009",
      subtitle: null,
    });
  });

  it("only keeps https thumbnails from queue hints", () => {
    const url = "https://example.com/clip.mp4";
    expect(
      describeHistoryItem(url, null, { img: "http://i.example.com/a.jpg" })
        ?.poster,
    ).toBe(null);
    expect(
      describeHistoryItem(url, null, { img: "https://i.example.com/a.jpg" })
        ?.poster,
    ).toBe("https://i.example.com/a.jpg");
  });

  it("reads rows with unknown kinds or broken metadata safely", () => {
    const db = newDb();
    upsertHistory(db, {
      ...describeHistoryItem("https://example.com/a.mp4", null)!,
      roomId: "/r",
      url: "https://example.com/a.mp4",
      meta: null,
      position: 20,
      duration: null,
      finished: false,
    });
    db.prepare("UPDATE history SET kind = 'weird', meta = '{bad'").run();
    const [item] = listHistory(db);
    expect(item.kind).toBe("url");
    expect(getHistoryEntry(db, item.id)?.meta).toBeNull();
  });

  it("logs failed saves and re-keys instead of throwing", () => {
    const db = newDb();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rec = new HistoryRecorder(db, "/room");
    db.close();
    dbs.splice(dbs.indexOf(db), 1);
    rec.save(snap({ video: "https://example.com/a.mp4", position: 20 }));
    rec.metaAttached(
      snap({ video: "https://example.com/a.mp4", position: 20 }),
    );
    expect(warn).toHaveBeenCalledWith(
      "[history] failed to save:",
      expect.anything(),
    );
    expect(warn).toHaveBeenCalledWith(
      "[history] failed to re-key:",
      expect.anything(),
    );
    warn.mockRestore();
  });

  it("doesn't write while paused or without a video", () => {
    const { rec, rows } = setup();
    rec.tick(
      snap({ video: "https://example.com/a.mp4", position: 50, paused: true }),
    );
    rec.tick(snap({ video: null, position: 50 }));
    expect(rows()).toEqual([]);
  });

  it("keeps the generic YouTube title when the lookup fails or has no name", async () => {
    const db = newDb();
    const lookupYoutube = vi
      .fn()
      .mockRejectedValueOnce(new Error("quota"))
      .mockResolvedValueOnce({ name: "", duration: 0 });
    const rec = new HistoryRecorder(db, "/room", { lookupYoutube });
    const a = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
    const b = "https://www.youtube.com/watch?v=bbbbbbbbbbb";
    rec.save(snap({ video: a, position: 20 }));
    rec.beforeHostChange(snap({ video: a, position: 20 }));
    rec.save(snap({ video: b, position: 20 }));
    await vi.waitFor(() => expect(lookupYoutube).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(listHistory(db).map((i) => i.title)).toEqual([
      "YouTube video",
      "YouTube video",
    ]);
    // Looked up once per video, even when it failed
    rec.save(snap({ video: b, position: 30 }));
    expect(lookupYoutube).toHaveBeenCalledTimes(2);
  });
});

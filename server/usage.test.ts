import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./utils/db.ts";
import {
  dayOf,
  describePlay,
  parseRetentionDays,
  pruneUsage,
  recoverOpenSessions,
  UsageTracker,
  usageFor,
} from "./usage.ts";

const T0 = Date.UTC(2026, 11, 2, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0903747:2:4",
  imdbId: "tt0903747",
  season: 2,
  episode: 4,
  title: "Breaking Bad",
  episodeTitle: "Down",
  poster: null,
  bingeGroup: null,
};
const AIO_URL =
  "https://aio.example.com/api/v1/debrid/playback/secretblob/file.mkv";

let db: DatabaseSync;
let time: number;
let tracker: UsageTracker;
const sock = (id: string, data: Record<string, unknown> = {}) => ({
  id,
  data,
});
const sessions = () =>
  db.prepare("SELECT * FROM usage_sessions ORDER BY id").all() as any[];
const plays = () =>
  db.prepare("SELECT * FROM usage_plays ORDER BY id").all() as any[];

beforeEach(() => {
  db = openDatabase(":memory:");
  time = T0;
  tracker = new UsageTracker(db, { now: () => time });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  try {
    db.close();
  } catch {
    // closed by the test
  }
});

describe("describePlay", () => {
  it("uses the metadata title and episode, never the URL", () => {
    expect(describePlay(AIO_URL, META)).toEqual({
      title: "Breaking Bad",
      episode: "S02E04 · Down",
    });
    expect(
      JSON.stringify(describePlay(AIO_URL + "#wp-name=Movie%20Night", null)),
    ).not.toContain("secretblob");
    expect(describePlay(AIO_URL + "#wp-name=Movie%20Night", null)?.title).toBe(
      "Movie Night",
    );
  });

  it("names shares and the queue item, and skips empty videos", () => {
    expect(describePlay("screenshare://abc", null)?.title).toBe("Screen share");
    expect(describePlay("fileshare://abc", null)?.title).toBe("File share");
    expect(describePlay("https://x.example/a/b", null, "Queued")?.title).toBe(
      "Queued",
    );
    expect(describePlay("", null)).toBeUndefined();
  });
});

describe("parseRetentionDays", () => {
  it("accepts positive numbers, anything else keeps forever", () => {
    expect(parseRetentionDays("365")).toBe(365);
    expect(parseRetentionDays(30)).toBe(30);
    expect(parseRetentionDays("0")).toBe(0);
    expect(parseRetentionDays("-1")).toBe(0);
    expect(parseRetentionDays("x")).toBe(0);
  });
});

describe("UsageTracker sessions", () => {
  it("records a session from join to leave, with the latest name", () => {
    tracker.join("/r", sock("s1", { userId: "u1", guestId: null }), "Alex");
    tracker.rename("s1", "  Alexandra ");
    tracker.rename("s1", "");
    time += 5000;
    tracker.leave("s1");
    tracker.leave("s1");
    expect(sessions()).toMatchObject([
      {
        roomId: "/r",
        userId: "u1",
        guestId: null,
        displayName: "Alexandra",
        joinedAt: T0,
        leftAt: T0 + 5000,
        watchedSeconds: 0,
      },
    ]);
  });

  it("never records ghosts and ignores a second join of the same socket", () => {
    tracker.join("/r", sock("g", { ghost: true, userId: "owner" }));
    tracker.join("/r", sock("s1", { guestId: "guest1" }));
    tracker.join("/r", sock("s1", { guestId: "guest1" }));
    expect(sessions()).toHaveLength(1);
    expect(sessions()[0]).toMatchObject({ userId: null, guestId: "guest1" });
    expect(tracker.present("/r")).toEqual([{ userId: null, name: null }]);
    tracker.play(
      "/r",
      "https://x.example/v.mp4",
      null,
      sock("g", { ghost: true, userId: "owner" }),
    );
    expect(plays()[0].userId).toBeNull();
  });

  it("counts watched time only while the room plays, in batched writes", () => {
    tracker.join("/r", sock("a", { userId: "u1" }));
    tracker.tick("/r", true); // first tick only sets the baseline
    for (let i = 0; i < 10; i++) {
      time += 1000;
      tracker.tick("/r", true);
    }
    for (let i = 0; i < 5; i++) {
      time += 1000;
      tracker.tick("/r", false);
    }
    // Not written yet (no per-second writes)
    expect(sessions()[0].watchedSeconds).toBe(0);
    tracker.flush();
    expect(sessions()[0].watchedSeconds).toBe(10);
    expect(sessions()[0].updatedAt).toBe(time);
  });

  it("counts a late joiner from when they joined and skips long gaps", () => {
    tracker.join("/r", sock("a"));
    tracker.tick("/r", true);
    time += 600;
    tracker.join("/r", sock("b"));
    time += 400;
    tracker.tick("/r", true);
    // A stalled event loop: 60 s between ticks isn't counted
    time += 60_000;
    tracker.tick("/r", true);
    tracker.tick("/other", true);
    tracker.flush();
    const [a, b] = sessions();
    expect(a.watchedSeconds).toBeCloseTo(1);
    expect(b.watchedSeconds).toBeCloseTo(0.4);
  });

  it("flushes by itself once a minute", () => {
    tracker.join("/r", sock("a"));
    tracker.tick("/r", true);
    for (let i = 0; i < 61; i++) {
      time += 1000;
      tracker.tick("/r", true);
    }
    expect(sessions()[0].watchedSeconds).toBeGreaterThanOrEqual(60);
  });

  it("keeps each room's daily peak", () => {
    tracker.join("/r", sock("a"));
    tracker.join("/r", sock("b"));
    tracker.join("/other", sock("c"));
    tracker.leave("b");
    tracker.join("/r", sock("d"));
    time += DAY;
    tracker.join("/r", sock("e"));
    tracker.flush();
    // A lower count later the same day doesn't lower it
    time -= DAY;
    tracker.leave("d");
    tracker.leave("a");
    tracker.join("/r", sock("f"));
    tracker.flush();
    expect(
      db.prepare("SELECT * FROM usage_room_days ORDER BY roomId, day").all(),
    ).toEqual([
      { roomId: "/other", day: dayOf(T0), peakViewers: 1 },
      { roomId: "/r", day: dayOf(T0), peakViewers: 2 },
      { roomId: "/r", day: dayOf(T0 + DAY), peakViewers: 3 },
    ]);
  });

  it("closes a room's sessions and everything at shutdown", () => {
    tracker.join("/r", sock("a"));
    tracker.join("/q", sock("b"));
    time += 1000;
    tracker.closeRoom("/r");
    expect(sessions().map((s) => s.leftAt)).toEqual([T0 + 1000, null]);
    expect(tracker.onlineUserIds().size).toBe(0);
    time += 1000;
    tracker.closeAll();
    expect(sessions().map((s) => s.leftAt)).toEqual([T0 + 1000, T0 + 2000]);
  });

  it("lists the accounts that are online", () => {
    tracker.join("/r", sock("a", { userId: "u1" }));
    tracker.join("/q", sock("b", { userId: "u1" }));
    tracker.join("/q", sock("c"));
    expect([...tracker.onlineUserIds()]).toEqual(["u1"]);
  });

  it("never throws when the database fails", () => {
    tracker.join("/r", sock("a"));
    db.close();
    expect(() => {
      tracker.join("/r", sock("b"));
      tracker.tick("/r", true);
      tracker.play("/r", "https://x.example/v.mp4", null, null);
      tracker.flush();
      tracker.leave("a");
    }).not.toThrow();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe("UsageTracker plays", () => {
  it("records who chose a video, or nobody for automatic changes", () => {
    tracker.play("/r", AIO_URL, META, sock("a", { userId: "u1" }));
    tracker.play("/r", "https://x.example/b/movie.mp4", null, null, "Queued");
    tracker.play("/r", "", null, null);
    expect(plays()).toMatchObject([
      {
        roomId: "/r",
        userId: "u1",
        title: "Breaking Bad",
        episode: "S02E04 · Down",
        startedAt: T0,
      },
      { userId: null, title: "Queued", episode: null },
    ]);
    expect(JSON.stringify(plays())).not.toContain("aio.example.com");
  });

  it("retitles the current play when metadata arrives", () => {
    tracker.play("/r", AIO_URL + "#wp-name=Something", null, null);
    tracker.metaAttached("/r", "https://other.example/x.mp4", META);
    tracker.metaAttached("/r", AIO_URL + "#wp-name=Something", null);
    expect(plays()[0].title).toBe("Something");
    tracker.metaAttached("/r", AIO_URL + "#wp-name=Something", META);
    expect(plays()[0]).toMatchObject({
      title: "Breaking Bad",
      episode: "S02E04 · Down",
    });
    // After an empty video there's nothing to retitle
    tracker.play("/r", "", null, null);
    tracker.metaAttached("/r", AIO_URL, META);
    expect(plays()).toHaveLength(1);
  });

  it("looks up YouTube titles", async () => {
    const lookupYoutube = vi.fn(async () => ({ name: " A talk " }));
    const yt = new UsageTracker(db, { now: () => time, lookupYoutube });
    yt.play("/r", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", null, null);
    expect(lookupYoutube).toHaveBeenCalledWith("dQw4w9WgXcQ");
    await vi.waitFor(() => expect(plays()[0].title).toBe("A talk"));
    lookupYoutube.mockRejectedValueOnce(new Error("quota"));
    yt.play("/r", "https://www.youtube.com/watch?v=aaaaaaaaaaa", null, null);
    await Promise.resolve();
    expect(plays()[1].title).toBe("YouTube video");
  });
});

describe("recovery and retention", () => {
  it("closes sessions a crash left open at their last flush", () => {
    tracker.join("/r", sock("a"));
    time += 30_000;
    tracker.flush();
    expect(recoverOpenSessions(db)).toBe(1);
    expect(sessions()[0].leftAt).toBe(T0 + 30_000);
  });

  it("usageFor shares one tracker per database and recovers on creation", () => {
    db.prepare(
      "INSERT INTO usage_sessions (roomId, joinedAt, updatedAt) VALUES ('/r', 1, 2)",
    ).run();
    const a = usageFor(db);
    expect(usageFor(db)).toBe(a);
    expect(sessions()[0].leftAt).toBe(2);
  });

  it("prunes old usage but keeps open sessions", () => {
    tracker.join("/r", sock("old"));
    tracker.play("/r", "https://x.example/a.mp4", null, null);
    tracker.leave("old");
    tracker.join("/r", sock("open"));
    tracker.flush();
    time += 400 * DAY;
    tracker.join("/r", sock("new"));
    tracker.play("/r", "https://x.example/b.mp4", null, null);
    tracker.flush();
    expect(pruneUsage(db, 0, time)).toBe(0);
    expect(pruneUsage(db, 365, time)).toBe(3);
    expect(sessions()).toHaveLength(2);
    expect(plays()).toHaveLength(1);
    db.exec("DROP TABLE usage_room_days");
    expect(() => pruneUsage(db, 365, time)).toThrow();
    expect(sessions()).toHaveLength(2);
  });
});

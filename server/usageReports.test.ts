import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { insertRoom, openDatabase, saveRoomData } from "./utils/db.ts";
import { insertUser } from "./utils/users.ts";
import { UsageTracker } from "./usage.ts";
import {
  lastSeenByUser,
  parseRange,
  playsByRoom,
  roomTitles,
  usageByRoom,
  usageByUser,
  usageDetail,
} from "./usageReports.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0);

let db: DatabaseSync;
let time: number;
let tracker: UsageTracker;

/** Someone in `roomId` for `watched` seconds of playback */
function watch(
  roomId: string,
  id: string,
  data: Record<string, unknown>,
  watched: number,
  leave = true,
) {
  tracker.join(roomId, { id, data });
  tracker.tick(roomId, true);
  for (let i = 0; i < watched; i++) {
    time += 1000;
    tracker.tick(roomId, true);
  }
  if (leave) {
    tracker.leave(id);
  }
}

beforeEach(() => {
  db = openDatabase(":memory:");
  time = T0 - 10 * DAY;
  tracker = new UsageTracker(db, { now: () => time });
  insertUser(db, { id: "u1", username: "alex", passwordHash: "x" });
  insertRoom(db, "/kept");
  saveRoomData(
    db,
    "/kept",
    JSON.stringify({ roomSettings: { title: "Movie night" } }),
    T0,
  );
  insertRoom(db, "/untitled");
  db.prepare(
    "INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt) VALUES ('/broken', 'not json', 1, 1)",
  ).run();

  // 10 days ago: alex watched 2 h in a room that was deleted since
  watch("/gone", "s1", { userId: "u1" }, 7200);
  tracker.play("/gone", "https://x.example/old.mp4", null, null);
  // Today: alex and two room-password viewers in /kept, one still there
  time = T0;
  tracker.play("/kept", "https://x.example/a/Film.mp4", null, {
    id: "x",
    data: { userId: "u1" },
  });
  tracker.play("/kept", "https://x.example/a/Film.mp4", null, null);
  tracker.play("/kept", "https://x.example/a/Other.mp4", null, null);
  tracker.join("/kept", { id: "g1", data: { guestId: "guest1" } });
  tracker.join("/kept", { id: "g2", data: { guestId: "guest1" } });
  watch("/kept", "s2", { userId: "u1" }, 1800, false);
  tracker.leave("g1");
  tracker.leave("g2");
  tracker.flush();
});

describe("parseRange", () => {
  it("defaults to 7 days, starting at a UTC midnight", () => {
    expect(parseRange(undefined, T0)).toEqual({
      range: "7d",
      since: Date.UTC(2026, 10, 26),
    });
    expect(parseRange("30d", T0)?.since).toBe(Date.UTC(2026, 10, 3));
    expect(parseRange("all", T0)).toEqual({ range: "all", since: null });
    expect(parseRange("1y", T0)).toBeUndefined();
    expect(parseRange(["7d"], T0)).toBeUndefined();
  });
});

describe("usageByRoom", () => {
  it("totals sessions, viewers, hours, plays and peaks per room", () => {
    const rows = usageByRoom(db, null, time);
    expect(rows).toEqual([
      {
        roomId: "/gone",
        title: null,
        deleted: true,
        sessions: 1,
        uniqueViewers: 1,
        watchHours: 2,
        videosPlayed: 1,
        peakViewers: 1,
        lastActive: T0 - 10 * DAY + 7200_000,
      },
      {
        roomId: "/kept",
        title: "Movie night",
        deleted: false,
        sessions: 3,
        // The same guest twice is one viewer
        uniqueViewers: 2,
        // Everyone in the room while it played (the guests too)
        watchHours: 1.5,
        videosPlayed: 3,
        peakViewers: 3,
        // Someone is still in it
        lastActive: time,
      },
    ]);
  });

  it("only counts the range", () => {
    const rows = usageByRoom(db, parseRange("7d", time)!.since, time);
    expect(rows.map((r) => r.roomId)).toEqual(["/kept"]);
  });
});

describe("usageByUser", () => {
  it("totals per account, with everyone else in one anonymous row", () => {
    insertUser(db, { id: "u2", username: "sam", passwordHash: "x" });
    tracker.join("/kept", { id: "d", data: { userId: "removed" } });
    tracker.leave("d");
    tracker.flush();
    const rows = usageByUser(db, null, time);
    expect(rows).toEqual([
      {
        userId: "u1",
        username: "alex",
        deleted: false,
        sessions: 2,
        rooms: 2,
        watchHours: 2.5,
        videosPlayed: 1,
        lastActive: time,
      },
      expect.objectContaining({
        userId: null,
        username: null,
        deleted: false,
        sessions: 2,
        rooms: 1,
        videosPlayed: 0,
      }),
      expect.objectContaining({
        userId: "removed",
        username: null,
        deleted: true,
      }),
    ]);
  });
});

describe("usageDetail", () => {
  it("gives a room's daily series and top titles", () => {
    const detail = usageDetail(
      db,
      { roomId: "/kept" },
      parseRange("7d", time)!.since,
      time,
    );
    expect(detail.days).toHaveLength(7);
    expect(detail.days[0]).toEqual({
      day: "2026-11-26",
      sessions: 0,
      watchHours: 0,
      videosPlayed: 0,
      peakViewers: 0,
    });
    expect(detail.days[6]).toEqual({
      day: "2026-12-02",
      sessions: 3,
      watchHours: 1.5,
      videosPlayed: 3,
      peakViewers: 3,
    });
    expect(detail.topTitles).toEqual([
      { title: "Film.mp4", plays: 2 },
      { title: "Other.mp4", plays: 1 },
    ]);
  });

  it("starts 'all' at the first activity, for accounts and anonymous viewers", () => {
    const alex = usageDetail(db, { userId: "u1" }, null, time);
    expect(alex.days).toHaveLength(11);
    expect(alex.days[0]).toMatchObject({
      day: "2026-11-22",
      sessions: 1,
      watchHours: 2,
    });
    expect(alex.days[0]).not.toHaveProperty("peakViewers");
    expect(alex.topTitles).toEqual([{ title: "Film.mp4", plays: 1 }]);
    const anon = usageDetail(db, { userId: null }, null, time);
    // Plays without an account are automatic ones (queue, next episode), not theirs
    expect(anon.days).toHaveLength(1);
    expect(anon.days[0]).toMatchObject({ sessions: 2, videosPlayed: 0 });
    expect(anon.topTitles).toEqual([]);
  });

  it("caps 'all' at a year and gives today for no activity", () => {
    db.prepare(
      "INSERT INTO usage_sessions (roomId, joinedAt, updatedAt, leftAt) VALUES ('/kept', ?, ?, ?)",
    ).run(T0 - 800 * DAY, T0 - 800 * DAY, T0 - 800 * DAY);
    expect(usageDetail(db, { roomId: "/kept" }, null, time).days).toHaveLength(
      366,
    );
    expect(usageDetail(db, { roomId: "/none" }, null, time).days).toEqual([
      {
        day: "2026-12-02",
        sessions: 0,
        watchHours: 0,
        videosPlayed: 0,
        peakViewers: 0,
      },
    ]);
  });
});

describe("helpers", () => {
  it("reads room titles, last seen and plays per room", () => {
    expect(roomTitles(db)).toEqual(
      new Map([
        ["/kept", "Movie night"],
        ["/untitled", ""],
        ["/broken", ""],
      ]),
    );
    expect(lastSeenByUser(db, time)).toEqual(new Map([["u1", time]]));
    expect(playsByRoom(db)).toEqual(
      new Map([
        ["/gone", 1],
        ["/kept", 3],
      ]),
    );
  });
});

describe("presence heatmap and totals", () => {
  it("splits time across local hours, Monday first", async () => {
    const { presenceHeatmap, parseTzOffset, usageTotals } =
      await import("./usageReports.ts");
    const { openDatabase } = await import("./utils/db.ts");
    const db = openDatabase(":memory:");
    // Monday 2026-12-07 23:30 UTC → Tuesday 00:30 UTC
    const start = Date.parse("2026-12-07T23:30:00Z");
    db.prepare(
      "INSERT INTO usage_sessions (roomId, userId, joinedAt, leftAt, updatedAt, watchedSeconds) VALUES ('/r', 'u', ?, ?, ?, 60)",
    ).run(start, start + 3600_000, start);
    // Still open: runs until now
    db.prepare(
      "INSERT INTO usage_sessions (roomId, userId, joinedAt, leftAt, updatedAt, watchedSeconds) VALUES ('/r', 'u', ?, NULL, ?, 0)",
    ).run(start + 7200_000, start);
    const utc = presenceHeatmap(db, null, null, start + 7200_000 + 900_000, 0);
    expect(utc[0][23]).toBe(0.5);
    expect(utc[1][0]).toBe(0.5);
    expect(utc[1][1]).toBe(0.25);
    // UTC+1 (getTimezoneOffset -60): Tuesday 00:30 → 01:30 local
    const plusOne = presenceHeatmap(
      db,
      { roomId: "/r" },
      null,
      start + 3600_000,
      -60,
    );
    expect(plusOne[1][0]).toBe(0.5);
    expect(plusOne[1][1]).toBe(0.5);
    expect(usageTotals(db, 0, start + 1)).toMatchObject({
      sessions: 1,
      viewers: 1,
    });
    expect(parseTzOffset("-330")).toBe(-330);
    expect(parseTzOffset("2000")).toBe(0);
    expect(parseTzOffset("")).toBe(0);
    expect(parseTzOffset(undefined)).toBe(0);
    expect(parseTzOffset("1.5")).toBe(0);
  });
});

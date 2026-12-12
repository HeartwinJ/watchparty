// Home's room lists (accountRooms.ts): the join log's cap and how a saved or loaded room is described.
import { describe, expect, it } from "vitest";
import { insertRoom, openDatabase } from "./db.ts";
import {
  describeAccountRoom,
  listMyRooms,
  nowPlayingOf,
  recordAccountRoom,
} from "./accountRooms.ts";

const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt1:2:4",
  imdbId: "tt1",
  season: 2,
  episode: 4,
  title: "Example Show",
  episodeTitle: "Pilot",
  poster: null,
  bingeGroup: null,
} as VideoMeta;

describe("recordAccountRoom", () => {
  it("keeps the newest joins per account, up to the cap", () => {
    const db = openDatabase(":memory:");
    for (let i = 0; i < 5; i++) {
      insertRoom(db, `/r${i}`, 1, "host");
      recordAccountRoom(db, "u1", `/r${i}`, 100 + i, 3);
    }
    recordAccountRoom(db, "u2", "/r0", 50, 3);
    // Joining again moves it to the front
    recordAccountRoom(db, "u1", "/r2", 200, 3);
    const ids = listMyRooms(db, "u1", () => undefined).joined.map(
      (r) => r.roomId,
    );
    expect(ids).toEqual(["r2", "r4", "r3"]);
    expect(listMyRooms(db, "u2", () => undefined).joined).toHaveLength(1);
  });
});

describe("nowPlayingOf", () => {
  it("names the video without its URL", () => {
    expect(nowPlayingOf("", null)).toBeNull();
    expect(nowPlayingOf(null, null)).toBeNull();
    expect(nowPlayingOf("screenshare://abc@x", null)).toBe("Screen share");
    expect(nowPlayingOf("https://cdn.example.com/x/y?token=abc", null)).toBe(
      "cdn.example.com",
    );
    expect(nowPlayingOf("https://aio.example.com/p/blob", meta)).toBe(
      "Example Show · S02E04 · Pilot",
    );
    // Saved metadata of the wrong shape is ignored
    expect(nowPlayingOf("https://cdn.example.com/a.mp4", { id: 1 })).toBe(
      "a.mp4",
    );
  });
});

describe("describeAccountRoom", () => {
  const row = { roomId: "/calm-fox", lastUpdateTime: 10, createdAt: 5 };

  it("lists a room with no or unreadable saved data", () => {
    const expected = {
      roomId: "calm-fox",
      title: "",
      lastUpdateTime: 10,
      createdAt: 5,
      peopleNow: 0,
      nowPlaying: null,
      // Rooms from before room passwords get a required one
      passwordEnabled: true,
      schedule: null,
      notifications: false,
    };
    expect(describeAccountRoom({ ...row, data: null }, undefined)).toEqual(
      expected,
    );
    expect(describeAccountRoom({ ...row, data: "{nope" }, undefined)).toEqual(
      expected,
    );
    expect(describeAccountRoom({ ...row, data: "42" }, undefined)).toEqual(
      expected,
    );
  });

  it("prefers the loaded room", () => {
    expect(
      describeAccountRoom(
        { ...row, data: JSON.stringify({ roomSettings: { title: "Old" } }) },
        {
          roster: [{}, {}],
          video: "https://aio.example.com/p/blob",
          videoMeta: meta,
          roomSettings: { title: "New" },
          access: { enabled: false },
          schedule: { at: 123_000, note: "Movie night" },
          lastUpdateTime: new Date(99),
        },
      ),
    ).toEqual({
      roomId: "calm-fox",
      title: "New",
      lastUpdateTime: 99,
      createdAt: 5,
      peopleNow: 2,
      nowPlaying: "Example Show · S02E04 · Pilot",
      passwordEnabled: false,
      schedule: { at: 123_000, note: "Movie night" },
      notifications: false,
    });
  });

  it("reads the schedule from saved data, without an expired one", () => {
    const at = Date.now() + 3_600_000;
    const saved = (schedule: unknown) =>
      describeAccountRoom(
        { ...row, data: JSON.stringify({ schedule }) },
        undefined,
      ).schedule;
    expect(saved({ at, note: "Fri" })).toEqual({ at, note: "Fri" });
    expect(saved({ at: Date.now() - 7 * 3_600_000 })).toBeNull();
    expect(saved({ at: "soon" })).toBeNull();
    expect(saved(undefined)).toBeNull();
  });

  it("carries the notifications setting from memory or the saved data", () => {
    const saved = JSON.stringify({ roomSettings: { notifications: true } });
    expect(
      describeAccountRoom({ ...row, data: saved }, undefined),
    ).toMatchObject({ notifications: true });
    expect(
      describeAccountRoom(
        { ...row, data: saved },
        {
          roster: [],
          video: null,
          videoMeta: null,
          roomSettings: { title: "", notifications: false },
          access: { enabled: true },
          schedule: null,
          lastUpdateTime: 1,
        },
      ),
    ).toMatchObject({ notifications: false });
  });
});

// Home's room lists (accountRooms.ts): the join log's cap and how a saved or loaded room is described.
import { describe, expect, it } from "vitest";
import { insertRoom, openDatabase } from "./db.ts";
import {
  describeAccountRoom,
  listMyRooms,
  nowPlayingOf,
  PEOPLE_MAX,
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

describe("listMyRooms", () => {
  it("adds what played last and the host's name of joined rooms", () => {
    const db = openDatabase(":memory:");
    insertRoom(db, "/mine", 1, "u1");
    insertRoom(db, "/theirs", 1, "owner");
    db.prepare(
      "INSERT INTO users (id, username, passwordHash, platformOwner, disabled, sessionEpoch, createdAt) VALUES ('owner', 'admin', 'x', 1, 0, 0, 0)",
    ).run();
    const addHistory = (roomId: string, title: string, at: number) =>
      db
        .prepare(
          `INSERT INTO history (roomId, itemKey, groupKey, kind, title, poster, meta, url, position, duration, updatedAt)
           VALUES (?, ?, ?, 'url', ?, NULL, NULL, 'https://cdn.example.com/x.mp4', 30, 100, ?)`,
        )
        .run(roomId, title, title, title, at);
    addHistory("/mine", "Old", 1);
    addHistory("/mine", "Newest", 2);
    recordAccountRoom(db, "u1", "/theirs", 5);
    const lists = listMyRooms(db, "u1", () => undefined);
    expect(lists.hosted[0]).toMatchObject({
      roomId: "mine",
      lastPlayed: "Newest",
    });
    expect(lists.joined[0]).toMatchObject({
      roomId: "theirs",
      hostName: "admin",
      lastPlayed: null,
    });
    expect(JSON.stringify(lists)).not.toContain("cdn.example.com");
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
      lastPlayed: null,
      poster: null,
      art: null,
      people: [],
      hostName: null,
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
          roster: [{ id: "a" }, { id: "b" }],
          nameMap: { a: "Alex" },
          video: "https://aio.example.com/p/blob",
          videoMeta: { ...meta, poster: "https://img.example.com/p.jpg" },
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
      lastPlayed: null,
      poster: "https://img.example.com/p.jpg",
      art: { type: "series", id: "tt1" },
      people: ["Alex", "Someone"],
      hostName: null,
    });
  });

  it("shows what played last when nothing plays, without URLs", () => {
    const last = {
      title: "Spring",
      poster: "https://img.example.com/s.jpg",
      meta: JSON.stringify({ ...meta, id: "kitsu:11:5", type: "anime" }),
    };
    expect(
      describeAccountRoom({ ...row, data: "{}" }, undefined, {
        last,
        hostName: "sam",
      }),
    ).toMatchObject({
      nowPlaying: null,
      lastPlayed: "Spring",
      poster: "https://img.example.com/s.jpg",
      art: { type: "anime", id: "kitsu:11" },
      hostName: "sam",
    });
    // A link without metadata: a title, no art; an unsafe poster is dropped
    expect(
      describeAccountRoom({ ...row, data: "{}" }, undefined, {
        last: { title: "a.mp4", poster: "javascript:x", meta: "{bad" },
      }),
    ).toMatchObject({ lastPlayed: "a.mp4", poster: null, art: null });
    // Something playing wins over the history
    expect(
      describeAccountRoom(
        {
          ...row,
          data: JSON.stringify({ video: "https://cdn.example.com/a.mp4" }),
        },
        undefined,
        { last },
      ),
    ).toMatchObject({ nowPlaying: "a.mp4", lastPlayed: null, art: null });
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
          nameMap: {},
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

describe("describeAccountRoom: what it lets through", () => {
  const row = { roomId: "/r", data: null, lastUpdateTime: 1, createdAt: 1 };
  const loaded = (over: object) =>
    ({
      video: "https://cdn.example.com/x.mp4",
      videoMeta: meta,
      roster: [],
      nameMap: {},
      roomSettings: { title: "", notifications: false },
      access: { enabled: true },
      schedule: null,
      lastUpdateTime: new Date(1),
      ...over,
    }) as unknown as NonNullable<Parameters<typeof describeAccountRoom>[1]>;

  it("only http(s) posters", () => {
    const posterOf = (poster: string) =>
      describeAccountRoom(row, loaded({ videoMeta: { ...meta, poster } }))
        .poster;
    expect(posterOf("https://img.example.com/p.jpg")).toBe(
      "https://img.example.com/p.jpg",
    );
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//x/y"]) {
      expect([bad, posterOf(bad)]).toEqual([bad, null]);
    }
  });

  it("names a few people and counts everyone", () => {
    const roster = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}` }));
    const room = describeAccountRoom(
      row,
      loaded({ roster, nameMap: { p0: "Ann" } }),
    );
    expect(room.people).toEqual([
      "Ann",
      ...Array<string>(PEOPLE_MAX - 1).fill("Someone"),
    ]);
    expect(room.peopleNow).toBe(8);
  });
});

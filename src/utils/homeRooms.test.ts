import { describe, expect, it } from "vitest";
import {
  fromAccountRoom,
  homeRoomsFromMine,
  homeRoomsFromRecent,
  liveRooms,
  orderRooms,
  roomStatus,
  roomSubtitle,
  type HomeRoom,
} from "./homeRooms";

const NOW = Date.UTC(2026, 0, 10, 12);

const account = (
  roomId: string,
  over: Partial<AccountRoom> = {},
): AccountRoom => ({
  roomId,
  title: "",
  lastUpdateTime: NOW - 1000,
  createdAt: 1,
  peopleNow: 0,
  nowPlaying: null,
  passwordEnabled: true,
  notifications: false,
  schedule: null,
  lastPlayed: null,
  poster: null,
  art: null,
  people: [],
  hostName: null,
  ...over,
});

const room = (roomId: string, over: Partial<HomeRoom> = {}): HomeRoom => ({
  ...fromAccountRoom(account(roomId), true),
  ...over,
});

describe("Home's rooms", () => {
  it("maps an account's rooms: hosted first, a room once, the host's name only on joined ones", () => {
    const rooms = homeRoomsFromMine({
      hosted: [account("a", { title: "Movie night", hostName: "me" })],
      hostedTotal: 1,
      joined: [
        account("a"),
        account("b", { hostName: "Dee", passwordEnabled: false }),
      ],
      limit: 3,
    });
    expect(rooms.map((r) => [r.roomId, r.name, r.hosted, r.hostName])).toEqual([
      ["a", "Movie night", true, null],
      ["b", "B", false, "Dee"],
    ]);
    expect(rooms[1].passwordOff).toBe(true);
  });

  it("copes with an older server's rooms (no people, art or last played)", () => {
    const r = fromAccountRoom(
      {
        ...account("a"),
        people: undefined,
        art: undefined,
        lastPlayed: undefined,
        poster: undefined,
        hostName: undefined,
        peopleNow: undefined,
      } as unknown as AccountRoom,
      false,
    );
    expect(r).toMatchObject({
      people: [],
      art: null,
      lastPlayed: null,
      poster: null,
      hostName: null,
      peopleNow: 0,
    });
  });

  it("open mode: this device's rooms, with what the server knows when it lists them", () => {
    const rooms = homeRoomsFromRecent(
      [
        { roomId: "a", lastTitle: "Old", roomTitle: "Mine", visitedAt: 5 },
        { roomId: "b", lastTitle: "Heat", roomTitle: "", visitedAt: 5 },
      ],
      {
        hosted: [
          account("a", {
            title: "",
            nowPlaying: "Ronin",
            peopleNow: 2,
            passwordEnabled: false,
          }),
        ],
        hostedTotal: 1,
        joined: [],
        limit: null,
      },
    );
    expect(rooms[0]).toMatchObject({
      name: "Mine",
      nowPlaying: "Ronin",
      lastPlayed: null,
      peopleNow: 2,
      lastActive: NOW - 1000,
      hosted: true,
      passwordOff: false,
    });
    expect(rooms[1]).toMatchObject({
      name: "B",
      lastPlayed: "Heat",
      lastActive: 5,
      hosted: true,
    });
    expect(homeRoomsFromRecent([], null)).toEqual([]);
    // Not playing now: what it played last
    expect(
      homeRoomsFromRecent(
        [{ roomId: "a", lastTitle: "Old", roomTitle: "", visitedAt: 5 }],
        {
          hosted: [],
          hostedTotal: 0,
          joined: [account("a", { lastPlayed: "Newer" })],
          limit: null,
        },
      )[0].lastPlayed,
    ).toBe("Newer");
  });

  it("orders live rooms (busiest first), then scheduled ones (soonest first), then recent ones", () => {
    const rooms = [
      room("idle-old", { lastActive: 1 }),
      room("idle-new", { lastActive: 9 }),
      room("later", { schedule: { at: NOW + 7200_000 } }),
      room("soon", { schedule: { at: NOW + 3600_000 } }),
      room("past", { schedule: { at: NOW - 86400_000 * 3 }, lastActive: 2 }),
      room("busy", { peopleNow: 4 }),
      room("quiet", { peopleNow: 1 }),
      room("tie-b", { lastActive: 0 }),
      room("tie-a", { lastActive: 0 }),
    ];
    expect(orderRooms(rooms, NOW).map((r) => r.roomId)).toEqual([
      "busy",
      "quiet",
      "soon",
      "later",
      "idle-new",
      "past",
      "idle-old",
      "tie-a",
      "tie-b",
    ]);
    expect(liveRooms(rooms).map((r) => r.roomId)).toEqual(["busy", "quiet"]);
  });

  it("says what's going on", () => {
    expect(roomStatus(room("a", { peopleNow: 3 }), NOW)).toEqual({
      kind: "live",
      label: "3 watching",
    });
    const scheduled = roomStatus(
      room("a", { schedule: { at: NOW + 3600_000, note: "Movie night" } }),
      NOW,
    );
    expect(scheduled.kind).toBe("scheduled");
    expect(scheduled.label).toMatch(/^Movie night · .+ · in 1 h/);
    expect(
      roomStatus(room("a", { schedule: { at: NOW + 3600_000 } }), NOW).label,
    ).not.toMatch(/^ · /);
    expect(roomStatus(room("a", { lastActive: NOW }), NOW)).toEqual({
      kind: "idle",
      label: "Active just now",
    });
    expect(roomSubtitle(room("a", { nowPlaying: "Heat" }))).toBe("Heat");
    expect(roomSubtitle(room("a", { lastPlayed: "Heat" }))).toBe(
      "Last played Heat",
    );
    expect(roomSubtitle(room("a"))).toBe("Nothing played yet");
  });
});

// The admin page's numbers and log, from people really using rooms: who watched how long, what was played, who did what.
// Counting and reporting on their own are in usage.test.ts, usageReports.test.ts and audit.test.ts.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const STREAM =
  "https://aio.example.com/api/v1/debrid/playback/STREAMSECRET/movie.mkv#wp-name=Spring";
const FILM = "https://files.example.com/private/film.mp4";

let app: TestApp;
let owner: Browser;
let hostBrowser: Browser & { userId: string };
let roomId: string;
let host: Person;
let guest: Person;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
  owner = await app.owner();
  hostBrowser = await app.member("hana");
});
beforeEach(async () => {
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  await send(host, "CMD:roomSettings", { readyCheck: false });
});
afterEach(async () => {
  await app.clearRooms();
  for (const table of [
    "usage_sessions",
    "usage_plays",
    "usage_room_days",
    "audit_events",
  ]) {
    app.db.exec(`DELETE FROM ${table}`);
  }
});
afterAll(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
const usage = async (by: "room" | "user") => {
  const reply = await owner.get(`/admin/usage?range=7d&by=${by}`);
  expect(reply.status).toBe(200);
  expect(reply.text).not.toMatch(/https?:|SECRET|private/);
  return reply.json.rows as any[];
};
/** Seconds watched, per session, oldest first */
const seconds = async () => {
  // Reports write what's only in memory first
  await usage("room");
  return (app.dump().usage_sessions as any[]).map((s) =>
    Math.round(s.watchedSeconds),
  );
};

describe("usage", () => {
  it("counts each person's time while it plays, not while it's paused, and not a ghost's", async () => {
    await app.connect(owner, roomId);
    await send(host, "CMD:host", STREAM);
    await app.advance(10_000);
    await send(guest, "CMD:pause");
    const watched = await seconds();
    expect(watched).toHaveLength(2);
    expect(watched[0]).toBeGreaterThanOrEqual(9);
    await app.advance(30_000);
    expect(await seconds()).toEqual(watched);
    await send(guest, "CMD:play");
    await app.leave(guest);
    await app.advance(10_000);
    const [hers, theirs] = await seconds();
    expect(hers - watched[0]).toBeGreaterThanOrEqual(9);
    expect(theirs - watched[1]).toBeLessThanOrEqual(1);
  });

  it("the reports say who, where and what, by name and never by link", async () => {
    await send(host, "CMD:roomSettings", { title: "Movie night" });
    await app.advance(4000);
    await send(host, "CMD:host", STREAM);
    await send(guest, "CMD:playlistAdd", { url: FILM, name: "A film" });
    await send(guest, "CMD:playlistNext", STREAM);
    await app.advance(36_000);
    app.ctx.persist();
    const rooms = await usage("room");
    expect(rooms).toMatchObject([
      {
        roomId: roomId.slice(1),
        title: "Movie night",
        deleted: false,
        sessions: 2,
        uniqueViewers: 2,
        videosPlayed: 2,
        peakViewers: 2,
      },
    ]);
    expect(rooms[0].watchHours).toBeCloseTo((2 * 36) / 3600, 2);
    // Hana chose the first; the queue started the second, which is nobody's
    const users = await usage("user");
    expect(users.map((u) => [u.username, u.sessions, u.videosPlayed])).toEqual(
      expect.arrayContaining([
        ["hana", 1, 1],
        [null, 1, 0],
      ]),
    );
    const detail = await owner.get(
      `/admin/usage/room/${roomId.slice(1)}?range=7d`,
    );
    expect(detail.json.topTitles.map((t: any) => t.title).sort()).toEqual([
      "A film",
      "Spring",
    ]);
    expect(detail.text).not.toMatch(/https?:|SECRET|private/);
  });

  it("a name someone takes later is the session's, and coming back is another session", async () => {
    await send(guest, "CMD:name", "Gus");
    await app.leave(guest);
    await app.connect(guest.browser, roomId);
    const sessions = app.dump().usage_sessions as any[];
    expect(sessions).toHaveLength(3);
    expect(sessions[1]).toMatchObject({
      displayName: "Gus",
      leftAt: expect.any(Number),
    });
    expect(sessions[2]).toMatchObject({
      guestId: sessions[1].guestId,
      leftAt: null,
    });
    expect(await usage("room")).toMatchObject([
      { sessions: 3, uniqueViewers: 2, peakViewers: 2 },
    ]);
  });

  it("a deleted room keeps its numbers, and nobody is in it anymore", async () => {
    await send(host, "CMD:host", FILM);
    await app.advance(10_000);
    await send(host, "CMD:deleteRoom");
    const sessions = app.dump().usage_sessions as any[];
    expect(sessions).toHaveLength(2);
    for (const s of sessions) {
      expect(s).toMatchObject({ leftAt: expect.any(Number) });
      expect(s.watchedSeconds).toBeGreaterThan(8);
    }
    expect(await usage("room")).toMatchObject([
      { deleted: true, title: null, sessions: 2, videosPlayed: 1 },
    ]);
  });

  it("now playing and people now, for the owner's overview, without ghosts", async () => {
    const ghost = await app.connect(owner, roomId);
    await send(guest, "CMD:name", "Gus");
    await send(host, "CMD:host", STREAM);
    await send(host, "CMD:duration", 1000);
    expect((await owner.get("/admin/overview")).json).toMatchObject({
      peopleNow: 2,
      liveRooms: 1,
    });
    const reply = await owner.get("/admin/rooms");
    const room = reply.json.find((r: any) => r.roomId === roomId.slice(1));
    expect(room).toMatchObject({
      nowPlaying: { title: "Spring", episode: null },
      passwordEnabled: true,
      duration: 1000,
    });
    expect(room.members.map((m: any) => [m.clientId, m.name, m.host])).toEqual([
      [host.clientId, null, true],
      [guest.clientId, "Gus", false],
    ]);
    expect(reply.text).not.toContain(ghost.clientId);
    expect(reply.text).not.toContain("SECRET");
    expect(reply.text).not.toContain(app.room(roomId).access.password);
  });
});

describe("the activity log", () => {
  const activity = async () => {
    const reply = await owner.get("/admin/activity?limit=100");
    return reply.json.events.map((e: any) => [
      e.kind,
      e.actor?.username ?? null,
      e.target?.username ?? null,
      e.detail,
    ]);
  };

  it("has what a host does in their room, with who and to whom", async () => {
    const mei = await app.connect(await app.member("mei"), roomId);
    await send(host, "CMD:roomSettings", { title: "Doomed" });
    await app.advance(4000);
    await send(guest, "CMD:name", "Gus");
    await send(host, "CMD:kickUser", { userToBeKicked: guest.clientId });
    await send(host, "CMD:roomPassword", {
      action: "set",
      password: "hunter22-hunter22",
    });
    await send(host, "CMD:transferHost", { clientId: mei.clientId });
    await send(mei, "CMD:deleteRoom");
    const events = (await activity()).filter((e: any) =>
      e[0].startsWith("room."),
    );
    expect(events).toEqual([
      ["room.deleted", "mei", null, "Doomed"],
      ["room.host", "hana", "mei", null],
      ["room.password", "hana", null, "changed"],
      ["room.kick", "hana", null, "Gus"],
    ]);
    expect(JSON.stringify(app.dump().audit_events)).not.toContain("hunter22");
  });

  it("nothing of what others tried and may not", async () => {
    app.db.exec("DELETE FROM audit_events");
    const ghost = await app.connect(owner, roomId);
    for (const p of [guest, ghost]) {
      await send(p, "CMD:kickUser", { userToBeKicked: host.clientId });
      await send(p, "CMD:roomPassword", { action: "regenerate" });
      await send(p, "CMD:transferHost", { clientId: host.clientId });
      await send(p, "CMD:deleteRoom");
    }
    expect(await activity()).toEqual([]);
    expect(app.ctx.rooms.has(roomId)).toBe(true);
  });

  it("wrong passwords by address, never the password that was typed", async () => {
    const visitor = app.browser("203.0.113.7");
    await visitor.post("/login", { username: "hana", password: "TYPED-1" });
    await visitor.post("/login", { username: "TYPED-2", password: "TYPED-3" });
    await visitor.post(`/rooms${roomId}/join`, { password: "TYPED-4" });
    const events = (await owner.get("/admin/activity")).json.events as any[];
    expect(
      events
        .filter((e) => e.kind.endsWith(".failed"))
        .map((e) => [e.kind, e.ip, e.target?.username ?? null, e.roomId]),
    ).toEqual([
      ["join.failed", "203.0.113.7", null, roomId.slice(1)],
      ["login.failed", "203.0.113.7", null, null],
      ["login.failed", "203.0.113.7", "hana", null],
    ]);
    expect(JSON.stringify(app.dump())).not.toContain("TYPED");
    const failures = await owner.get("/admin/activity/failures?range=24h");
    expect(failures.json.rows).toMatchObject([
      { ip: "203.0.113.7", failures: 3, logins: 2, joins: 1, lockedNow: false },
    ]);
  });
});

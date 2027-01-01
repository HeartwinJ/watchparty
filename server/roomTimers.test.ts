// What the room's one-second timer drives, through the real app and a controlled clock: nothing here calls a tick or
// an expiry by hand, so unwiring one of them from the timer fails a test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mp4";

let app: TestApp;
let roomId: string;
let owner: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

async function play() {
  owner.emit("CMD:host", VIDEO);
  await app.settle();
}

describe("the room's one-second timer", () => {
  it("sends everyone's position every second, only while there is a video", async () => {
    guest.clear();
    await app.advance(3000);
    expect(guest.got("REC:tsMap")).toEqual([]);

    await play();
    // Positions sent within a second of a new video are ignored
    await app.advance(1100);
    owner.emit("CMD:ts", 42);
    await app.settle();
    guest.clear();
    await app.advance(3000);
    expect(guest.got("REC:tsMap")).toHaveLength(3);
    const positions = guest.last("REC:tsMap");
    expect(Object.keys(positions)).toEqual([owner.clientId]);
    // Plus up to a second: positions are lined up with the last tick
    expect(positions[owner.clientId]).toBeGreaterThanOrEqual(42);
    expect(positions[owner.clientId]).toBeLessThanOrEqual(43);
  });

  it("forgets the position of someone who left", async () => {
    await play();
    await app.advance(1100);
    guest.emit("CMD:ts", 50);
    await app.settle();
    await app.leave(guest);
    owner.clear();
    await app.advance(1000);
    expect(owner.last("REC:tsMap")).not.toHaveProperty(guest.clientId);
  });

  it("writes watch history during playback without anyone pausing", async () => {
    await play();
    for (let t = 1; t <= 90; t++) {
      await app.advance(1000);
      owner.emit("CMD:ts", t);
    }
    await app.settle();
    await app.advance(1000);
    const row = app.db
      .prepare("SELECT position FROM history WHERE roomId = ?")
      .get(roomId) as { position: number } | undefined;
    expect(row?.position).toBeGreaterThan(30);
  });

  it("leaves the history alone once everyone left mid-play", async () => {
    await play();
    await app.advance(1100);
    owner.emit("CMD:ts", 60);
    await app.advance(40_000);
    const rows = () =>
      app.db.prepare("SELECT position, updatedAt FROM history").all();
    await app.leave(guest);
    await app.leave(owner);
    const before = rows();
    expect(before).toHaveLength(1);
    await app.advance(70_000);
    expect(rows()).toEqual(before);
  });

  it("counts a visit until they leave, not until the room unloads", async () => {
    await play();
    guest.emit("CMD:name", "Kim");
    await app.advance(20_000);
    await app.leave(guest);
    const names = app.db
      .prepare("SELECT displayName AS n FROM usage_sessions ORDER BY id")
      .all();
    expect(names.map((r) => r.n)).toEqual([null, "Kim"]);
    const left = () =>
      app.db
        .prepare(
          "SELECT leftAt IS NOT NULL AS gone FROM usage_sessions ORDER BY id",
        )
        .all()
        .map((r) => r.gone);
    expect(left()).toEqual([0, 1]);
  });

  it("carries on by itself when a ready check times out", async () => {
    owner.emit("CMD:roomSettings", { readyCheck: true });
    await app.settle();
    await play();
    await app.advance(2000);
    owner.emit("CMD:readyState", { ready: true, buffering: false, time: 2 });
    await app.settle();
    guest.emit("CMD:readyState", { ready: false, buffering: true, time: 2 });
    await app.settle();
    expect(owner.last("REC:readyCheck")).toMatchObject({
      active: true,
      waitingFor: [guest.clientId],
    });
    expect(app.room(roomId).paused).toBe(true);

    owner.clear();
    await app.advance(28_000);
    expect(owner.got("REC:readyCheck").some((s) => !s.active)).toBe(false);
    expect(app.room(roomId).paused).toBe(true);
    await app.advance(4000);
    expect(owner.last("REC:readyCheck")).toMatchObject({ active: false });
    expect(app.room(roomId).paused).toBe(false);
  });

  it("counts watched time for everyone in the room, and not while paused", async () => {
    const watched = () => {
      app.ctx.persist();
      app.room(roomId).usage.flush();
      return app.db
        .prepare("SELECT watchedSeconds AS s FROM usage_sessions ORDER BY id")
        .all()
        .map((r) => Math.round(r.s as number));
    };
    await play();
    await app.advance(20_000);
    const playing = watched();
    expect(playing).toHaveLength(2);
    for (const seconds of playing) {
      expect(seconds).toBeGreaterThanOrEqual(19);
      expect(seconds).toBeLessThanOrEqual(21);
    }
    owner.emit("CMD:pause");
    await app.settle();
    const before = watched();
    await app.advance(20_000);
    expect(watched()).toEqual(before);
  });

  it("clears a scheduled time six hours after it starts, without a chat line", async () => {
    const at = Math.floor(Date.now() / 1000) * 1000 + 60_000;
    owner.emit("CMD:schedule", { at, note: "Movie night" });
    await app.settle();
    expect(guest.last("REC:schedule")).toEqual({ at, note: "Movie night" });

    guest.clear();
    await app.jump(at + 6 * 3600_000 - Date.now() - 5000);
    expect(guest.got("REC:schedule")).toEqual([]);
    await app.jump(10_000);
    expect(guest.got("REC:schedule")).toEqual([null]);
    expect(guest.got("REC:chat")).toEqual([]);
  });

  it("ends Pick together's swiping with a shortlist after ten minutes", async () => {
    for (const n of [1, 2, 3, 4]) {
      owner.emit("CMD:playlistAdd", `https://example.com/film-${n}.mp4`);
    }
    await app.settle();
    owner.emit("CMD:pick", { action: "start", types: ["movie"] });
    await app.settle();
    guest.emit("CMD:pick", { action: "join" });
    await app.settle();
    for (const p of [owner, guest]) {
      p.emit("CMD:pick", { action: "genres", genres: [], types: ["movie"] });
    }
    await vi.waitFor(async () => {
      await app.settle();
      expect(guest.last("REC:pick")).toMatchObject({ status: "active" });
    });
    const { deadline } = guest.last("REC:pick");
    expect(deadline - Date.now()).toBeGreaterThan(9 * 60_000);

    await app.jump(deadline - Date.now() - 5000);
    expect(guest.last("REC:pick")).toMatchObject({ status: "active" });
    await app.jump(5000);
    expect(guest.last("REC:pick")).toMatchObject({ status: "shortlist" });
  });
});

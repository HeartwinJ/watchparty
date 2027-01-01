// Home opening something in a room that already exists: an empty one, and one where people are watching.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mp4";

let app: TestApp;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** Plays `url` up to `position` and pauses there, so Home has an entry for it */
async function watchTo(person: Person, url: string, position: number) {
  person.emit("CMD:host", url);
  await app.settle();
  await app.advance(1100);
  person.emit("CMD:ts", position);
  person.emit("CMD:pause");
  await app.settle();
}

const entries = async (browser: Browser) =>
  (await browser.get("/history")).json as (RoomHistoryItem & {
    roomId: string;
  })[];

describe("opening a title in an empty room", () => {
  const DAY = 24 * 3600_000;

  it("counts as activity, so the idle sweep keeps the room", async () => {
    const before = await app.owner();
    const target = await app.createRoom(before);
    const untouched = await app.createRoom(before);
    await app.jump(40 * DAY);

    const browser = await app.owner();
    const other = await app.createRoom(browser);
    await watchTo(await app.connect(browser, other), VIDEO, 100);
    const [entry] = await entries(browser);
    const reply = await browser.post(`/history/${entry.id}/resume`, {
      roomId: target.slice(1),
    });
    expect(reply.status).toBe(200);
    app.ctx.sweepRooms(30);
    expect((await browser.get(`/rooms${untouched}/info`)).status).toBe(404);
    expect((await browser.get(`/rooms${target}/info`)).status).toBe(200);
  });
});

describe("resuming the video a room is already playing", () => {
  let browser: Browser;
  let roomId: string;
  let owner: Person;
  let guest: Person;

  beforeEach(async () => {
    browser = await app.owner();
    roomId = await app.createRoom(browser);
    owner = await app.connect(browser, roomId);
    guest = await app.connect(await app.guest(roomId), roomId);
    await watchTo(owner, VIDEO, 100);
  });

  const resume = async (id: number, into: string) => {
    owner.clear();
    guest.clear();
    const reply = await browser.post(`/history/${id}/resume`, {
      roomId: into.slice(1),
    });
    await app.settle();
    return reply;
  };
  const expectUndisturbed = (position: number) => {
    for (const person of [owner, guest]) {
      for (const event of ["REC:host", "REC:seek", "REC:play", "REC:chat"]) {
        expect(person.got(event)).toEqual([]);
      }
    }
    expect(app.room(roomId).videoTS).toBe(position);
  };

  it("leaves everyone where they are", async () => {
    owner.emit("CMD:play");
    owner.emit("CMD:ts", 125);
    await app.settle();
    const [entry] = await entries(browser);
    expect(entry.position).toBe(100);
    const reply = await resume(entry.id, roomId);
    expect(reply.json).toEqual({ roomId: roomId.slice(1) });
    expectUndisturbed(125);
    // Someone watching the end isn't sent back to the start by a finished entry either
    owner.emit("CMD:duration", 1000);
    owner.emit("CMD:seek", 950);
    await app.settle();
    const [finished] = await entries(browser);
    expect(finished.finished).toBe(true);
    await resume(finished.id, roomId);
    expectUndisturbed(950);
    expect((await entries(browser))[0]).toMatchObject({
      position: 950,
      finished: true,
    });
  });

  it("also for a Watch later link, which leaves the list", async () => {
    owner.emit("CMD:play");
    owner.emit("CMD:ts", 125);
    owner.emit("CMD:watchlist", { action: "addLink", url: VIDEO });
    await app.settle();
    const open = async () => {
      const [item] = (await browser.get("/watchlist")).json;
      owner.clear();
      guest.clear();
      const reply = await browser.post(`/watchlist/${item.id}/open`, {
        roomId: roomId.slice(1),
      });
      await app.settle();
      expect(reply.json).toEqual({ roomId: roomId.slice(1), open: false });
      expect((await browser.get("/watchlist")).json).toEqual([]);
    };
    await open();
    expectUndisturbed(125);
    // Something else is on: then it starts
    owner.emit("CMD:host", "https://example.com/other.mp4");
    owner.emit("CMD:watchlist", { action: "addLink", url: VIDEO });
    await app.settle();
    await open();
    expect(guest.last("REC:host")).toMatchObject({ video: VIDEO, videoTS: 0 });
  });

  it("also for an entry from another room, which keeps its place", async () => {
    owner.emit("CMD:play");
    const second = await app.createRoom(browser);
    await watchTo(await app.connect(browser, second), VIDEO, 700);
    const entry = (await entries(browser)).find(
      (e) => e.roomId === second && e.position === 700,
    )!;
    expect((await resume(entry.id, roomId)).status).toBe(200);
    expectUndisturbed(100);
    expect(
      (await entries(browser)).map((e) => [e.roomId, e.position]),
    ).toContainEqual([second, 700]);
  });

  it("starts it again when nobody is there, and any other video as before", async () => {
    await watchTo(owner, "https://example.com/other.mp4", 50);
    const first = (await entries(browser)).find((e) => e.position === 100)!;
    await resume(first.id, roomId);
    expect(guest.last("REC:host")).toMatchObject({
      video: VIDEO,
      videoTS: 100,
      paused: false,
    });
    await app.leave(owner);
    await app.leave(guest);
    app.room(roomId).videoTS = 300;
    const again = (await entries(browser)).find(
      (e) => e.title === "movie.mp4",
    )!;
    await resume(again.id, roomId);
    const { videoTS, paused } = app.room(roomId);
    expect({ videoTS, paused }).toEqual({
      videoTS: again.position,
      paused: true,
    });
  });
});

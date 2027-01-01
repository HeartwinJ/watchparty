// Playback commands in a room without a video (a media key, a lagging client).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let roomId: string;
let owner: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

it.each([["CMD:play"], ["CMD:pause"], ["CMD:seek", 42]])(
  "%s does nothing",
  async (event, ...args) => {
    const before = app.room(roomId).serialize();
    owner.clear();
    guest.clear();
    owner.emit(event as string, ...args);
    await app.settle();
    expect(guest.log).toEqual([]);
    expect(owner.log).toEqual([]);
    expect(app.room(roomId).serialize()).toBe(before);
  },
);

it("works as soon as there is a video, and stops when it's gone", async () => {
  owner.emit("CMD:host", "https://example.com/movie.mp4");
  owner.emit("CMD:pause");
  owner.emit("CMD:seek", 42);
  await app.settle();
  expect(guest.got("REC:pause")).toHaveLength(1);
  expect(guest.got("REC:seek")).toEqual([42]);
  owner.emit("CMD:host", "");
  await app.settle();
  guest.clear();
  owner.emit("CMD:pause");
  await app.settle();
  expect(guest.log.filter((e) => e.event !== "REC:tsMap")).toEqual([]);
});

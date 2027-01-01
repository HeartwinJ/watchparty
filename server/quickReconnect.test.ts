// Someone whose connection drops for a moment doesn't pause the room: only joining mid-play starts a ready check.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const LINK = "https://example.com/movie.mp4";
let app: TestApp;
let roomId: string;
let owner: Person;
let b: Person;

const checks = () =>
  owner.got("REC:readyCheck").filter((s: ReadyCheckState) => s.active);
const drop = async (ms: number) => {
  await app.leave(b);
  await app.advance(ms);
  b = await app.connect(b.browser, roomId, b);
};

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  b = await app.connect(await app.guest(roomId), roomId);
  owner.emit("CMD:host", LINK);
  for (const p of [owner, b]) {
    p.emit("CMD:readyState", { ready: true });
  }
  // Past any cooldown
  await app.advance(10_000);
  owner.clear();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

it("a drop of a few seconds doesn't pause anyone", async () => {
  await drop(5000);
  expect(checks()).toEqual([]);
  expect(app.room(roomId).paused).toBe(false);
});

it("nor does a drop while their player was still loading", async () => {
  b.emit("CMD:readyState", { ready: false });
  await app.settle();
  await drop(5000);
  expect(checks()).toEqual([]);
});

it("nor a shaky connection that drops again before the page reported anything", async () => {
  await drop(5000);
  await drop(2000);
  await drop(2000);
  expect(checks()).toEqual([]);
  expect(owner.got("REC:pause")).toEqual([]);
});

it("coming back after a long absence is joining again", async () => {
  await drop(20_000);
  expect(checks()).toMatchObject([
    { active: true, reason: "join", trigger: b.clientId },
  ]);
  expect(app.room(roomId).paused).toBe(true);
});

it("someone new joining still pauses the room until they're ready", async () => {
  const c = await app.connect(await app.guest(roomId), roomId);
  expect(checks()).toMatchObject([{ reason: "join", trigger: c.clientId }]);
  c.emit("CMD:readyState", { ready: true });
  await app.settle();
  expect(app.room(roomId).paused).toBe(false);
});

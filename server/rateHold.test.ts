// Holding Space plays the room at 2x only while someone holds it, whatever happens to them meanwhile.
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
let a: Person;
let b: Person;
let viewer: Person;

const rate = () => app.room(roomId).playbackRate;
const hold = (p: Person) => p.emit("CMD:playbackRate", 2, { hold: true });
const release = (p: Person, back = 1) =>
  p.emit("CMD:playbackRate", back, { hold: true, end: true });

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  const owner = await app.owner();
  roomId = await app.createRoom(owner);
  a = await app.connect(owner, roomId);
  b = await app.connect(await app.guest(roomId), roomId);
  viewer = await app.connect(await app.guest(roomId), roomId);
  a.emit("CMD:host", LINK);
  await app.settle();
  viewer.clear();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

it("plays at 2x until the release, without chat lines", async () => {
  a.emit("CMD:playbackRate", 1.5);
  hold(a);
  await app.settle();
  expect(rate()).toBe(2);
  release(a, 1.5);
  await app.settle();
  expect(viewer.got("REC:playbackRate")).toEqual([1.5, 2, 1.5]);
  expect(viewer.got("REC:chat")).toHaveLength(1);
});

it("goes back when the person holding it drops out", async () => {
  a.emit("CMD:playbackRate", 1.5);
  hold(a);
  await app.settle();
  await app.leave(a);
  expect(rate()).toBe(1.5);
  expect(viewer.last("REC:playbackRate")).toBe(1.5);
  // Back again and only now letting go: nothing is held anymore
  a = await app.connect(a.browser, roomId, a);
  release(a, 1);
  await app.settle();
  expect(rate()).toBe(1.5);
});

it("with two people holding, goes back once both let go", async () => {
  hold(a);
  await app.settle();
  hold(b);
  release(a, 1);
  await app.settle();
  expect(rate()).toBe(2);
  // b saw 2x when they started
  release(b, 2);
  await app.settle();
  expect(rate()).toBe(1);
  expect(viewer.last("REC:playbackRate")).toBe(1);
});

it("someone else leaving doesn't end it", async () => {
  hold(a);
  await app.settle();
  await app.leave(b);
  expect(rate()).toBe(2);
});

it("a speed chosen meanwhile stays after the release", async () => {
  hold(a);
  await app.settle();
  b.emit("CMD:playbackRate", 1.25);
  await app.settle();
  release(a, 1);
  await app.settle();
  expect(rate()).toBe(1.25);
});

it("a new video starts at normal speed, and a late release doesn't change it", async () => {
  a.emit("CMD:playbackRate", 1.5);
  hold(a);
  await app.settle();
  b.emit("CMD:host", "https://example.com/other.mp4");
  await app.settle();
  release(a, 1.5);
  await app.settle();
  expect(rate()).toBe(1);
});

it("an older page's release (without `end`) still works", async () => {
  hold(a);
  a.emit("CMD:playbackRate", 1, { hold: true });
  await app.settle();
  expect(rate()).toBe(1);
});

it("isn't saved: a restart while it's held brings back the chosen speed", async () => {
  a.emit("CMD:playbackRate", 1.5);
  hold(a);
  await app.settle();
  app.room(roomId).saveRoom();
  expect(app.saved(roomId).playbackRate).toBe(1.5);
});

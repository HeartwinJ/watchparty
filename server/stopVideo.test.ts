// "Stop video" (an empty CMD:host) clears the player for everyone and leaves the queue as it is, until someone starts
// something again.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const MOVIE = "https://example.com/movie.mp4";
const ONE = "https://example.com/one.mp4";
const TWO = "https://example.com/two.mp4";

let app: TestApp;
let roomId: string;
let host: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  host = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  host.emit("CMD:host", MOVIE);
  host.emit("CMD:playlistAdd", ONE);
  await app.settle();
  // Past the second in which late reports are ignored anyway
  await app.advance(2000);
  host.clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const stop = async () => {
  guest.emit("CMD:host", "");
  await app.settle();
};
const state = () => ({
  video: app.room(roomId).video,
  queue: app.room(roomId).playlist.map((v) => v.url),
});

it("keeps the queue, and the chat says who it was", async () => {
  await stop();
  expect(state()).toEqual({ video: "", queue: [ONE] });
  expect(host.last("REC:host")).toMatchObject({ video: "", videoTS: 0 });
  expect(host.got("playlist")).toEqual([]);
  expect(host.lines()).toEqual([[guest.clientId, "host", ""]]);
});

it("stays stopped, also for someone whose player only now reports the end", async () => {
  await stop();
  await app.advance(5000);
  host.emit("CMD:playlistNext", MOVIE);
  await app.settle();
  expect(state()).toEqual({ video: "", queue: [ONE] });
});

it("once nothing plays, pressing it again says nothing", async () => {
  await stop();
  host.clear();
  await stop();
  expect(host.lines()).toEqual([]);
  expect(state()).toEqual({ video: "", queue: [ONE] });
});

it("the next thing added to the queue starts it again", async () => {
  await stop();
  host.emit("CMD:playlistAdd", TWO);
  await app.settle();
  expect(state()).toEqual({ video: ONE, queue: [TWO] });
});

it("a video that ends still goes on to the queue", async () => {
  host.emit("CMD:playlistNext", MOVIE);
  await app.settle();
  expect(state()).toEqual({ video: ONE, queue: [] });
});

it("stopping a share whose sharer dropped out keeps the queue too", async () => {
  host.emit("CMD:joinScreenShare", { file: false });
  await app.settle();
  await app.leave(host);
  await stop();
  await app.advance(20_000);
  expect(state()).toEqual({ video: "", queue: [ONE] });
});

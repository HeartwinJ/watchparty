// Commands that take text: anything else a broken or hostile client sends is ignored, never turned into text.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mp4";
const NEXT = "https://example.com/next.mp4";

let app: TestApp;
let owner: Person;
let roomId: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  owner.emit("CMD:host", VIDEO);
  owner.emit("CMD:subtitle", "/subtitle/a");
  owner.emit("CMD:name", "Alex");
  owner.emit("CMD:picture", "https://example.com/a.png");
  owner.emit("CMD:playlistAdd", NEXT);
  owner.emit("CMD:chat", "hello");
  await app.settle();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

it.each([
  "CMD:host",
  "CMD:name",
  "CMD:picture",
  "CMD:subtitle",
  "CMD:chat",
  "CMD:playlistNext",
])("%s ignores anything that isn't text", async (event) => {
  const before = app.room(roomId).serialize();
  owner.clear();
  for (const junk of [null, 5, true, {}, { msg: "x" }, ["x"]]) {
    owner.emit(event, junk);
  }
  owner.emit(event);
  await app.settle();
  expect(app.room(roomId).serialize()).toBe(before);
  expect(owner.log.filter((e) => e.event !== "REC:tsMap")).toEqual([]);
});

it("still takes text, and an empty CMD:host stops the video", async () => {
  owner.emit("CMD:subtitle", "");
  owner.emit("CMD:chat", "null");
  owner.emit("CMD:playlistNext", VIDEO);
  await app.settle();
  expect(app.room(roomId)).toMatchObject({ subtitle: "", video: NEXT });
  expect(owner.got("REC:chat").some((m) => m.msg === "null")).toBe(true);
  owner.emit("CMD:host", "");
  await app.settle();
  expect(owner.last("REC:host")).toMatchObject({ video: "" });
});

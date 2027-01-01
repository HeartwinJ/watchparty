// CMD:deleteChatMessages: only a well-formed command deletes anything. `{}` is "delete all".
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
  owner.emit("CMD:chat", "from the owner");
  guest.emit("CMD:chat", "from the guest");
  await app.settle();
  guest.clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const lines = () => app.room(roomId).chat.map((m) => m.msg);

it.each([
  ["nothing", undefined],
  ["null", null],
  ["a number", 1],
  ["true", true],
  ["text", "all"],
  ["a list", []],
  ["an author that isn't text", { author: 5 }],
  ["an empty author", { author: "" }],
  ["a null author", { author: null }],
  ["a timestamp that isn't text", { author: "a", timestamp: 5 }],
  ["a timestamp without an author", { timestamp: "2026-01-01T00:00:00.000Z" }],
  ["unknown fields", { messages: "all" }],
])("ignores %s", async (_name, payload) => {
  owner.emit("CMD:deleteChatMessages", payload);
  await app.settle();
  expect(lines()).toEqual(["from the owner", "from the guest"]);
  expect(guest.got("chatinit")).toEqual([]);
});

it("deletes everything for {}", async () => {
  owner.emit("CMD:deleteChatMessages", {});
  await app.settle();
  expect(lines()).toEqual([]);
  expect(guest.got("chatinit")).toEqual([[]]);
  expect(app.saved(roomId).chat).toEqual([]);
});

it("deletes one person's messages, and a line that has no person", async () => {
  owner.emit("CMD:deleteChatMessages", { author: guest.clientId });
  await app.settle();
  expect(lines()).toEqual(["from the owner"]);
  const room = app.room(roomId);
  room.addChatMessage(null, { id: "", cmd: "nowPlaying", msg: "{}" });
  owner.emit("CMD:deleteChatMessages", {
    author: "",
    timestamp: room.chat.at(-1)!.timestamp,
  });
  await app.settle();
  expect(lines()).toEqual(["from the owner"]);
});

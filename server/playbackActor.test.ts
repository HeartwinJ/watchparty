// "Alex paused": the others hear who played or paused, and the one who did it doesn't get their own action back.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mp4";
let app: TestApp;
let roomId: string;
let alex: Person;
let sam: Person;
let kim: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  alex = await app.connect(browser, roomId);
  sam = await app.connect(await app.guest(roomId), roomId);
  kim = await app.connect(await app.guest(roomId), roomId);
  alex.emit("CMD:host", VIDEO);
  sam.emit("CMD:name", "Sam");
  await app.settle();
  app.people.forEach((p) => p.clear());
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

it.each([
  ["CMD:pause", "REC:pause", [] as unknown[], true],
  // The video comes first, as older pages expect
  ["CMD:play", "REC:play", [VIDEO], false],
])("%s tells the others who did it", async (command, event, args, paused) => {
  sam.emit(command);
  await app.settle();
  for (const p of [alex, kim]) {
    expect(p.log.filter((e) => e.event === event)).toEqual([
      { event, args: [...args, { id: sam.clientId, name: "Sam" }] },
    ]);
  }
  expect(sam.got(event)).toEqual([]);
  expect(app.room(roomId).paused).toBe(paused);
});

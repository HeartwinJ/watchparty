// Play, pause and seek in a room of three: the others hear who did it, the one who did it doesn't get it back, and a
// seek isn't undone by positions from before it.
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
  app = await startApp({ clock: true });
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

it("a seek clears everyone's old positions, and ones sent before it arrived don't count", async () => {
  await app.advance(1100);
  for (const p of [alex, sam, kim]) {
    p.emit("CMD:ts", 120);
  }
  await app.settle();
  app.people.forEach((p) => p.clear());
  sam.emit("CMD:seek", 10);
  await app.settle();
  for (const p of [alex, sam, kim]) {
    expect(p.got("REC:tsMap")).toEqual([{}]);
  }
  expect([alex, sam, kim].map((p) => p.got("REC:seek"))).toEqual([
    [10],
    [],
    [10],
  ]);
  alex.emit("CMD:ts", 121);
  await app.settle();
  expect(app.room(roomId).videoTS).toBe(10);
  await app.advance(1100);
  alex.emit("CMD:ts", 11);
  await app.settle();
  expect(app.room(roomId).videoTS).toBe(11);
});

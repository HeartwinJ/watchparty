// Pick together's time limit after a match, when people want to keep looking.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const MINUTE = 60_000;

let app: TestApp;
let owner: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  const roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  owner.emit("CMD:host", "https://example.com/now.mp4");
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
  await app.settle();
  // Both like the same film
  const { id } = owner.got<PickDeck>("REC:pickDeck").flatMap((d) => d.cards)[0];
  for (const p of [owner, guest]) {
    p.emit("CMD:pick", { action: "swipe", id, vote: "yes" });
  }
  await app.settle();
  expect(guest.last("REC:pick")).toMatchObject({ status: "matched" });
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const state = () => guest.last("REC:pick");

it("keep swiping after it ran out gives a fresh one", async () => {
  await app.jump(state().deadline - Date.now() + MINUTE);
  owner.emit("CMD:pick", { action: "continue" });
  await app.settle();
  await app.advance(3000);
  expect(state()).toMatchObject({ status: "active" });
  expect(state().deadline - Date.now()).toBeGreaterThan(9 * MINUTE);
  // And that one ends like the first
  await app.jump(state().deadline - Date.now());
  expect(state()).toMatchObject({ status: "shortlist" });
});

it("keep swiping before it ran out keeps the time that's left", async () => {
  const { deadline } = state();
  await app.jump(4 * MINUTE);
  owner.emit("CMD:pick", { action: "continue" });
  await app.settle();
  expect(state()).toMatchObject({ status: "active", deadline });
});

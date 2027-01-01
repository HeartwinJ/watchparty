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

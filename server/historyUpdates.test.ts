// The watch history staying true to what the room did: finished or not, and open History tabs after Home changed it.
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
let browser: Browser;
let roomId: string;
let owner: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const history = async () =>
  (await browser.get("/history")).json as RoomHistoryItem[];

describe("a video that ended", () => {
  async function playToTheEnd() {
    owner.emit("CMD:host", VIDEO);
    owner.emit("CMD:duration", 3600);
    await app.settle();
    await app.advance(1100);
    owner.emit("CMD:ts", 3600);
    owner.emit("CMD:playlistNext", VIDEO);
    owner.emit("CMD:pause");
    await app.settle();
    expect((await history())[0]).toMatchObject({ finished: true });
  }

  it("is unfinished again after seeking back", async () => {
    await playToTheEnd();
    owner.emit("CMD:seek", 600);
    owner.emit("CMD:pause");
    await app.settle();
    expect((await history())[0]).toMatchObject({
      position: 600,
      finished: false,
    });
  });

  it("is still finished when the seek stays near the end", async () => {
    await playToTheEnd();
    owner.emit("CMD:seek", 3500);
    owner.emit("CMD:pause");
    await app.settle();
    expect((await history())[0]).toMatchObject({
      position: 3500,
      finished: true,
    });
  });
});

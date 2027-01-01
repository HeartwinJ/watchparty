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

  it.each([
    ["played to its end", 3600],
    ["nearly did", 3500],
  ])("that %s is unfinished again at its very start", async (_how, at) => {
    owner.emit("CMD:host", VIDEO);
    owner.emit("CMD:duration", 3600);
    await app.settle();
    await app.advance(1100);
    owner.emit("CMD:ts", at);
    if (at === 3600) {
      owner.emit("CMD:playlistNext", VIDEO);
    }
    owner.emit("CMD:pause");
    await app.settle();
    expect((await history())[0]).toMatchObject({ finished: true });
    owner.emit("CMD:seek", 4);
    await app.settle();
    expect((await history())[0]).toMatchObject({
      position: 4,
      finished: false,
    });
  });

  it("stays finished when it's only started again", async () => {
    await playToTheEnd();
    owner.emit("CMD:host", VIDEO);
    owner.emit("CMD:seek", 4);
    owner.emit("CMD:pause");
    await app.settle();
    expect((await history())[0]).toMatchObject({ finished: true });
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

describe("history changed from Home", () => {
  const meta = {
    source: "aiostreams",
    type: "series",
    id: "tt0903747:2:4",
    imdbId: "tt0903747",
    season: 2,
    episode: 4,
    title: "Breaking Bad",
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  };

  /** Watches something for a while, pauses and opens the History tab */
  async function watchWithTabOpen(withMeta = false) {
    owner.emit("CMD:host", VIDEO);
    if (withMeta) {
      owner.emit("CMD:videoMeta", { url: VIDEO, meta });
    }
    await app.settle();
    await app.advance(1100);
    owner.emit("CMD:ts", 100);
    owner.emit("CMD:pause");
    owner.emit("CMD:historyList");
    await app.settle();
    await app.advance(1000);
    expect(owner.last<RoomHistoryInfo>("REC:history")!.items).toHaveLength(1);
    owner.clear();
    return (await history())[0].id;
  }
  const tab = async (person = owner) => {
    await app.advance(1000);
    return person.last<RoomHistoryInfo>("REC:history")?.items;
  };

  it("deleting an entry takes it out of the open tab", async () => {
    const id = await watchWithTabOpen();
    expect((await browser.delete(`/history/${id}`)).status).toBe(204);
    expect(await tab()).toEqual([]);
  });

  it("deleting a series does too", async () => {
    await watchWithTabOpen(true);
    const reply = await browser.delete("/history/series/meta:tt0903747");
    expect(reply.status).toBe(204);
    expect(await tab()).toEqual([]);
  });

  it("resuming elsewhere moves the entry from one open tab to the other", async () => {
    const id = await watchWithTabOpen();
    const other = await app.createRoom(browser);
    const there = await app.connect(browser, other);
    there.emit("CMD:historyList");
    await app.settle();
    const reply = await browser.post(`/history/${id}/resume`, {
      roomId: other.slice(1),
    });
    expect(reply.status).toBe(200);
    expect(await tab()).toEqual([]);
    expect(await tab(there)).toMatchObject([{ title: "movie.mp4" }]);
  });

  it("resuming in a new room takes it out of the old room's tab", async () => {
    const id = await watchWithTabOpen();
    await browser.post(`/history/${id}/resume`);
    expect(await tab()).toEqual([]);
  });

  it("resuming a series shows up in the open tab of the room it starts in", async () => {
    await watchWithTabOpen(true);
    const other = await app.createRoom(browser);
    const there = await app.connect(browser, other);
    there.emit("CMD:historyList");
    await app.settle();
    there.clear();
    const reply = await browser.post("/history/series/meta:tt0903747/resume", {
      roomId: other.slice(1),
    });
    expect(reply.status).toBe(200);
    await app.advance(600);
    expect(there.got("REC:history")).toHaveLength(1);
    // Listed once the room's first save there is through
    await app.advance(2000);
    expect(await tab(there)).toMatchObject([{ title: "Breaking Bad" }]);
  });

  it("does nothing for rooms that aren't loaded", async () => {
    const id = await watchWithTabOpen();
    await app.leave(owner);
    app.room(roomId).destroy();
    app.ctx.rooms.delete(roomId);
    expect((await browser.delete(`/history/${id}`)).status).toBe(204);
    expect(app.ctx.rooms.has(roomId)).toBe(false);
  });
});

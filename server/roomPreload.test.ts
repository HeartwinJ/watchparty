// Rooms that start with a video or a queue (POST /createRoom, resuming from Home): everything a chosen video gets in
// a room must work there too, and survive a restart before anyone joins.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import { startApp, stopApps, type TestApp } from "./test/harness.ts";

const YT = "https://www.youtube.com/watch?v=aaaaaaaaaaa";

let app: TestApp;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

describe("a room created with a video", () => {
  const segment: SponsorSegment = {
    uuid: "seg1",
    category: "sponsor",
    start: 30,
    end: 60,
  };
  const plays = () =>
    app.db
      .prepare("SELECT roomId, title FROM usage_plays ORDER BY id")
      .all()
      .map((r) => ({ ...r }));

  it("looks up its SponsorBlock segments and skips them", async () => {
    const segments = vi.fn(async () => [segment]);
    Room.sponsorBlock = { segments };
    const browser = await app.owner();
    const roomId = await app.createRoom(browser, { video: YT });
    expect(segments.mock.calls).toEqual([["aaaaaaaaaaa"]]);
    const owner = await app.connect(browser, roomId);
    expect(owner.last("REC:sponsorSegments")).toMatchObject({
      segments: [segment],
    });
    owner.emit("CMD:sponsorSkip", { uuid: "seg1" });
    await app.settle();
    expect(owner.last("REC:seek")).toBe(60);
  });

  it("counts as a play on the admin page", async () => {
    const roomId = await app.createRoom(await app.owner(), {
      video: "https://example.com/movie.mp4",
    });
    expect(plays()).toEqual([{ roomId, title: "movie.mp4" }]);
  });

  it("resuming into a new room does both too", async () => {
    const browser = await app.owner();
    const first = await app.createRoom(browser);
    const owner = await app.connect(browser, first);
    owner.emit("CMD:host", YT);
    await app.settle();
    await app.advance(1100);
    owner.emit("CMD:ts", 100);
    owner.emit("CMD:pause");
    await app.settle();
    const segments = vi.fn(async () => [segment]);
    Room.sponsorBlock = { segments };
    const [entry] = (await browser.get("/history")).json;
    const { json } = await browser.post(`/history/${entry.id}/resume`);
    expect(segments).toHaveBeenCalledTimes(1);
    expect(plays().map((p) => p.roomId)).toEqual([first, "/" + json.roomId]);
  });
});

describe("a room created with a queue", () => {
  it("is saved with the whole queue before anyone joins", async () => {
    const urls = ["a", "b", "c"].map((n) => `https://example.com/${n}.mp4`);
    const roomId = await app.createRoom(await app.owner(), { playlist: urls });
    await vi.waitFor(() =>
      expect(app.room(roomId).playlist.map((v) => v.url)).toEqual(
        urls.slice(1),
      ),
    );
    const saved = app.saved(roomId);
    expect(saved.video).toBe(urls[0]);
    expect(saved.playlist.map((v: PlaylistVideo) => v.url)).toEqual(
      urls.slice(1),
    );
  });
});

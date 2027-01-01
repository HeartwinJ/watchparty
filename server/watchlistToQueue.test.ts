// Watch later's "Add to queue" with a slow title lookup: the link is always in the list or in the queue, never lost
// and never in the queue twice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUEUE_MAX } from "./room/queue.ts";
import { addWatchlistLink, listWatchlist } from "./utils/watchlistStore.ts";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const LINK = `https://www.youtube.com/watch?v=${"s".repeat(11)}`;

let app: TestApp;
let roomId: string;
let sam: Person;
let userId: string;
let itemId: string;
let lookups: (() => void)[];

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  lookups = [];
  setYoutubeClient({
    apiKey: "test-key",
    fetchFn: (() =>
      new Promise<Response>((resolve) => {
        lookups.push(() =>
          resolve(
            Response.json({
              items: [{ id: "s".repeat(11), snippet: { title: "Saved" } }],
            }),
          ),
        );
      })) as unknown as typeof fetch,
  });
  const browser = await app.member("sam");
  userId = browser.userId;
  roomId = await app.createRoom(browser);
  sam = await app.connect(browser, roomId);
  sam.emit("CMD:host", "https://example.com/now.mp4");
  itemId = addWatchlistLink(app.db, userId, {
    url: LINK,
    title: "Saved",
    poster: null,
  }).item!.id;
  await app.settle();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const queueIt = async () => {
  const before = lookups.length;
  sam.emit("CMD:watchlist", { action: "queue", id: itemId });
  await vi.waitFor(() => expect(lookups).toHaveLength(before + 1));
};
const answer = async () => {
  lookups.forEach((resolve) => resolve());
  await new Promise((r) => setTimeout(r, 20));
  await app.settle();
};
const saved = () => listWatchlist(app.db, userId).map((i) => i.id);
const queued = () =>
  app.room(roomId).playlist.filter((v) => v.url === LINK).length;

describe("Watch later: Add to queue", () => {
  it("moves the link from the list to the queue", async () => {
    await queueIt();
    await answer();
    expect(queued()).toBe(1);
    expect(saved()).toEqual([]);
    expect(sam.last("REC:watchlist")).toEqual([]);
  });

  it("keeps the link when the queue filled up during the lookup", async () => {
    await queueIt();
    const { playlist } = app.room(roomId);
    while (playlist.length < QUEUE_MAX) {
      playlist.push({ name: "x", url: "https://example.com/x" } as never);
    }
    await answer();
    expect(queued()).toBe(0);
    expect(saved()).toEqual([itemId]);
    expect(sam.last("errorMessage")).toMatch(/queue is full/);
  });

  it("keeps the link when the room is deleted during the lookup", async () => {
    await queueIt();
    app.room(roomId).deleteRoom(null);
    await answer();
    expect(saved()).toEqual([itemId]);
  });

  it("queues it once when pressed twice", async () => {
    await queueIt();
    await queueIt();
    await answer();
    expect(queued()).toBe(1);
    expect(saved()).toEqual([]);
  });

  it("doesn't queue a link that was removed from the list meanwhile", async () => {
    await queueIt();
    sam.emit("CMD:watchlist", { action: "remove", id: itemId });
    await app.settle();
    await answer();
    expect(queued()).toBe(0);
    expect(saved()).toEqual([]);
  });
});

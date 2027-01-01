// Watch later in a room is the account's own: nobody else in the room gets it, and no URL ends up in what's stored as
// a title or sent out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listWatchlist } from "./utils/watchlistStore.ts";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const LINK = "https://files.example.com/private-folder/clip.mp4?token=SECRET";
const PLAYBACK =
  "https://aio.example.com/api/v1/debrid/playback/SECRETBLOB/Movie.mkv";

let app: TestApp;
let roomId: string;
let ownerBrowser: Browser;
let sam: Person;
let samId: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  app = await startApp({ config: { GHOST_SPECTATE: true } });
  ownerBrowser = await app.owner();
  const browser = await app.member("sam");
  samId = browser.userId;
  roomId = await app.createRoom(browser);
  sam = await app.connect(browser, roomId);
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const visible = { query: { visible: "1" } };
const send = async (p: Person, cmd: object) => {
  p.emit("CMD:watchlist", cmd);
  await app.settle();
};
const events = (p: Person) =>
  p.log.map((e) => e.event).filter((e) => e.startsWith("REC:watchlist"));

it("goes to every tab of the account, and to nobody else", async () => {
  const tab = await app.connect(sam.browser, roomId);
  const owner = await app.connect(ownerBrowser, roomId, visible);
  const guest = await app.connect(await app.guest(roomId), roomId);
  const everyone = [sam, tab, owner, guest];
  everyone.forEach((p) => p.clear());
  await send(sam, { action: "addLink", url: LINK, name: "Clip" });
  expect(everyone.map(events)).toEqual([
    ["REC:watchlist"],
    ["REC:watchlist"],
    [],
    [],
  ]);
  // Opening a title answers only the tab that asked
  const item = { type: "movie", catalogId: "tt0111161", title: "Film" };
  await send(sam, { action: "add", item });
  const film = listWatchlist(app.db, samId).find((i) => i.kind === "title")!;
  everyone.forEach((p) => p.clear());
  await send(sam, { action: "open", id: film.id });
  expect(everyone.map(events)).toEqual([["REC:watchlistOpen"], [], [], []]);
});

it("doesn't reach a ghost, not even one of the same account", async () => {
  const owner = await app.connect(ownerBrowser, roomId, visible);
  const ghost = await app.connect(ownerBrowser, roomId);
  expect(ghost.last("REC:ghost")).toEqual({ active: true });
  await send(owner, { action: "addLink", url: LINK, name: "Clip" });
  expect(owner.last<WatchlistItem[]>("REC:watchlist")).toHaveLength(1);
  expect(events(ghost)).toEqual([]);
});

describe("a link whose name is a URL", () => {
  it.each([
    PLAYBACK,
    LINK,
    `HTTPS://aio.example.com/playback/SECRETBLOB`,
    `  ${PLAYBACK}`,
    "stremio:///detail/SECRET",
  ])("is stored under a short safe name (%s)", async (name) => {
    await send(sam, { action: "addLink", url: LINK, name });
    expect(listWatchlist(app.db, samId).map((i) => i.title)).toEqual([
      "clip.mp4",
    ]);
    const sent = JSON.stringify(sam.log);
    expect(sent).not.toMatch(/SECRET|private-folder/);
    expect((await sam.browser.get("/watchlist")).text).not.toMatch(
      /SECRET|private-folder|https?:/,
    );
  });

  it("refuses a playback link altogether", async () => {
    await send(sam, { action: "addLink", url: PLAYBACK, name: "Movie" });
    expect(listWatchlist(app.db, samId)).toEqual([]);
  });
});

it("a room deleted while a link's title is looked up stays gone", async () => {
  let answer = () => {};
  let asked = false;
  setYoutubeClient({
    apiKey: "test-key",
    fetchFn: (() =>
      new Promise<Response>((resolve) => {
        asked = true;
        answer = () => resolve(Response.json({ items: [] }));
      })) as unknown as typeof fetch,
  });
  sam.emit("CMD:watchlist", {
    action: "addLink",
    url: `https://www.youtube.com/watch?v=${"z".repeat(11)}`,
  });
  await vi.waitFor(() => expect(asked).toBe(true));
  app.room(roomId).deleteRoom(null);
  answer();
  await new Promise((r) => setTimeout(r, 20));
  expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  expect(listWatchlist(app.db, samId)).toEqual([]);
});

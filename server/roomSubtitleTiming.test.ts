// A room's subtitles over real sockets: the subtitle itself, its timing (kept per title), the chat line about it, and
// room auto-sync (one viewer computes it for everyone). The auto-sync rules are in subtitleAutoSync.test.ts.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Room } from "./room.ts";
import { getSubtitleTiming } from "./utils/db.ts";
import { subtitleOffsetKey } from "./utils/subtitleOffset.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const V = "https://cdn.example.com/movie.mkv";
const OTHER = "https://cdn.example.com/other.mkv";
const KEY = "room:/subtitle/abc";
const episode = (n: number): VideoMeta => ({
  source: "aiostreams",
  type: "series",
  id: `tt0903747:1:${n}`,
  imdbId: "tt0903747",
  season: 1,
  episode: n,
  title: "Breaking Bad",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
});

let app: TestApp;
let hostBrowser: Browser;
let roomId: string;
let host: Person;
let ann: Person;
let ben: Person;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  hostBrowser = await app.owner();
});
beforeEach(async () => {
  app.db.exec("DELETE FROM subtitle_offsets");
  roomId = await app.createRoom(hostBrowser);
  host = await app.connect(hostBrowser, roomId);
  ann = await app.connect(await app.guest(roomId), roomId);
  ben = await app.connect(await app.guest(roomId), roomId);
  await send(ann, "CMD:name", "Ann");
  await send(host, "CMD:host", V);
  clearAll();
});
afterEach(() => app.clearRooms());
afterAll(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clearAll = () => app.people.forEach((p) => p.clear());
async function send(p: Person, event: string, ...args: unknown[]) {
  p.emit(event, ...args);
  await app.settle();
}
const timingOf = (p: Person) => {
  const { subtitleOffset, subtitleScale } = p.last<HostState>("REC:host")!;
  return { offset: subtitleOffset, scale: subtitleScale };
};
const savedTiming = (video: string, meta?: VideoMeta) =>
  getSubtitleTiming(app.db, subtitleOffsetKey(video, meta)!);
/** What chat says about the timing, as [who, cmd, msg] */
const timingLines = (p: Person) =>
  p.lines().filter(([, cmd]) => cmd.startsWith("subtitle"));

describe("the room's subtitle", () => {
  it("goes to everyone, and to people who join later, until the video changes", async () => {
    await send(ann, "CMD:subtitle", "/subtitle/abc");
    for (const p of [host, ann, ben]) {
      expect(p.got("REC:subtitle")).toEqual(["/subtitle/abc"]);
    }
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.last<HostState>("REC:host")!.subtitle).toBe("/subtitle/abc");
    await send(ann, "CMD:subtitle", "");
    expect(ben.last("REC:subtitle")).toBe("");

    await send(ann, "CMD:subtitle", "/subtitle/abc");
    await send(ben, "CMD:host", OTHER);
    expect(ann.last<HostState>("REC:host")!.subtitle).toBe("");
  });

  it("ignores something that isn't a subtitle link", async () => {
    await send(ann, "CMD:subtitle", "x".repeat(10_001));
    await send(ann, "CMD:subtitle", { url: "x" });
    await send(ann, "CMD:subtitle", null);
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
    await send(ann, "CMD:subtitle", "x".repeat(10_000));
    expect(ben.got("REC:subtitle")).toHaveLength(1);
  });

  it("an uploaded file can be loaded by everyone in the room", async () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nHëllo\n";
    const upload = await fetch(`${app.base}/subtitle`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Cookie: ann.browser.cookie },
      body: srt,
    });
    const { hash } = (await upload.json()) as { hash: string };
    await send(ann, "CMD:subtitle", `/subtitle/${hash}`);
    const r = await ben.browser.get(ben.last("REC:subtitle")!);
    expect(r.status).toBe(200);
    expect(r.text).toBe(srt);
    expect((await app.browser().get(`/subtitle/${hash}`)).status).toBe(401);
  });
});

describe("subtitle timing", () => {
  it("set by one person reaches the others, rounded, with their name", async () => {
    await send(ann, "CMD:subtitleOffset", 0.32);
    const change = {
      offset: 0.3,
      scale: 1,
      actor: { id: ann.clientId, name: "Ann" },
    };
    expect(host.heard()).toEqual([
      { event: "REC:subtitleOffset", args: [change] },
    ]);
    expect(ben.got("REC:subtitleOffset")).toEqual([change]);
    // Their own player already did it
    expect(ann.events()).toEqual([]);

    // Any offset a video could need; beyond ±24 h is clamped
    for (const [sent, shown] of [
      [-45.5, -45.5],
      [3600, 3600],
      [1e12, 86400],
      [-1e12, -86400],
    ]) {
      await send(ann, "CMD:subtitleOffset", sent);
      expect(ben.last("REC:subtitleOffset").offset).toBe(shown);
    }
  });

  it("keeps a frame-rate correction when the offset is nudged, and Reset clears both", async () => {
    await send(ann, "CMD:subtitleTiming", { offset: 2.349, scale: 0.95904 });
    expect(ben.last("REC:subtitleOffset")).toMatchObject({
      offset: 2.35,
      scale: 0.95904,
    });
    await send(host, "CMD:subtitleOffset", 2.45);
    expect(ben.last("REC:subtitleOffset")).toMatchObject({
      offset: 2.45,
      scale: 0.95904,
    });
    expect(savedTiming(V)).toEqual({ offset: 2.45, scale: 0.95904 });
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(timingOf(late)).toEqual({ offset: 2.45, scale: 0.95904 });

    await send(ann, "CMD:subtitleTiming", { offset: 0, scale: 1 });
    expect(ben.last("REC:subtitleOffset")).toMatchObject({
      offset: 0,
      scale: 1,
    });
    expect(savedTiming(V)).toBeUndefined();
  });

  it("ignores malformed or impossible timings", async () => {
    for (const bad of ["1", null, { offset: 1 }, NaN, [1]]) {
      await send(ann, "CMD:subtitleOffset", bad);
    }
    for (const bad of [
      { offset: 1, scale: 1.5 },
      { offset: 1, scale: 0.5 },
      { offset: 1 },
      { offset: "1", scale: 1 },
      3,
    ]) {
      await send(ann, "CMD:subtitleTiming", bad);
    }
    await app.advance(2000);
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
    expect(savedTiming(V)).toBeUndefined();
  });

  it("is announced once it stops changing, as its last value", async () => {
    await send(ann, "CMD:subtitleOffset", 0.1);
    await app.advance(1000);
    await send(ann, "CMD:subtitleOffset", 0.2);
    await app.advance(1000);
    expect(timingLines(ben)).toEqual([]);
    await app.advance(1000);
    expect(timingLines(ben)).toEqual([[ann.clientId, "subtitleOffset", "0.2"]]);

    await send(ann, "CMD:subtitleTiming", { offset: -1, scale: 1.04271 });
    await app.advance(2000);
    expect(JSON.parse(timingLines(ben)[1][2]!)).toEqual({
      offset: -1,
      scale: 1.04271,
    });
  });

  it("from someone's own auto-sync is announced as that; a nudge afterwards isn't", async () => {
    const wand = { offset: 3.2, scale: 1, auto: true };
    await send(ann, "CMD:subtitleTiming", wand);
    expect(ben.last("REC:subtitleOffset")).toMatchObject(wand);
    await app.advance(2000);
    expect(timingLines(ben)).toEqual([
      [ann.clientId, "subtitleAutoSync", "3.2"],
    ]);
    // `auto` must be exactly true
    await send(ann, "CMD:subtitleTiming", {
      offset: 3.3,
      scale: 1,
      auto: "yes",
    });
    expect(ben.last("REC:subtitleOffset")).not.toHaveProperty("auto");
    await app.advance(2000);
    expect(timingLines(ben)[1]).toEqual([
      ann.clientId,
      "subtitleOffset",
      "3.3",
    ]);
  });

  it("isn't announced on the next video, or in a room that's gone", async () => {
    await send(ann, "CMD:subtitleOffset", 1.5);
    await send(host, "CMD:host", OTHER);
    await app.advance(3000);
    expect(timingLines(ben)).toEqual([]);

    await send(ann, "CMD:subtitleOffset", 2);
    const room = app.room(roomId);
    const { chat } = room;
    const lines = chat.length;
    await send(host, "CMD:deleteRoom");
    await app.advance(3000);
    expect(room.chat).toHaveLength(lines);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  });
});

describe("remembering the timing", () => {
  it("per video: another one starts without, the first gets its own back", async () => {
    await send(ann, "CMD:subtitleTiming", { offset: -1.5, scale: 1.001 });
    await send(host, "CMD:host", OTHER);
    expect(timingOf(ben)).toEqual({ offset: 0, scale: 1 });
    await send(ann, "CMD:subtitleOffset", 7);
    await send(host, "CMD:host", V);
    expect(timingOf(ben)).toEqual({ offset: -1.5, scale: 1.001 });
  });

  it("in any room, also one started with the video", async () => {
    await send(ann, "CMD:subtitleOffset", 1.5);
    const second = await app.createRoom(hostBrowser, { video: V });
    const there = await app.connect(hostBrowser, second);
    expect(timingOf(there)).toEqual({ offset: 1.5, scale: 1 });
  });

  it("for a YouTube video, whichever form its link has", async () => {
    await send(host, "CMD:host", "https://youtu.be/aqz-KE-bpKQ");
    await send(ann, "CMD:subtitleOffset", 1.5);
    const second = await app.createRoom(hostBrowser, {
      video: "https://youtu.be/aqz-KE-bpKQ",
    });
    const there = await app.connect(hostBrowser, second);
    expect(timingOf(there)).toEqual({ offset: 1.5, scale: 1 });
  });

  it("a scale without an offset is worth keeping too", async () => {
    await send(ann, "CMD:subtitleTiming", { offset: 0, scale: 1.04 });
    expect(savedTiming(V)).toEqual({ offset: 0, scale: 1.04 });
    await send(host, "CMD:host", OTHER);
    await send(host, "CMD:host", V);
    expect(timingOf(ben)).toEqual({ offset: 0, scale: 1.04 });
  });

  it("per episode, whatever link plays it", async () => {
    await send(host, "CMD:videoMeta", { url: V, meta: episode(1) });
    await send(ann, "CMD:subtitleOffset", 2);
    expect(savedTiming(V, episode(1))).toEqual({ offset: 2, scale: 1 });
    expect(savedTiming(V)).toBeUndefined();

    // Another link, which only says which episode it is a moment later
    await send(host, "CMD:host", OTHER);
    expect(timingOf(ben)).toEqual({ offset: 0, scale: 1 });
    clearAll();
    await send(host, "CMD:videoMeta", { url: OTHER, meta: episode(1) });
    for (const p of [host, ann, ben]) {
      expect(p.got("REC:subtitleOffset")).toEqual([{ offset: 2, scale: 1 }]);
    }
    // The next episode has its own
    clearAll();
    await send(host, "CMD:videoMeta", { url: OTHER, meta: episode(2) });
    expect(ben.got("REC:subtitleOffset")).toEqual([{ offset: 0, scale: 1 }]);
    // From the queue, the episode is known from the start
    await send(host, "CMD:playlistAdd", {
      url: V,
      name: "E1",
      meta: episode(1),
    });
    await send(host, "CMD:playlistNext", OTHER);
    expect(timingOf(ben)).toEqual({ offset: 2, scale: 1 });
  });

  it("not for a screen share", async () => {
    await send(ann, "CMD:joinScreenShare", { file: false });
    await send(ben, "CMD:subtitleOffset", 3);
    expect(host.last("REC:subtitleOffset").offset).toBe(3);
    expect(app.dump().subtitle_offsets).toEqual([]);
  });

  it("and damaged saved values count as none", async () => {
    await send(ann, "CMD:subtitleOffset", 1);
    app.db.exec(
      "UPDATE subtitle_offsets SET offset = 'x', scale = 40 WHERE offset = 1",
    );
    await send(host, "CMD:host", OTHER);
    await send(host, "CMD:host", V);
    expect(timingOf(ben)).toEqual({ offset: 0, scale: 1 });

    const loaded = new Room(
      app.ctx.io,
      app.db,
      "/damaged",
      JSON.stringify({
        video: "",
        subtitleOffset: "lots",
        subtitleScale: 7,
        access: {},
      }),
    );
    expect(loaded.getHostState()).toMatchObject({
      subtitleOffset: 0,
      subtitleScale: 1,
    });
    loaded.destroy();
  });

  it("with the room, when it comes back from the database", async () => {
    await send(ann, "CMD:subtitleTiming", { offset: 2.5, scale: 1.001 });
    await send(ann, "CMD:subtitle", "/subtitle/abc");
    app.db.exec("DELETE FROM subtitle_offsets");
    await app.unload(roomId);
    const again = await app.connect(hostBrowser, roomId);
    expect(timingOf(again)).toEqual({ offset: 2.5, scale: 1.001 });
    expect(again.last<HostState>("REC:host")!.subtitle).toBe("/subtitle/abc");
  });

  it("failing to read or save it doesn't stop anything", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    app.db.exec("ALTER TABLE subtitle_offsets RENAME TO broken");
    try {
      await send(ann, "CMD:subtitleOffset", 1);
      expect(ben.last("REC:subtitleOffset").offset).toBe(1);
      await send(host, "CMD:host", OTHER);
      expect(timingOf(ben)).toEqual({ offset: 0, scale: 1 });
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        "failed to save subtitle offset:",
        "failed to load subtitle offset:",
      ]);
    } finally {
      app.db.exec("ALTER TABLE broken RENAME TO subtitle_offsets");
      warn.mockRestore();
    }
  });
});

describe("room auto-sync", () => {
  const sync = (p: Person, action: string, extra: object = {}) =>
    send(p, "CMD:subtitleSync", { action, video: V, key: KEY, ...extra });
  const synced = (p: Person) => p.got<SubtitleSyncEvent>("REC:subtitleSync");
  const by = () => ({ id: ann.clientId, name: "Ann" });

  beforeEach(async () => {
    await send(host, "CMD:roomSettings", { autoSyncSubtitles: true });
    clearAll();
  });

  it("one viewer computes it, everyone gets the result", async () => {
    await sync(ann, "claim");
    const running = { status: "running", video: V, key: KEY, by: by() };
    for (const p of [host, ann, ben]) {
      expect(synced(p)).toEqual([running]);
    }
    clearAll();
    await sync(ben, "claim");
    expect(synced(ben)).toEqual([
      { status: "denied", video: V, key: KEY, reason: "busy" },
    ]);
    expect(ann.events()).toEqual([]);
    expect(host.events()).toEqual([]);

    // Only the one computing it may answer
    await sync(ben, "result", { offset: 9 });
    await sync(ben, "failed");
    expect(host.events()).toEqual([]);

    clearAll();
    await sync(ann, "result", { offset: 2.349, confidence: 0.6 });
    for (const p of [host, ann, ben]) {
      expect(p.got("REC:subtitleOffset")).toEqual([
        { offset: 2.35, scale: 1, actor: by(), auto: true },
      ]);
      expect(synced(p)).toEqual([
        { status: "done", video: V, key: KEY, by: by(), offset: 2.35 },
      ]);
      expect(timingLines(p)).toEqual([
        [ann.clientId, "subtitleAutoSync", "2.35"],
      ]);
    }
    expect(savedTiming(V)).toEqual({ offset: 2.35, scale: 1 });

    // Done for this subtitle; another one may still be synced
    clearAll();
    await sync(ben, "claim");
    expect(synced(ben)).toMatchObject([{ status: "denied", reason: "done" }]);
    await sync(ben, "claim", { key: "track:0:en:" });
    expect(synced(ann)).toMatchObject([
      { status: "running", key: "track:0:en:" },
    ]);
  });

  it("with a frame-rate correction", async () => {
    await sync(ann, "claim");
    await sync(ann, "result", { offset: -1.2, scale: 0.959041 });
    expect(ben.last("REC:subtitleOffset")).toMatchObject({
      offset: -1.2,
      scale: 0.959041,
      auto: true,
    });
    expect(synced(ben).at(-1)).toMatchObject({
      offset: -1.2,
      scale: 0.959041,
    });
    expect(savedTiming(V)).toEqual({ offset: -1.2, scale: 0.959041 });
  });

  it("no match ends it without touching the timing", async () => {
    await sync(ann, "claim");
    clearAll();
    await sync(ann, "result", { offset: null });
    expect(synced(ben)).toEqual([
      { status: "done", video: V, key: KEY, by: by(), offset: null },
    ]);
    expect(ben.events()).toEqual(["REC:subtitleSync"]);
  });

  it("an offset set by hand always wins", async () => {
    // Before
    await send(ben, "CMD:subtitleOffset", 1.5);
    clearAll();
    await sync(ann, "claim");
    expect(synced(ann)).toEqual([
      { status: "denied", video: V, key: KEY, reason: "manual" },
    ]);
    expect(ben.events()).toEqual([]);

    // During
    await send(host, "CMD:host", OTHER);
    await sync(ann, "claim", { video: OTHER });
    await send(ben, "CMD:subtitleOffset", -0.5);
    clearAll();
    await sync(ann, "result", { video: OTHER, offset: 4 });
    expect(ben.got("REC:subtitleOffset")).toEqual([]);
    expect(synced(ben)).toMatchObject([{ status: "done", offset: null }]);
    expect(savedTiming(OTHER)).toEqual({ offset: -0.5, scale: 1 });

    // Saved earlier, and back with the video or with its metadata
    await send(host, "CMD:host", V);
    await sync(ann, "claim");
    expect(synced(ann).at(-1)).toMatchObject({ reason: "manual" });
  });

  it("an offset that comes back with the episode's metadata counts as set by hand", async () => {
    await send(host, "CMD:videoMeta", { url: V, meta: episode(1) });
    await send(ann, "CMD:subtitleOffset", 2);
    await send(host, "CMD:host", OTHER);
    await sync(ann, "claim", { video: OTHER });
    await send(host, "CMD:videoMeta", { url: OTHER, meta: episode(1) });
    clearAll();
    await sync(ann, "result", { video: OTHER, offset: 9 });
    expect(synced(ben)).toMatchObject([{ status: "done", offset: null }]);
    expect(app.room(roomId).subtitleOffset).toBe(2);
  });

  it("is off unless the room has it on, also when turned off meanwhile", async () => {
    await sync(ann, "claim");
    await send(host, "CMD:roomSettings", { autoSyncSubtitles: false });
    clearAll();
    await sync(ann, "result", { offset: 4 });
    expect(ben.got("REC:subtitleOffset")).toEqual([]);
    expect(synced(ben)).toMatchObject([{ status: "done", offset: null }]);
    await sync(ben, "claim", { key: "other" });
    expect(synced(ben).at(-1)).toMatchObject({
      status: "denied",
      reason: "off",
    });
  });

  it("a new video drops the running job", async () => {
    await sync(ann, "claim");
    await send(host, "CMD:host", OTHER);
    clearAll();
    await sync(ann, "result", { offset: 4 });
    await sync(ann, "failed");
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
    await sync(ben, "claim");
    expect(synced(ben)).toMatchObject([{ status: "denied", reason: "stale" }]);
    await sync(ben, "claim", { video: OTHER });
    expect(synced(ann)).toMatchObject([{ status: "running", video: OTHER }]);
  });

  it("is up for grabs when the one computing it leaves; after three tries it's over", async () => {
    await sync(ann, "claim");
    clearAll();
    await app.leave(ann);
    const released = { status: "released", video: V, key: KEY };
    expect(synced(ben)).toEqual([released]);

    await sync(ben, "claim");
    clearAll();
    await sync(ben, "failed");
    expect(synced(host)).toEqual([released]);

    const cat = await app.connect(await app.guest(roomId), roomId);
    await sync(cat, "claim");
    clearAll();
    await app.leave(cat);
    const over = { status: "done", video: V, key: KEY, offset: null };
    expect(synced(ben)).toEqual([over]);
    await sync(ben, "claim");
    expect(synced(ben).at(-1)).toMatchObject({ reason: "done" });
  });

  it("a third failure is a final answer for everyone", async () => {
    for (const p of [ann, ben, host]) {
      await sync(p, "claim");
      clearAll();
      await sync(p, "failed");
    }
    for (const p of [host, ann, ben]) {
      expect(synced(p)).toEqual([
        { status: "done", video: V, key: KEY, offset: null },
      ]);
    }
  });

  it("a claim without an answer runs out after three minutes", async () => {
    await sync(ann, "claim");
    clearAll();
    await app.advance(3 * 60_000 - 2000);
    expect(synced(ben)).toEqual([]);
    await app.advance(4000);
    for (const p of [host, ann, ben]) {
      expect(synced(p)).toEqual([{ status: "released", video: V, key: KEY }]);
    }
    // Too late; someone else can have it
    await sync(ann, "result", { offset: 3 });
    expect(app.room(roomId).subtitleOffset).toBe(0);
    await sync(ben, "claim");
    expect(synced(ann).at(-1)).toMatchObject({
      status: "running",
      by: { id: ben.clientId },
    });
  });

  it("works after the room comes back from the database, and respects a saved offset", async () => {
    await app.unload(roomId);
    let again = await app.connect(hostBrowser, roomId);
    await sync(again, "claim");
    expect(synced(again)).toMatchObject([{ status: "running" }]);
    await send(again, "CMD:subtitleOffset", 1);
    await app.unload(roomId);
    again = await app.connect(hostBrowser, roomId);
    await sync(again, "claim");
    expect(synced(again)).toMatchObject([
      { status: "denied", reason: "manual" },
    ]);
  });

  it("ignores malformed commands", async () => {
    for (const junk of [null, "claim", { action: "claim", video: V }]) {
      await send(ann, "CMD:subtitleSync", junk);
    }
    await sync(ann, "steal");
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
  });
});

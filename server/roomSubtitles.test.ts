// Subtitles for the whole room: the chosen subtitle, its timing (by hand, per video, in the chat) and the shared
// auto-sync, where one viewer does the work for everyone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "./room.ts";
import { SUBTITLE_SYNC_CLAIM_TTL_MS } from "./subtitleAutoSync.ts";
import { getSubtitleTiming, saveSubtitleTiming } from "./utils/db.ts";
import { subtitleOffsetKey } from "./utils/subtitleOffset.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mkv";
const OTHER = "https://example.com/other.mkv";
const META: VideoMeta = {
  source: "aiostreams",
  type: "movie",
  id: "tt0113277",
  imdbId: "tt0113277",
  season: null,
  episode: null,
  title: "Heat",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
};

let app: TestApp;
let roomId: string;
let room: Room;
let a: Person;
let b: Person;
let c: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  room = app.room(roomId);
  a = await app.connect(browser, roomId);
  b = await app.connect(await app.guest(roomId), roomId);
  c = await app.connect(await app.guest(roomId), roomId);
  a.emit("CMD:name", "Alex");
  a.emit("CMD:host", VIDEO);
  await app.settle();
  clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clear = () => [a, b, c].forEach((p) => p.clear());
const alex = () => ({ id: a.clientId, name: "Alex" });

it("the chosen subtitle reaches everyone, and a joiner; a far too long one nobody", async () => {
  b.emit("CMD:subtitle", "x".repeat(10_001));
  b.emit("CMD:subtitle", "/subtitle/abc");
  await app.settle();
  for (const p of [a, b, c]) {
    expect(p.got("REC:subtitle")).toEqual(["/subtitle/abc"]);
  }
  a.emit("CMD:subtitle", "");
  await app.settle();
  expect(c.last("REC:subtitle")).toBe("");
});

describe("timing by hand", () => {
  const offsets = (p: Person) =>
    p.got("REC:subtitleOffset").map((t) => t.offset);

  it("goes to the others, rounded and within a day", async () => {
    for (const offset of [0.32, 99, -45.5, 1e12, -1e12]) {
      a.emit("CMD:subtitleOffset", offset);
    }
    await app.settle();
    expect(b.got("REC:subtitleOffset")[0]).toEqual({
      offset: 0.3,
      scale: 1,
      actor: alex(),
    });
    expect(offsets(b)).toEqual([0.3, 99, -45.5, 86400, -86400]);
    expect(offsets(a)).toEqual([]);
    expect(room.subtitleOffset).toBe(-86400);
  });

  it("the speed stays when the offset is nudged, and only sane ones are taken", async () => {
    a.emit("CMD:subtitleTiming", { offset: 2.349, scale: 0.95904 });
    a.emit("CMD:subtitleOffset", 2.45);
    for (const bad of [
      { offset: 1, scale: 1.5 },
      { offset: 1, scale: 0.5 },
      { offset: 1 },
      { offset: "1", scale: 1 },
      3,
      null,
    ]) {
      a.emit("CMD:subtitleTiming", bad);
    }
    for (const bad of ["1", null, { offset: 1 }]) {
      a.emit("CMD:subtitleOffset", bad);
    }
    await app.settle();
    expect(b.got("REC:subtitleOffset")).toEqual([
      { offset: 2.35, scale: 0.95904, actor: alex() },
      { offset: 2.45, scale: 0.95904, actor: alex() },
    ]);
  });

  it("belongs to the video: another starts at zero, and it's back with the video", async () => {
    a.emit("CMD:subtitleTiming", { offset: -1.5, scale: 1.04 });
    a.emit("CMD:host", OTHER);
    await app.settle();
    expect(b.last("REC:host")).toMatchObject({
      subtitleOffset: 0,
      subtitleScale: 1,
    });
    a.emit("CMD:host", VIDEO);
    await app.settle();
    const timing = { subtitleOffset: -1.5, subtitleScale: 1.04 };
    expect(b.last("REC:host")).toMatchObject(timing);
    // In another room too
    const second = await app.createRoom(a.browser);
    const there = await app.connect(a.browser, second);
    there.emit("CMD:host", VIDEO);
    await app.settle();
    expect(there.last("REC:host")).toMatchObject(timing);
    // Back to zero isn't worth keeping
    a.emit("CMD:subtitleTiming", { offset: 0, scale: 1 });
    await app.settle();
    expect(
      getSubtitleTiming(app.db, subtitleOffsetKey(VIDEO)!),
    ).toBeUndefined();
  });

  it("a speed alone is kept as well", async () => {
    a.emit("CMD:subtitleTiming", { offset: 0, scale: 1.04 });
    await app.settle();
    expect(getSubtitleTiming(app.db, subtitleOffsetKey(VIDEO)!)).toEqual({
      offset: 0,
      scale: 1.04,
    });
  });

  it("belongs to the title, once the video has one", async () => {
    a.emit("CMD:videoMeta", { url: VIDEO, meta: META });
    a.emit("CMD:subtitleOffset", 3);
    a.emit("CMD:host", OTHER);
    await app.settle();
    clear();
    a.emit("CMD:videoMeta", { url: OTHER, meta: META });
    await app.settle();
    for (const p of [a, b]) {
      expect(p.got("REC:subtitleOffset")).toEqual([{ offset: 3, scale: 1 }]);
    }
  });

  it("one that's damaged in the database, or a failing database, counts as none", async () => {
    const key = subtitleOffsetKey(OTHER)!;
    saveSubtitleTiming(app.db, key, { offset: 2, scale: 1 });
    app.db
      .prepare("UPDATE subtitle_offsets SET offset = ?, scale = ?")
      .run("soon", 99);
    a.emit("CMD:host", OTHER);
    await app.settle();
    expect(room).toMatchObject({ subtitleOffset: 0, subtitleScale: 1 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    app.db.exec("ALTER TABLE subtitle_offsets RENAME TO gone");
    a.emit("CMD:host", VIDEO);
    a.emit("CMD:subtitleOffset", 1);
    await app.settle();
    expect(room).toMatchObject({ video: VIDEO, subtitleOffset: 1 });
    expect(offsets(b)).toEqual([1]);
    expect(warn.mock.calls.map(([m]) => m)).toEqual([
      "failed to load subtitle offset:",
      "failed to save subtitle offset:",
    ]);
    app.db.exec("ALTER TABLE gone RENAME TO subtitle_offsets");
  });
});

describe("the chat line", () => {
  it("is posted once it stops changing, for the last value and person", async () => {
    a.emit("CMD:subtitleOffset", 0.1);
    await app.advance(1000);
    a.emit("CMD:subtitleOffset", 0.2);
    await app.advance(1000);
    b.emit("CMD:subtitleOffset", 0.3);
    await app.advance(1400);
    expect(c.lines()).toEqual([]);
    await app.advance(200);
    expect(c.lines()).toEqual([[b.clientId, "subtitleOffset", "0.3"]]);
  });

  it("has the speed, and says when auto-sync found it", async () => {
    a.emit("CMD:subtitleTiming", { offset: -1, scale: 1.04271 });
    await app.advance(2000);
    a.emit("CMD:subtitleTiming", { offset: 3.2, scale: 1, auto: true });
    await app.advance(2000);
    a.emit("CMD:subtitleTiming", { offset: 3.3, scale: 1 });
    await app.advance(2000);
    const [first, ...rest] = c.lines();
    expect(first.slice(0, 2)).toEqual([a.clientId, "subtitleOffset"]);
    expect(JSON.parse(first[2]!)).toEqual({ offset: -1, scale: 1.04271 });
    expect(rest).toEqual([
      [a.clientId, "subtitleAutoSync", "3.2"],
      [a.clientId, "subtitleOffset", "3.3"],
    ]);
    expect(c.got("REC:subtitleOffset").map((t) => t.auto)).toEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  it("isn't posted when the video changes first; the next one is", async () => {
    a.emit("CMD:subtitleOffset", 1.5);
    a.emit("CMD:host", OTHER);
    await app.advance(3000);
    a.emit("CMD:subtitleOffset", 2);
    await app.advance(2000);
    expect(c.lines().filter(([, cmd]) => cmd === "subtitleOffset")).toEqual([
      [a.clientId, "subtitleOffset", "2"],
    ]);
  });
});

describe("shared auto-sync", () => {
  const job = { video: VIDEO, key: "room:https://subs.example.com/a.srt" };
  const sync = (p: Person, action: string, more = {}) =>
    p.emit("CMD:subtitleSync", { action, ...job, ...more });
  const heard = (p: Person) => p.got("REC:subtitleSync");

  beforeEach(async () => {
    a.emit("CMD:roomSettings", { autoSyncSubtitles: true });
    await app.advance(2000);
    clear();
  });

  it("one viewer does it, and everyone gets the result", async () => {
    a.emit("CMD:name", "Alex");
    sync(a, "claim");
    await app.settle();
    sync(b, "claim");
    await app.settle();
    const running = { status: "running", ...job, by: alex() };
    expect(heard(a)).toEqual([running]);
    expect(heard(c)).toEqual([running]);
    expect(heard(b)).toEqual([
      running,
      { status: "denied", ...job, reason: "busy" },
    ]);
    clear();
    // Not b's job
    sync(b, "result", { offset: 9 });
    sync(b, "failed");
    sync(a, "result", { offset: 2.349, scale: 1, confidence: 0.6 });
    await app.settle();
    for (const p of [a, b, c]) {
      expect(p.heard()).toEqual([
        {
          event: "REC:subtitleOffset",
          args: [{ offset: 2.35, scale: 1, actor: alex(), auto: true }],
        },
        {
          event: "REC:chat",
          args: [
            expect.objectContaining({
              id: a.clientId,
              cmd: "subtitleAutoSync",
              msg: "2.35",
            }),
          ],
        },
        {
          event: "REC:subtitleSync",
          args: [{ status: "done", ...job, by: alex(), offset: 2.35 }],
        },
      ]);
    }
    expect(room.subtitleOffset).toBe(2.35);
    sync(c, "claim");
    await app.settle();
    expect(heard(c).at(-1)).toMatchObject({ status: "denied", reason: "done" });
    // Kept like one set by hand: the next time, nobody has to
    a.emit("CMD:host", VIDEO);
    sync(b, "claim");
    await app.settle();
    expect(c.last("REC:host").subtitleOffset).toBe(2.35);
    expect(heard(b).at(-1)).toMatchObject({
      status: "denied",
      reason: "manual",
    });
  });

  it("also finds a different speed", async () => {
    sync(b, "claim");
    sync(b, "result", { offset: -1.2, scale: 0.959041 });
    await app.settle();
    expect(c.got("REC:subtitleOffset")).toMatchObject([
      { offset: -1.2, scale: 0.959041, auto: true },
    ]);
    expect(heard(c).at(-1)).toMatchObject({
      status: "done",
      offset: -1.2,
      scale: 0.959041,
    });
  });

  it("never touches a timing set by hand, before or meanwhile", async () => {
    sync(a, "claim");
    await app.settle();
    b.emit("CMD:subtitleOffset", -0.5);
    await app.settle();
    sync(a, "result", { offset: 4 });
    sync(c, "claim");
    await app.settle();
    expect(room.subtitleOffset).toBe(-0.5);
    expect(heard(b).at(-1)).toMatchObject({ status: "done", offset: null });
    expect(heard(c).at(-1)).toMatchObject({ reason: "manual" });
  });

  it("someone who leaves, or says nothing for three minutes, frees it for others", async () => {
    sync(b, "claim");
    await app.settle();
    await app.leave(b);
    expect(heard(c).at(-1)).toEqual({ status: "released", ...job });
    sync(c, "claim");
    await app.advance(SUBTITLE_SYNC_CLAIM_TTL_MS - 2000);
    expect(heard(a).at(-1)).toMatchObject({ status: "running" });
    await app.advance(4000);
    expect(heard(a).at(-1)).toEqual({ status: "released", ...job });
    sync(c, "result", { offset: 3 });
    sync(a, "claim");
    await app.settle();
    expect(room.subtitleOffset).toBe(0);
    expect(heard(c).at(-1)).toMatchObject({ status: "running", by: alex() });
  });

  it("three attempts are enough, whoever fails or leaves", async () => {
    sync(a, "claim");
    sync(a, "failed");
    sync(b, "claim");
    await app.settle();
    sync(b, "failed");
    await app.settle();
    sync(c, "claim");
    await app.settle();
    expect(heard(a).map((e) => e.status)).toEqual([
      "running",
      "released",
      "running",
      "released",
      "running",
    ]);
    await app.leave(c);
    const over = { status: "done", ...job, offset: null };
    expect(heard(a).at(-1)).toEqual(over);
    clear();
    // A late failure only repeats that it's over
    sync(b, "failed");
    sync(b, "claim");
    await app.settle();
    expect(heard(a)).toEqual([over]);
    expect(heard(b).at(-1)).toMatchObject({ status: "denied", reason: "done" });
  });

  it("is refused for another video, and while the setting is off", async () => {
    sync(b, "claim", { video: OTHER });
    a.emit("CMD:roomSettings", { autoSyncSubtitles: false });
    await app.settle();
    sync(b, "claim");
    await app.settle();
    expect(heard(b).map((e) => e.reason)).toEqual(["stale", "off"]);
    expect(heard(c)).toEqual([]);
  });

  it("a result for the video before is dropped", async () => {
    sync(a, "claim");
    await app.settle();
    b.emit("CMD:host", OTHER);
    await app.settle();
    clear();
    sync(a, "result", { offset: 5 });
    await app.settle();
    expect(room.subtitleOffset).toBe(0);
    expect(c.heard()).toEqual([]);
  });
});

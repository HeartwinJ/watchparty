// The ready check in a real room (the state machine has its own tests, readyCheck.test.ts): who is waited for, how it
// ends, and how it mixes with playing by hand, leaving, new videos and the setting.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/movie.mp4";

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
  a.emit("CMD:host", VIDEO);
  await app.settle();
  [a, b, c].forEach(ready);
  await app.advance(1100);
  clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clear = () => [a, b, c].forEach((p) => p.clear());
const ready = (p: Person) => p.emit("CMD:readyState", { ready: true });
const stall = (p: Person, time?: number) =>
  p.emit("CMD:readyState", { ready: false, buffering: true, time });
const state = (p: Person) => p.last<ReadyCheckState>("REC:readyCheck");
const waitingFor = (p: Person) => state(p)?.waitingFor;
const expectPlaying = () => {
  expect(room.paused).toBe(false);
  expect(a.got("REC:play").at(-1)).toBe(VIDEO);
};

it("pauses everyone where the stalled viewer is, and plays when they're ready", async () => {
  stall(b, 61.5);
  await app.settle();
  for (const p of [a, b, c]) {
    expect(p.heard()).toEqual([
      {
        event: "REC:readyCheck",
        args: [
          {
            active: true,
            waitingFor: [b.clientId],
            deadline: Date.now() + 30_000,
            reason: "buffering",
            trigger: b.clientId,
          },
        ],
      },
      // Without an actor: nobody pressed pause
      { event: "REC:pause", args: [] },
      { event: "REC:seek", args: [61.5] },
    ]);
  }
  expect(room).toMatchObject({ paused: true, videoTS: 61.5 });
  clear();
  ready(b);
  await app.settle();
  for (const p of [a, b, c]) {
    expect(p.heard()).toEqual([
      {
        event: "REC:readyCheck",
        args: [{ active: false, waitingFor: [], outcome: "ready" }],
      },
      { event: "REC:play", args: [VIDEO] },
    ]);
  }
  expect(room.paused).toBe(false);
  // None of it is a chat line
  expect(room.chat.map((m) => m.cmd)).toEqual(["host"]);
});

it("waits for everyone who stalls, and says who's left", async () => {
  stall(b);
  stall(c);
  await app.settle();
  expect(waitingFor(a)).toEqual([b.clientId, c.clientId]);
  ready(b);
  await app.settle();
  expect(waitingFor(a)).toEqual([c.clientId]);
  expect(room.paused).toBe(true);
  ready(c);
  await app.settle();
  expectPlaying();
  expect(a.got("REC:pause")).toHaveLength(1);
});

it("a stall without a known position pauses where everyone is", async () => {
  stall(b);
  await app.settle();
  expect(a.events()).toEqual(["REC:readyCheck", "REC:pause"]);
});

it("after one, a slow viewer can't pause the room again for five seconds", async () => {
  stall(b);
  ready(b);
  stall(b);
  await app.settle();
  expect(room.paused).toBe(false);
  await app.advance(5100);
  stall(b);
  await app.settle();
  expect(room.paused).toBe(true);
});

describe("someone who never gets ready", () => {
  it("holds everyone up for 30 seconds at most, then not again for a minute", async () => {
    stall(b);
    await app.advance(29_000);
    expect(room.paused).toBe(true);
    await app.advance(2000);
    expect(state(a)).toEqual({
      active: false,
      waitingFor: [],
      outcome: "timeout",
    });
    expectPlaying();
    await app.advance(55_000);
    stall(b);
    await app.settle();
    expect(room.paused).toBe(false);
    await app.advance(6000);
    stall(b);
    await app.settle();
    expect(room.paused).toBe(true);
  });

  it("can be played over by anyone, and everyone hears who", async () => {
    stall(b);
    await app.settle();
    clear();
    c.emit("CMD:readyCheckSkip");
    a.emit("CMD:readyCheckSkip");
    await app.settle();
    expect(a.heard()).toEqual([
      {
        event: "REC:readyCheck",
        args: [
          {
            active: false,
            waitingFor: [],
            outcome: "skipped",
            actorId: c.clientId,
          },
        ],
      },
      { event: "REC:play", args: [VIDEO] },
    ]);
  });
});

describe("leaving and coming back", () => {
  it("the last one it waits for leaves: it plays", async () => {
    stall(b);
    stall(c);
    await app.settle();
    await app.leave(b);
    expect(waitingFor(a)).toEqual([c.clientId]);
    expect(room.paused).toBe(true);
    await app.leave(c);
    expect(state(a)).toMatchObject({ active: false, outcome: "ready" });
    expectPlaying();
  });

  it("someone else leaves: it still waits", async () => {
    stall(b);
    await app.settle();
    await app.leave(c);
    expect(waitingFor(a)).toEqual([b.clientId]);
    expect(room.paused).toBe(true);
  });

  it("a quick reconnect doesn't pause the room, a later one does", async () => {
    const again = (p: Person) =>
      app.connect(p.browser, roomId, {
        clientId: p.clientId,
        sessionId: p.sessionId,
      });
    await app.leave(b);
    await app.advance(14_000);
    b = await again(b);
    expect(room.paused).toBe(false);
    ready(b);
    await app.leave(b);
    await app.advance(16_000);
    b = await again(b);
    expect(room.paused).toBe(true);
    expect(state(a)).toMatchObject({ reason: "join", trigger: b.clientId });
  });

  it("someone joining during one is waited for too, five seconds if they never say a thing", async () => {
    stall(b);
    await app.settle();
    const d = await app.connect(await app.guest(roomId), roomId);
    expect(waitingFor(a)).toEqual([b.clientId, d.clientId]);
    expect(state(d)).toEqual(state(a));
    ready(b);
    await app.advance(4000);
    expect(room.paused).toBe(true);
    await app.advance(2000);
    expectPlaying();
  });

  it("alone in the room, nobody is waited for", async () => {
    await app.leave(b);
    await app.leave(c);
    await app.leave(a);
    await app.advance(20_000);
    a = await app.connect(a.browser, roomId);
    expect(a.last("REC:host")).toMatchObject({ paused: false });
    expect(state(a)).toMatchObject({ active: false });
  });
});

describe("playing by hand while it waits", () => {
  beforeEach(async () => {
    stall(b);
    await app.settle();
    clear();
  });

  it("pause: it's over, and being ready doesn't start the video", async () => {
    a.emit("CMD:pause");
    await app.settle();
    expect(state(c)).toEqual({
      active: false,
      waitingFor: [],
      outcome: "cancelled",
    });
    ready(b);
    await app.advance(40_000);
    expect(c.got("REC:play")).toEqual([]);
    expect(room.paused).toBe(true);
  });

  it("play: it's over and plays, once, by who pressed it", async () => {
    a.emit("CMD:play");
    await app.settle();
    expect(c.events()).toEqual(["REC:readyCheck", "REC:play", "REC:chat"]);
    expect(state(c)).toMatchObject({ active: false, outcome: "cancelled" });
    clear();
    ready(b);
    await app.advance(40_000);
    expect(c.heard()).toEqual([]);
    expect(room.paused).toBe(false);
  });

  it("seek: it goes on waiting, also for who has to load now", async () => {
    a.emit("CMD:seek", 300);
    c.emit("CMD:readyState", { ready: false });
    await app.settle();
    expect(waitingFor(a)).toEqual([b.clientId, c.clientId]);
    ready(b);
    ready(c);
    await app.settle();
    expectPlaying();
    expect(room.videoTS).toBe(300);
  });

  it("turning it off in the settings plays", async () => {
    a.emit("CMD:roomSettings", { readyCheck: false });
    await app.settle();
    expect(c.events()).toEqual([
      "REC:roomSettings",
      "REC:readyCheck",
      "REC:play",
    ]);
    expect(room.paused).toBe(false);
  });
});

describe("doesn't start", () => {
  const nothing = async () => {
    stall(b, 5);
    await app.settle();
    expect(a.got("REC:readyCheck")).toEqual([]);
  };

  it("while the setting is off, until it's turned on", async () => {
    a.emit("CMD:roomSettings", { readyCheck: false });
    await app.settle();
    await nothing();
    a.emit("CMD:roomSettings", { readyCheck: true });
    stall(b);
    await app.settle();
    expect(state(a)).toMatchObject({ active: true, trigger: b.clientId });
  });

  it("while paused, without a video, or for a share", async () => {
    a.emit("CMD:pause");
    await nothing();
    a.emit("CMD:host", "");
    await nothing();
    a.emit("CMD:joinScreenShare", { file: false });
    await nothing();
  });

  it("for someone who isn't ready but doesn't stall, or for junk", async () => {
    b.emit("CMD:readyState", { ready: false });
    b.emit("CMD:readyState", { ready: "no", buffering: true });
    b.emit("CMD:readyState", "buffering");
    await app.settle();
    expect(a.heard()).toEqual([]);
  });
});

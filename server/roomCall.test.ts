// The voice/video call over real sockets, with at least three people, so "sent to one" and "sent to everyone" can't be
// mistaken for each other. The membership rules themselves are in callState.test.ts.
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
import { CALL_LIMITS } from "./callState.ts";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const GRACE = CALL_LIMITS.graceMs;

let app: TestApp;
let roomId: string;
let ownerBrowser: Browser;
let hostBrowser: Browser;
let samBrowser: Browser;
let guestBrowser: Browser;
let host: Person;
let ann: Person;
let ben: Person;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
  hostBrowser = await app.member("hana");
  samBrowser = await app.member("sam");
  ownerBrowser = await app.owner();
});
beforeEach(async () => {
  roomId = await app.createRoom(hostBrowser);
  guestBrowser = await app.guest(roomId);
  host = await app.connect(hostBrowser, roomId);
  ann = await app.connect(guestBrowser, roomId);
  ben = await app.connect(await app.guest(roomId), roomId);
});
afterEach(() => app.clearRooms());
afterAll(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const sessionOf = (p: Person, n = 1) => `call-${n}-${p.clientId.slice(0, 8)}`;
async function join(p: Person, extra: object = {}) {
  p.emit("CMD:call", {
    action: "join",
    session: sessionOf(p),
    muted: false,
    ...extra,
  });
  await app.settle();
}
async function state(p: Person, patch: object) {
  p.emit("CMD:call", { action: "state", ...patch });
  await app.settle();
}
const clearAll = () => app.people.forEach((p) => p.clear());
const members = (p: Person) => p.last<CallState>("REC:callState")!.members;
const ids = (p: Person) => members(p).map((m) => m.clientId);
const reconnecting = (p: Person) =>
  members(p)
    .filter((m) => m.reconnecting)
    .map((m) => m.clientId);
/** The same browser tab, back with a new socket */
const back = (p: Person) =>
  app.connect(p.browser, roomId, {
    clientId: p.clientId,
    sessionId: p.sessionId,
  });

describe("who is in the call", () => {
  it("everyone hears of a join, each change and a leave, in join order", async () => {
    // Nobody is in it yet
    for (const p of [host, ann, ben]) {
      expect(p.got("REC:callState")).toEqual([{ members: [] }]);
    }
    await join(ben, { muted: true, camera: true, wantsVideo: false });
    await app.advance(1000);
    await join(ann);
    const benIn = {
      clientId: ben.clientId,
      session: sessionOf(ben),
      muted: true,
      camera: true,
      wantsVideo: false,
      joinedAt: expect.any(Number),
      reconnecting: false,
    };
    const annIn = {
      clientId: ann.clientId,
      session: sessionOf(ann),
      muted: false,
      // Not said: no camera, and they show the tiles
      camera: false,
      wantsVideo: true,
      joinedAt: expect.any(Number),
      reconnecting: false,
    };
    for (const p of [host, ann, ben]) {
      expect(members(p)).toEqual([benIn, annIn]);
    }

    for (const patch of [
      { muted: true },
      { camera: true },
      { wantsVideo: false },
      { muted: false, camera: false, wantsVideo: true },
    ]) {
      clearAll();
      await state(ann, patch);
      for (const p of [host, ann, ben]) {
        expect(p.got("REC:callState")).toHaveLength(1);
        expect(members(p)[1]).toMatchObject(patch);
        expect(members(p)[0]).toEqual(benIn);
      }
    }

    clearAll();
    ben.emit("CMD:call", { action: "leave" });
    await app.settle();
    for (const p of [host, ann, ben]) {
      expect(p.got("REC:callState")).toHaveLength(1);
      expect(members(p)).toEqual([annIn]);
    }
  });

  it("a newcomer gets who is in the call, and isn't in it", async () => {
    await join(ann);
    const late = await app.connect(guestBrowser, roomId);
    expect(late.got("REC:callState")).toHaveLength(1);
    expect(ids(late)).toEqual([ann.clientId]);
  });

  it("nobody can change or end someone else's part of the call", async () => {
    await join(ann);
    clearAll();
    await state(ben, { muted: true, camera: true });
    ben.emit("CMD:call", { action: "leave" });
    ben.emit("CMD:call", { action: "leave", clientId: ann.clientId });
    await app.settle();
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
    expect(app.room(roomId).call.snapshot().members).toMatchObject([
      { clientId: ann.clientId, muted: false, camera: false },
    ]);
  });

  it("malformed commands and changes that change nothing are silent", async () => {
    await join(ann);
    clearAll();
    for (const junk of [
      null,
      "join",
      {},
      { action: "join", session: "short", muted: false },
      { action: "join", session: sessionOf(ben), muted: 1 },
      { action: "state" },
      { action: "state", camera: "on" },
      { action: "state", wantsVideo: 1 },
    ]) {
      ben.emit("CMD:call", junk);
      ann.emit("CMD:call", junk);
    }
    await state(ann, { muted: false, camera: false, wantsVideo: true });
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
  });

  it("isn't saved: a room that comes back from the database has no call", async () => {
    await join(ann);
    expect(JSON.stringify(app.saved(roomId))).not.toContain(sessionOf(ann));
    await app.unload(roomId);
    const again = await app.connect(guestBrowser, roomId);
    expect(members(again)).toEqual([]);
  });
});

describe("limits", () => {
  async function fill() {
    const crowd: Person[] = [];
    while (crowd.length < CALL_LIMITS.maxMembers) {
      const p = await app.connect(guestBrowser, roomId);
      crowd.push(p);
      await join(p);
    }
    return crowd;
  }

  it("the ninth person is told the call is full, and gets its state; the others hear nothing", async () => {
    const crowd = await fill();
    clearAll();
    await join(ben);
    expect(ben.events()).toEqual(["errorMessage", "REC:callState"]);
    expect(ben.last("errorMessage")).toBe("The call is full (8 people).");
    expect(ids(ben)).toEqual(crowd.map((p) => p.clientId));
    for (const p of [host, ann, ...crowd]) {
      expect(p.events()).toEqual([]);
    }
    // A free place is theirs
    crowd[3].emit("CMD:call", { action: "leave" });
    await app.settle();
    await join(ben);
    expect(ids(host)).toHaveLength(8);
    expect(ids(host).at(-1)).toBe(ben.clientId);
  });

  it("someone reconnecting keeps their place in a full call until their time runs out", async () => {
    const crowd = await fill();
    await app.leave(crowd[2]);
    clearAll();
    await join(ben);
    expect(ben.last("errorMessage")).toBe("The call is full (8 people).");
    const returned = await back(crowd[2]);
    await join(returned);
    expect(returned.got("errorMessage")).toEqual([]);
    expect(ids(host)).toEqual(crowd.map((p) => p.clientId));
    expect(reconnecting(host)).toEqual([]);

    await app.leave(returned);
    await app.advance(GRACE + 1000);
    await join(ben);
    expect(ids(host).at(-1)).toBe(ben.clientId);
  });

  it("call commands are limited per connection, for a while", async () => {
    await join(ann);
    clearAll();
    // The join was one
    for (let i = 0; i < CALL_LIMITS.commandMax + 10; i++) {
      ann.emit("CMD:call", { action: "state", muted: i % 2 === 0 });
    }
    await app.settle();
    expect(ben.got("REC:callState")).toHaveLength(CALL_LIMITS.commandMax - 1);
    // Also joins
    clearAll();
    await join(ann, { camera: true });
    expect(ben.events()).toEqual([]);
    // Nobody else is slowed down
    await join(ben);
    expect(ids(host)).toEqual([ann.clientId, ben.clientId]);

    await app.advance(CALL_LIMITS.commandWindowMs);
    await state(ann, { camera: true });
    expect(members(ben)[0].camera).toBe(true);
  });
});

describe("a lost connection", () => {
  it("shows as reconnecting, and coming back in time is silent", async () => {
    await join(ann);
    await join(ben);
    const before = members(host)[0];
    await app.leave(ann);
    expect(members(host)).toMatchObject([
      { ...before, reconnecting: true },
      { clientId: ben.clientId, reconnecting: false },
    ]);

    await app.advance(GRACE - 2000);
    const ann2 = await back(ann);
    // A reload: another call session, and the client's own mute state
    await join(ann2, { session: sessionOf(ann, 2), muted: true });
    expect(members(host)[0]).toEqual({
      ...before,
      session: sessionOf(ann, 2),
      muted: true,
    });
    // The first disconnect's time running out doesn't matter any more
    clearAll();
    await app.advance(GRACE);
    expect(host.got("REC:callState")).toEqual([]);
    expect(app.room(roomId).call.size).toBe(2);
  });

  it("for longer than 12 seconds ends their part in the call", async () => {
    await join(ann);
    await app.leave(ann);
    clearAll();
    await app.advance(GRACE - 1000);
    expect(host.got("REC:callState")).toEqual([]);
    await app.advance(2000);
    expect(host.got("REC:callState")).toEqual([{ members: [] }]);
  });

  it("of several people at different times ends each at their own time", async () => {
    await join(ann);
    await join(ben);
    await join(host);
    await app.leave(ann);
    await app.advance(5000);
    await app.leave(ben);
    expect(reconnecting(host)).toEqual([ann.clientId, ben.clientId]);

    await app.advance(GRACE - 4000);
    expect(ids(host)).toEqual([ben.clientId, host.clientId]);
    expect(reconnecting(host)).toEqual([ben.clientId]);
    await app.advance(5000);
    expect(ids(host)).toEqual([host.clientId]);
  });

  it("someone coming back doesn't keep another lost person in the call", async () => {
    await join(ann);
    await join(ben);
    await app.leave(ann);
    await app.leave(ben);
    await join(await back(ann));
    await app.advance(GRACE + 1000);
    expect(ids(host)).toEqual([ann.clientId]);
    expect(reconnecting(host)).toEqual([]);
  });

  it("leaves no timer behind when the room is deleted meanwhile", async () => {
    await join(ann);
    await app.leave(ann);
    const timer = app.room(roomId).callExpiryTimer;
    expect(timer).toBeDefined();
    const room = app.room(roomId);
    host.emit("CMD:deleteRoom");
    await app.settle();
    await app.advance(GRACE + 1000);
    // Still in the dead room's call: the timer never ran, and nothing recreated the room's namespace
    expect(room.call.has(ann.clientId)).toBe(true);
    expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  });
});

describe("several tabs", () => {
  it("the newest tab of a browser speaks for the person; the old one's end changes nothing", async () => {
    await join(ann);
    await join(ben);
    const tab2 = await back(ann);
    expect(ann.socket.connected).toBe(false);
    expect(reconnecting(host)).toEqual([ann.clientId]);
    await join(tab2, { session: sessionOf(ann, 2) });
    expect(members(host)).toMatchObject([
      { session: sessionOf(ann, 2), reconnecting: false },
      { clientId: ben.clientId },
    ]);
    clearAll();
    await app.advance(GRACE + 1000);
    expect(host.got("REC:callState")).toEqual([]);

    tab2.emit("CMD:call", { action: "leave" });
    await app.settle();
    expect(ids(host)).toEqual([ben.clientId]);
  });

  it("an account's two devices are two members, and one leaving keeps the other", async () => {
    const phone = await app.connect(host.browser, roomId);
    await join(host);
    await join(phone);
    expect(ids(ann)).toEqual([host.clientId, phone.clientId]);
    await app.leave(host);
    await app.advance(GRACE + 1000);
    expect(ids(ann)).toEqual([phone.clientId]);
  });
});

describe("signals", () => {
  const offer = (to: Person, extra: object = {}) => ({
    to: to.clientId,
    toSession: sessionOf(to),
    description: { type: "offer", sdp: "v=0\r\n" },
    ...extra,
  });
  const noSignals = (...people: Person[]) => {
    for (const p of people) {
      expect(p.got("REC:callSignal")).toEqual([]);
    }
  };

  it("reach only the person they're for, with the sender's own name on them", async () => {
    for (const p of [host, ann, ben]) {
      await join(p);
    }
    clearAll();
    ann.emit(
      "CMD:callSignal",
      // Claiming to be someone else, and sending more than it should
      offer(ben, { from: host.clientId, session: "forged-session", x: 1 }),
    );
    ann.emit("CMD:callSignal", {
      to: ben.clientId,
      toSession: sessionOf(ben),
      candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
    });
    ann.emit("CMD:callSignal", {
      to: ben.clientId,
      toSession: sessionOf(ben),
      candidate: null,
    });
    await app.settle();
    const from = {
      from: ann.clientId,
      session: sessionOf(ann),
      toSession: sessionOf(ben),
    };
    expect(ben.got("REC:callSignal")).toEqual([
      { ...from, description: { type: "offer", sdp: "v=0\r\n" } },
      {
        ...from,
        candidate: {
          candidate: "candidate:1",
          sdpMid: "0",
          sdpMLineIndex: 0,
          usernameFragment: null,
        },
      },
      { ...from, candidate: null },
    ]);
    noSignals(host, ann);
  });

  it("don't flow to or from people outside the call", async () => {
    await join(ann);
    clearAll();
    ann.emit("CMD:callSignal", offer(ben));
    ben.emit("CMD:callSignal", offer(ann));
    ben.emit("CMD:callSignal", offer(host));
    await app.settle();
    noSignals(host, ann, ben);
  });

  it("don't go to yourself, or to someone reconnecting, or from someone who left the call", async () => {
    await join(ann);
    await join(ben);
    await join(host);
    clearAll();
    ann.emit("CMD:callSignal", offer(ann));
    await app.leave(ben);
    ann.emit("CMD:callSignal", offer(ben));
    const ben2 = await back(ben);
    // Connected again, but not back in the call yet
    ann.emit("CMD:callSignal", offer(ben));
    ben2.emit("CMD:callSignal", offer(ann));
    host.emit("CMD:call", { action: "leave" });
    host.emit("CMD:callSignal", offer(ann));
    await app.settle();
    noSignals(ann, ben, ben2, host);

    await join(ben2);
    ann.emit("CMD:callSignal", offer(ben));
    await app.settle();
    expect(ben2.got("REC:callSignal")).toHaveLength(1);
    noSignals(ann, host);
  });

  it("that are malformed or too big are dropped", async () => {
    await join(ann);
    await join(ben);
    clearAll();
    for (const bad of [
      null,
      { to: ben.clientId, toSession: sessionOf(ben) },
      offer(ben, { candidate: null }),
      offer(ben, { description: { type: "hello", sdp: "" } }),
      offer(ben, {
        description: {
          type: "offer",
          sdp: "a".repeat(CALL_LIMITS.signalMaxBytes),
        },
      }),
      { ...offer(ben), to: "everyone" },
    ]) {
      ann.emit("CMD:callSignal", bad);
    }
    await app.settle();
    noSignals(host, ann, ben);
  });

  it("are limited per connection, for a while", async () => {
    for (const p of [host, ann, ben]) {
      await join(p);
    }
    clearAll();
    const signal = (i: number) => ({
      to: ben.clientId,
      toSession: sessionOf(ben),
      candidate: { candidate: `candidate:${i}` },
    });
    for (let i = 0; i < CALL_LIMITS.signalMax + 25; i++) {
      ann.emit("CMD:callSignal", signal(i));
    }
    host.emit("CMD:callSignal", signal(-1));
    await app.settle();
    const from = (p: Person) =>
      ben.got("REC:callSignal").filter((s) => s.from === p.clientId);
    expect(from(ann)).toHaveLength(CALL_LIMITS.signalMax);
    expect(from(host)).toHaveLength(1);

    await app.advance(CALL_LIMITS.signalWindowMs);
    ann.emit("CMD:callSignal", signal(0));
    await app.settle();
    expect(from(ann)).toHaveLength(CALL_LIMITS.signalMax + 1);
  });
});

describe("the host moderating", () => {
  const moderate = async (p: Person, action: string, target: Person) => {
    p.emit("CMD:callModerate", { action, clientId: target.clientId });
    await app.settle();
  };

  it.each(["mute", "camera"])(
    "%s only asks that person; nothing changes until their client does it",
    async (action) => {
      for (const p of [host, ann, ben]) {
        await join(p, { camera: true });
      }
      clearAll();
      await moderate(host, action, ann);
      expect(ann.events()).toEqual(["REC:callModerated"]);
      expect(ann.last("REC:callModerated")).toEqual({
        action,
        by: { id: host.clientId },
      });
      expect(ben.events()).toEqual([]);
      expect(host.events()).toEqual([]);
    },
  );

  it("remove tells that person and takes them out for everyone", async () => {
    for (const p of [host, ann, ben]) {
      await join(p);
    }
    host.emit("CMD:name", "Hana");
    await app.settle();
    clearAll();
    await moderate(host, "remove", ann);
    // First why, then the new state
    expect(ann.events()).toEqual(["REC:callModerated", "REC:callState"]);
    expect(ann.last("REC:callModerated")).toEqual({
      action: "remove",
      by: { id: host.clientId, name: "Hana" },
    });
    for (const p of [host, ben]) {
      expect(p.events()).toEqual(["REC:callState"]);
      expect(ids(p)).toEqual([host.clientId, ben.clientId]);
    }
    // They were connected, so joining again is their own choice
    await join(ann);
    expect(ids(ben)).toContain(ann.clientId);
  });

  it("guests can't, and the platform owner can in anyone's room", async () => {
    await join(ann);
    clearAll();
    for (const action of ["mute", "camera", "remove"]) {
      await moderate(ben, action, ann);
    }
    expect(ben.got("errorMessage")).toEqual(
      Array(3).fill("Only the room's host can do that."),
    );
    expect(ann.events()).toEqual([]);
    expect(host.events()).toEqual([]);

    const boss = await app.connect(ownerBrowser, roomId, {
      query: { visible: "1" },
    });
    clearAll();
    await moderate(boss, "remove", ann);
    expect(ids(ben)).toEqual([]);
    expect(ann.last("REC:callModerated")).toEqual({
      action: "remove",
      by: { id: boss.clientId },
    });
  });

  it("does nothing to people who aren't in the call, or when malformed", async () => {
    await join(ann);
    clearAll();
    await moderate(host, "remove", ben);
    await moderate(host, "unmute", ann);
    host.emit("CMD:callModerate", null);
    await app.settle();
    for (const p of [host, ann, ben]) {
      expect(p.events()).toEqual([]);
    }
  });

  it("is limited like the host's other call commands", async () => {
    await join(ann);
    clearAll();
    for (let i = 0; i < CALL_LIMITS.commandMax + 5; i++) {
      host.emit("CMD:callModerate", { action: "mute", clientId: ann.clientId });
    }
    await app.settle();
    expect(ann.got("REC:callModerated")).toHaveLength(CALL_LIMITS.commandMax);
  });

  it("reaches someone who was reconnecting when they come back, once", async () => {
    await join(ann, { camera: true });
    await join(ben);
    await app.leave(ann);
    clearAll();
    await moderate(host, "mute", ann);
    await moderate(host, "camera", ann);
    // Everyone sees it right away
    for (const p of [host, ben]) {
      expect(members(p)[0]).toMatchObject({
        muted: true,
        camera: false,
        reconnecting: true,
      });
      expect(p.got("REC:callModerated")).toEqual([]);
    }
    const ann2 = await back(ann);
    await join(ann2, { camera: true });
    expect(ann2.got("REC:callModerated").map((e) => e.action)).toEqual([
      "mute",
      "camera",
    ]);
    expect(members(ben)[0]).toMatchObject({
      muted: true,
      camera: false,
      reconnecting: false,
    });
    ann2.clear();
    await join(ann2);
    expect(ann2.got("REC:callModerated")).toEqual([]);
  });

  it("removing someone who was reconnecting refuses their automatic return once", async () => {
    await join(ann);
    await join(ben);
    await app.leave(ann);
    await moderate(host, "remove", ann);
    expect(ids(ben)).toEqual([ben.clientId]);

    const ann2 = await back(ann);
    clearAll();
    await join(ann2);
    expect(ann2.events()).toEqual(["REC:callModerated", "REC:callState"]);
    expect(ann2.last("REC:callModerated")).toMatchObject({ action: "remove" });
    expect(ids(ann2)).toEqual([ben.clientId]);
    expect(ben.events()).toEqual([]);
    // Pressing Join themselves works
    await join(ann2);
    expect(ids(ben)).toEqual([ben.clientId, ann.clientId]);
  });

  it("kicking someone from the room takes them out of the call at once", async () => {
    await join(ann);
    await join(ben);
    clearAll();
    host.emit("CMD:kickUser", { userToBeKicked: ann.clientId });
    await app.settle();
    expect(ids(ben)).toEqual([ben.clientId]);
    for (const s of ben.got<CallState>("REC:callState")) {
      expect(s.members.some((m) => m.reconnecting)).toBe(false);
    }
  });

  it("a new host moderates, the old one no longer does", async () => {
    const sam = await app.connect(samBrowser, roomId);
    await join(ann);
    host.emit("CMD:transferHost", { clientId: sam.clientId });
    await app.settle();
    // The call itself goes on
    expect(ids(ben)).toEqual([ann.clientId]);
    clearAll();
    await moderate(host, "remove", ann);
    expect(host.last("errorMessage")).toBe("Only the room's host can do that.");
    expect(ann.events()).toEqual([]);
    await moderate(sam, "remove", ann);
    expect(ids(ben)).toEqual([]);
  });
});

it("a ghost sees nothing of the call, and can't take part", async () => {
  const ghost = await app.connect(ownerBrowser, roomId);
  expect(ghost.got("REC:ghost")).toEqual([{ active: true }]);
  const seen = () => ghost.events().filter((e) => e.startsWith("REC:call"));
  await join(ann);
  await join(ben);
  await state(ann, { camera: true });
  ben.emit("CMD:callSignal", {
    to: ann.clientId,
    toSession: sessionOf(ann),
    candidate: null,
  });
  host.emit("CMD:callModerate", { action: "mute", clientId: ann.clientId });
  await app.leave(ben);
  await app.advance(GRACE + 1000);
  await join(ghost);
  ghost.emit("CMD:callModerate", { action: "remove", clientId: ann.clientId });
  await app.settle();
  expect(seen()).toEqual([]);
  expect(ids(host)).toEqual([ann.clientId]);
});

it("the grace period is the documented 12 seconds", () => {
  expect(Room.CALL_GRACE_MS).toBe(12_000);
});

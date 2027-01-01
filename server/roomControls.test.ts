// The host's controls at work: settings, the scheduled time, handing the room over, the password and removing
// people. Who may use them is in socketPermissions.test.ts; here it's what they do and what everyone hears.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "./room.ts";
import { SCHEDULE_ERROR } from "./schedule.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const HOUR = 3600_000;
const TOO_MANY = "Too many changes at once. Wait a few seconds and try again.";

let app: TestApp;
let roomId: string;
let room: Room;
let host: Person;
let member: Person;
let guest: Person;
let hostId: string;
let memberId: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const sam = await app.member("sam");
  const alex = await app.member("alex");
  [hostId, memberId] = [sam.userId, alex.userId];
  roomId = await app.createRoom(sam);
  room = app.room(roomId);
  host = await app.connect(sam, roomId);
  member = await app.connect(alex, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  clear();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const clear = () => [host, member, guest].forEach((p) => p.clear());
const audit = (kind: string) =>
  app.db
    .prepare(
      "SELECT actorId, roomId, targetUserId, detail FROM audit_events WHERE kind = ? ORDER BY id",
    )
    .all(kind)
    .map((row) => ({ ...row }));

describe("settings", () => {
  const change = async (by: Person, patch: unknown) => {
    by.emit("CMD:roomSettings", patch);
    await app.settle();
  };

  it("everyone gets all of them at once, and one chat line each when the host is done", async () => {
    await change(host, { title: "  Movie " });
    await change(host, { title: "Movie night", skipIntro: true });
    // On and off again: nothing changed
    await change(host, { notifications: true });
    await change(host, { notifications: false });
    expect(guest.got("REC:roomSettings").map((s) => s.title)).toEqual([
      "Movie",
      "Movie night",
      "Movie night",
      "Movie night",
    ]);
    expect(guest.last("REC:roomSettings")).toEqual(room.roomSettings);
    expect(guest.lines()).toEqual([]);
    await app.advance(1600);
    expect(guest.lines()).toEqual([
      [host.clientId, "roomSettings", '{"title":"Movie night"}'],
      [host.clientId, "roomSettings", '{"skipIntro":true}'],
    ]);
  });

  it("two people changing them: each line has who really did it", async () => {
    const owner = await app.connect(await app.owner(), roomId);
    await change(host, { title: "Sam's" });
    await change(owner, { skipIntro: true });
    // The host's are announced before the other's take effect
    expect(guest.lines()).toEqual([
      [host.clientId, "roomSettings", '{"title":"Sam\'s"}'],
    ]);
    await app.advance(1600);
    expect(guest.lines().slice(1)).toEqual([
      [owner.clientId, "roomSettings", '{"skipIntro":true}'],
    ]);
  });

  it("the same values, and values that make no sense, change nothing", async () => {
    await change(host, { ...room.roomSettings });
    for (const bad of [
      null,
      "title",
      { title: 5 },
      { nextEpisodeOffset: "soon" },
      { sponsorBlock: "all" },
      { unknown: true },
    ]) {
      await change(host, bad);
    }
    await app.advance(2000);
    expect(guest.heard()).toEqual([]);
  });

  it("there's a limit to how fast they change", async () => {
    for (let i = 0; i < 100; i++) {
      host.emit("CMD:roomSettings", { title: "t" + i });
    }
    await app.settle();
    const changes = guest.got("REC:roomSettings");
    expect(changes.length).toBeGreaterThan(5);
    expect(changes.length).toBeLessThan(100);
    expect(room.roomSettings.title).toBe("t" + (changes.length - 1));
    await app.advance(60_000);
    await change(host, { title: "later" });
    expect(room.roomSettings.title).toBe("later");
  });
});

describe("the scheduled time", () => {
  const set = async (at: unknown, note?: unknown) => {
    host.emit("CMD:schedule", at === null ? null : { at, note });
    await app.settle();
  };

  it("everyone gets it, also on the join screen, and it's saved", async () => {
    const at = Math.floor(Date.now() / 1000) * 1000 + 2 * HOUR;
    await set(at + 123, " Movie night ");
    const schedule = { at, note: "Movie night" };
    expect(guest.heard()).toEqual([
      { event: "REC:schedule", args: [schedule] },
      {
        event: "REC:chat",
        args: [
          {
            id: host.clientId,
            cmd: "schedule",
            msg: JSON.stringify(schedule),
            timestamp: expect.any(String),
          },
        ],
      },
    ]);
    expect(app.saved(roomId).schedule).toEqual(schedule);
    const info = await app.browser().get(`/rooms${roomId}/info`);
    expect(info.json.schedule).toEqual(schedule);
    clear();
    await set(at, "Movie night");
    expect(guest.heard()).toEqual([]);
    await set(at);
    expect(guest.last("REC:schedule")).toEqual({ at });
    await set(null);
    expect(guest.last("REC:schedule")).toBeNull();
    expect(guest.lines().at(-1)).toEqual([host.clientId, "schedule", ""]);
    clear();
    await set(null);
    expect(guest.heard()).toEqual([]);
  });

  it("must be in the next 60 days", async () => {
    for (const at of [
      Date.now() - 1000,
      Date.now() + 61 * 24 * HOUR,
      "tomorrow",
    ]) {
      await set(at);
    }
    expect(host.got("errorMessage")).toEqual(Array(3).fill(SCHEDULE_ERROR));
    expect(guest.heard()).toEqual([]);
  });

  it("changes ten times a minute", async () => {
    for (let i = 1; i <= 11; i++) {
      await set(Date.now() + i * HOUR);
    }
    expect(guest.got("REC:schedule")).toHaveLength(10);
    expect(host.got("errorMessage")).toEqual([TOO_MANY]);
  });
});

describe("handing the room over", () => {
  const give = async (to: unknown, by = host) => {
    by.emit("CMD:transferHost", to);
    await app.settle();
  };

  it("the new host gets the controls and the password, the old one loses both", async () => {
    await give({ clientId: member.clientId });
    const { password } = room.access;
    expect(member.last("REC:roomHost")).toEqual({
      isHost: true,
      canControl: true,
    });
    expect(member.last("REC:roomAccess")).toEqual({ enabled: true, password });
    for (const p of [host, guest]) {
      expect(p.last("REC:roomHost")).toEqual({
        isHost: false,
        canControl: false,
      });
      expect(p.last("REC:roomAccess")).toEqual({ enabled: true });
    }
    const hosts = guest
      .last<User[]>("roster")!
      .filter((u) => u.isHost)
      .map((u) => u.id);
    expect(hosts).toEqual([member.clientId]);
    expect(guest.lines()).toEqual([
      [host.clientId, "hostTransfer", member.clientId],
    ]);
    expect(app.saved(roomId).hostUserId).toBe(memberId);
    expect(audit("room.host")).toEqual([
      { actorId: hostId, roomId, targetUserId: memberId, detail: null },
    ]);
    // And it counts for their Home and room limit
    const mine = async (p: Person) =>
      (await p.browser.get("/rooms/mine")).json.hosted.length;
    expect(await mine(member)).toBe(1);
    expect(await mine(host)).toBe(0);
  });

  it("only to someone else with an account who is here", async () => {
    await give({ clientId: guest.clientId });
    await give({ clientId: "00000000-0000-4000-8000-000000000000" });
    await give({ clientId: host.clientId });
    await give({ clientId: 5 });
    const notHere =
      "Only someone who is signed in and in the room can become the host.";
    expect(host.got("errorMessage")).toEqual([
      notHere,
      notHere,
      "They're already the host.",
    ]);
    expect(room.hostUserId).toBe(hostId);
    expect(guest.heard()).toEqual([]);
  });

  it("not to someone who already has as many rooms as they may", async () => {
    for (let i = 0; i < 3; i++) {
      await app.createRoom(member.browser);
    }
    await give({ clientId: member.clientId });
    expect(host.got("errorMessage")).toHaveLength(1);
    expect(room.hostUserId).toBe(hostId);
    expect(audit("room.host")).toEqual([]);
  });
});

describe("the password", () => {
  const set = async (cmd: unknown) => {
    host.emit("CMD:roomPassword", cmd);
    await app.settle();
  };
  const join = async (password: string) =>
    (await app.browser().post(`/rooms${roomId}/join`, { password })).status;

  it("a new one drops guests, keeps accounts, and is never in the chat or the log", async () => {
    await set({ action: "set", password: "  open sesame " });
    expect(guest.heard()).toEqual([{ event: "REC:accessRevoked", args: [] }]);
    expect(guest.socket.connected).toBe(false);
    await expect(app.connect(guest.browser, roomId)).rejects.toThrow(
      "unauthorized",
    );
    expect(member.socket.connected).toBe(true);
    expect(member.got("REC:roomAccess")).toEqual([{ enabled: true }]);
    expect(host.last("REC:roomAccess").password).toBe("open sesame");
    // Before the next regular save: a crash can't bring the old one back
    expect(app.saved(roomId).access.password).toBe("open sesame");
    expect(member.lines()).toEqual([
      [host.clientId, "roomPassword", "changed"],
    ]);
    expect(audit("room.password")).toEqual([
      { actorId: hostId, roomId, targetUserId: null, detail: "changed" },
    ]);
    expect(JSON.stringify(member.log)).not.toContain("sesame");
    expect(await join("wrong one")).toBe(401);
    expect(await join("open sesame")).toBe(200);
  });

  it("off lets anyone in and keeps guests; on again drops them", async () => {
    await set({ action: "enable", enabled: false });
    expect(guest.socket.connected).toBe(true);
    expect(guest.last("REC:roomAccess")).toEqual({ enabled: false });
    expect(await join("")).toBe(200);
    clear();
    await set({ action: "enable", enabled: false });
    expect(member.heard()).toEqual([]);
    await set({ action: "enable", enabled: true });
    expect(guest.socket.connected).toBe(false);
    expect(await join("")).toBe(401);
    expect(member.lines().map(([, , msg]) => msg)).toEqual(["on"]);
  });

  it("counts characters as people do", async () => {
    await set({ action: "set", password: "🍿🎬🎉" });
    expect(host.got("errorMessage")).toHaveLength(1);
    await set({ action: "set", password: "🍿".repeat(64) });
    expect(room.access.password).toBe("🍿".repeat(64));
  });

  it("needs 4 to 64 characters, and not too often", async () => {
    for (const password of ["abc", "x".repeat(65), 5]) {
      await set({ action: "set", password });
    }
    expect(host.got("errorMessage")).toEqual(
      Array(3).fill("Room passwords need 4–64 characters."),
    );
    host.clear();
    for (let i = 0; i < 100; i++) {
      host.emit("CMD:roomPassword", { action: "regenerate" });
    }
    await app.settle();
    expect(host.last("errorMessage")).toBe(TOO_MANY);
  });
});

describe("removing people", () => {
  const kick = async (p: Person, by = host) => {
    by.emit("CMD:kickUser", { userToBeKicked: p.clientId });
    await app.settle();
  };
  const back = (p: Person) =>
    app.connect(p.browser, roomId).then(
      () => "in",
      (e: Error) => e.message,
    );

  it("a guest: every tab goes, and they can't come back until the password changes", async () => {
    const tab = await app.connect(guest.browser, roomId);
    const other = await app.connect(await app.guest(roomId), roomId);
    guest.emit("CMD:name", "Kim");
    await app.settle();
    clear();
    await kick(guest);
    for (const p of [guest, tab]) {
      expect(p.got("kicked")).toHaveLength(1);
      expect(p.socket.connected).toBe(false);
    }
    expect(other.socket.connected).toBe(true);
    expect(member.last<User[]>("roster")!.map((u) => u.id)).toEqual([
      host.clientId,
      member.clientId,
      other.clientId,
    ]);
    expect(await back(guest)).toBe("unauthorized");
    expect(app.saved(roomId).access.revoked).toHaveLength(1);
    expect(audit("room.kick")).toEqual([
      { actorId: hostId, roomId, targetUserId: null, detail: "Kim" },
    ]);
    host.emit("CMD:roomPassword", { action: "regenerate" });
    await app.settle();
    const { password } = room.access;
    await guest.browser.post(`/rooms${roomId}/join`, { password });
    expect(await back(guest)).toBe("in");
  });

  it("a member: every device goes, from this room only", async () => {
    const second = await app.createRoom(host.browser);
    const phone = await app.connect(await app.signIn("alex"), roomId);
    const elsewhere = await app.connect(member.browser, second);
    await kick(member);
    expect(phone.got("kicked")).toHaveLength(1);
    expect(phone.socket.connected).toBe(false);
    expect(elsewhere.socket.connected).toBe(true);
    expect(await back(phone)).toBe("kicked");
    expect(audit("room.kick")).toMatchObject([{ targetUserId: memberId }]);
    host.emit("CMD:roomPassword", { action: "regenerate" });
    await app.settle();
    expect(await back(phone)).toBe("in");
  });

  it("the platform owner, or the host: only that connection, and they can come back", async () => {
    const ownerBrowser = await app.owner();
    const owner = await app.connect(ownerBrowser, roomId);
    const tab = await app.connect(ownerBrowser, roomId);
    await kick(owner);
    expect(owner.socket.connected).toBe(false);
    expect(tab.socket.connected).toBe(true);
    expect(await back(owner)).toBe("in");
    await kick(host, tab);
    expect(host.socket.connected).toBe(false);
    expect(await back(host)).toBe("in");
    expect(app.saved(roomId).access.revoked).toEqual([]);
  });

  it("someone who isn't there: nothing happens", async () => {
    await app.leave(guest);
    clear();
    await kick(guest);
    expect(member.heard()).toEqual([]);
    expect(audit("room.kick")).toEqual([]);
  });

  it("the sharer: the room can share again", async () => {
    guest.emit("CMD:joinScreenShare", { file: false });
    await app.settle();
    await kick(guest);
    clear();
    member.emit("CMD:joinScreenShare", { file: false });
    await app.settle();
    expect(room.video).toBe("screenshare://" + member.clientId);
  });
});

it("a room that's gone does nothing more, whoever still holds it", async () => {
  await host.browser.delete(`/rooms${roomId}`);
  await app.settle();
  const before = app.dump();
  room.cmdHost(null, "https://example.com/late.mp4");
  room.saveRoom();
  room.setHost(memberId);
  expect(room.deleteRoom(null)).toBe(false);
  expect(room.kick(guest.clientId, null)).toBe(false);
  expect(room.applyPassword({ action: "regenerate" }, "", null)).toBeNull();
  await app.advance(3000);
  expect(app.dump()).toEqual(before);
  expect(app.ctx.io._nsps.has(roomId)).toBe(false);
});

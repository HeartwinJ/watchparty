// A screen or file share whose sharer isn't in the room: about 10 seconds to come back, then it ends for everyone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let roomId: string;
let ownerBrowser: Browser;
let sharerBrowser: Browser;
let sharer: Person;
let viewer: Person;

const LINK = "https://example.com/next.mp4";
const video = () => app.room(roomId).video;
const start = async (file = false) => {
  sharer.emit("CMD:joinScreenShare", { file });
  await app.settle();
};
/** The sharer's connection is back: the same person, a new socket */
const comeBack = async () => {
  const { clientId, sessionId } = sharer;
  sharer = await app.connect(sharerBrowser, roomId, { clientId, sessionId });
};

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
  ownerBrowser = await app.owner();
  roomId = await app.createRoom(ownerBrowser);
  sharerBrowser = await app.guest(roomId);
  sharer = await app.connect(sharerBrowser, roomId);
  viewer = await app.connect(await app.guest(roomId), roomId);
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

describe.each([
  ["screen", false, "screenshare://"],
  ["file", true, "fileshare://"],
] as const)("%s share", (_kind, file, prefix) => {
  it("ends for everyone when its sharer hasn't come back after 10 seconds", async () => {
    await start(file);
    await app.leave(sharer);
    await app.advance(8000);
    expect(video()).toBe(prefix + sharer.clientId);
    viewer.clear();
    await app.advance(4000);
    expect(video()).toBe("");
    expect(viewer.last("REC:host")).toMatchObject({ video: "", videoTS: 0 });
  });

  it("carries on when its sharer is back in time, however often", async () => {
    await start(file);
    viewer.clear();
    for (let i = 0; i < 3; i++) {
      await app.leave(sharer);
      await app.advance(7000);
      await comeBack();
      await app.advance(7000);
    }
    expect(video()).toBe(prefix + sharer.clientId);
    expect(viewer.got("REC:host")).toEqual([]);
    expect(
      viewer.last("roster").find((u: User) => u.id === sharer.clientId),
    ).toMatchObject({ isScreenShare: true });
  });
});

it("plays what's next in the queue, like Stop sharing", async () => {
  await start();
  viewer.emit("CMD:playlistAdd", LINK);
  await app.leave(sharer);
  await app.advance(12_000);
  expect(video()).toBe(LINK);
  expect(viewer.last("playlist")).toEqual([]);
});

it("someone else can share in the meantime, for as long as they like", async () => {
  await start();
  await app.leave(sharer);
  await app.advance(5000);
  viewer.emit("CMD:joinScreenShare", { file: false });
  await app.advance(20_000);
  expect(viewer.got("errorMessage")).toEqual([]);
  expect(video()).toBe("screenshare://" + viewer.clientId);
  // The first sharer, back again, hasn't got the share anymore
  await comeBack();
  sharer.emit("CMD:leaveScreenShare");
  await app.settle();
  expect(video()).toBe("screenshare://" + viewer.clientId);
});

it("a viewer can stop it in the meantime, and what plays next isn't ended", async () => {
  await start();
  await app.leave(sharer);
  viewer.emit("CMD:host", "");
  await app.settle();
  expect(video()).toBe("");
  viewer.emit("CMD:host", LINK);
  await app.advance(20_000);
  expect(video()).toBe(LINK);
});

it("a second absence gets its own 10 seconds", async () => {
  await start();
  await app.leave(sharer);
  await app.advance(8000);
  viewer.emit("CMD:host", LINK);
  await comeBack();
  await start();
  await app.leave(sharer);
  await app.advance(8000);
  expect(video()).toBe("screenshare://" + sharer.clientId);
});

it("a share that outlived a server restart ends too", async () => {
  await start();
  const room = app.room(roomId);
  room.saveRoom();
  await app.leave(sharer);
  await app.leave(viewer);
  // Forgotten like after a restart: loaded again from the database
  room.destroy();
  app.ctx.rooms.delete(roomId);
  app.room(roomId);
  viewer = await app.connect(viewer.browser, roomId);
  expect(viewer.last("REC:host").video).toBe(
    "screenshare://" + sharer.clientId,
  );
  await app.advance(12_000);
  expect(viewer.last("REC:host").video).toBe("");
});

it("leaving without a share says nothing; someone else's share stays", async () => {
  sharer.emit("CMD:leaveScreenShare");
  await app.settle();
  expect(sharer.got("errorMessage")).toEqual([]);
  await start();
  viewer.emit("CMD:leaveScreenShare");
  await app.settle();
  expect(viewer.got("errorMessage")).toEqual(["Not the active sharer"]);
  expect(video()).toBe("screenshare://" + sharer.clientId);
});

describe("ghosts", () => {
  const ghost = async (ids = {}) => {
    const member = await app.member("sam");
    roomId = await app.createRoom(member);
    sharerBrowser = member;
    sharer = await app.connect(member, roomId);
    viewer = await app.connect(await app.guest(roomId), roomId);
    return () => app.connect(ownerBrowser, roomId, ids);
  };

  it("can't stand in for the sharer, and learn that the share ended", async () => {
    const connectGhost = await ghost();
    await start();
    const { clientId, sessionId } = sharer;
    const watcher = await connectGhost();
    expect(watcher.last("REC:ghost")).toEqual({ active: true });
    await app.leave(sharer);
    // Even with the sharer's own id
    await app.connect(ownerBrowser, roomId, { clientId, sessionId });
    await app.advance(12_000);
    expect(video()).toBe("");
    expect(watcher.last("REC:host").video).toBe("");
    expect(viewer.last("REC:host").video).toBe("");
  });

  it("coming, leaving and trying to end it changes nothing for the others", async () => {
    const connectGhost = await ghost();
    await start();
    viewer.clear();
    const watcher = await connectGhost();
    watcher.emit("CMD:leaveScreenShare");
    watcher.emit("CMD:host", "");
    await app.settle();
    await app.leave(watcher);
    await app.advance(15_000);
    expect(video()).toBe("screenshare://" + sharer.clientId);
    expect(viewer.log.filter((e) => e.event !== "REC:tsMap")).toEqual([]);
  });
});

it("a room deleted meanwhile stays deleted", async () => {
  await start();
  await app.leave(sharer);
  await ownerBrowser.delete("/rooms" + roomId);
  await app.advance(15_000);
  expect(app.ctx.io._nsps.has(roomId)).toBe(false);
  expect(app.ctx.rooms.has(roomId)).toBe(false);
});

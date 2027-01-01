// What a guest's cookie opens: one room, until its password changes or they're kicked. And rooms saved by older
// versions stay locked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveRoomData } from "./utils/db.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let owner: Browser;
let roomId: string;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  owner = await app.owner();
  roomId = await app.createRoom(owner);
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const refused = (b: Browser, room = roomId) =>
  expect(app.connect(b, room)).rejects.toThrow("unauthorized");

describe("a guest", () => {
  it("gets into their room only, and not onto the account routes", async () => {
    const other = await app.createRoom(owner);
    const guest = await app.guest(roomId);
    await app.connect(guest, roomId);
    await refused(guest, other);
    await refused(guest, "/");
    expect((await guest.get("/generateName")).status).toBe(200);
    for (const path of ["/rooms/mine", "/history", "/watchlist", "/account"]) {
      expect([path, (await guest.get(path)).status]).toEqual([path, 401]);
    }
    expect((await guest.delete(`/rooms${roomId}`)).status).toBe(401);
  });

  it("is out after a new password, also from the member routes", async () => {
    const guest = await app.guest(roomId);
    app
      .room(roomId)
      .applyPassword({ action: "set", password: "another one" }, "", null);
    await refused(guest);
    expect((await guest.get("/generateName")).status).toBe(401);
    expect((await guest.get("/session")).json.guestRooms).toEqual([]);
  });

  it("stays out after a kick, with the cookie or by joining again", async () => {
    const guest = await app.guest(roomId);
    const person = await app.connect(guest, roomId);
    app.room(roomId).kick(person.clientId, null);
    await refused(guest);
    const { password } = app.room(roomId).access;
    expect(
      (await guest.post(`/rooms${roomId}/join`, { password })).json,
    ).toEqual({ error: "kicked" });
    // Also once the room was saved and loaded again
    app.room(roomId).destroy();
    app.ctx.rooms.delete(roomId);
    app.room(roomId);
    await refused(guest);
  });

  it("keeps access when only the password is turned off, but needs a cookie then too", async () => {
    const guest = await app.guest(roomId);
    app
      .room(roomId)
      .applyPassword({ action: "enable", enabled: false }, "", null);
    await app.connect(guest, roomId);
    await refused(app.browser());
    const walkIn = app.browser();
    expect((await walkIn.post(`/rooms${roomId}/join`)).status).toBe(200);
    await app.connect(walkIn, roomId);
  });

  it("can't use a cookie from a server with another secret", async () => {
    const guest = await app.guest(roomId);
    const elsewhere = await startApp({
      config: { SESSION_SECRET: "another-secret" },
    });
    saveRoomData(
      elsewhere.db,
      roomId,
      app.room(roomId).serialize(),
      Date.now(),
    );
    elsewhere.room(roomId);
    const visitor = elsewhere.browser();
    guest.cookies.forEach((v, k) => visitor.cookies.set(k, v));
    await expect(elsewhere.connect(visitor, roomId)).rejects.toThrow(
      "unauthorized",
    );
  });
});

describe("rooms saved by older versions", () => {
  const saved = (access: unknown) => {
    const id = "/from-an-older-version";
    saveRoomData(
      app.db,
      id,
      JSON.stringify({ video: "", videoTS: 0, ...(access ? { access } : {}) }),
      Date.now(),
    );
    return id;
  };
  const password = "old password";

  it.each([
    ["without `enabled`", { password, epoch: 2, revoked: [] }],
    ["with `enabled` null", { password, enabled: null }],
    ["with `enabled` 0", { password, enabled: 0 }],
    ["with `enabled` as text", { password, enabled: "false" }],
  ])("stay locked %s, with their password", async (_name, access) => {
    const id = saved(access);
    const visitor = app.browser();
    expect((await visitor.get(`/rooms${id}/info`)).json.passwordRequired).toBe(
      true,
    );
    expect((await visitor.post(`/rooms${id}/join`)).status).toBe(401);
    await refused(visitor, id);
    expect((await visitor.post(`/rooms${id}/join`, { password })).status).toBe(
      200,
    );
    await app.connect(visitor, id);
  });

  it.each([
    ["no access data", undefined],
    ["an unusable password", { password: "", enabled: false }],
    ["access that isn't an object", "open"],
  ])("get a new password with %s", async (_name, access) => {
    const id = saved(access);
    const visitor = app.browser();
    expect((await visitor.get(`/rooms${id}/info`)).json.passwordRequired).toBe(
      true,
    );
    expect(
      (await visitor.post(`/rooms${id}/join`, { password: "" })).status,
    ).toBe(401);
    expect(app.room(id).access.password.length).toBeGreaterThanOrEqual(8);
  });

  it("stay open when the host had turned the password off", async () => {
    const id = saved({ password, enabled: false });
    const visitor = app.browser();
    expect((await visitor.get(`/rooms${id}/info`)).json.passwordRequired).toBe(
      false,
    );
    expect((await visitor.post(`/rooms${id}/join`)).status).toBe(200);
  });
});

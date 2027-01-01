// Removing people from a room: who can come back, and what it does to the call.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let ownerBrowser: Browser;
let kim: Browser & { userId: string };

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  ownerBrowser = await app.owner();
  kim = await app.member("kim");
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const kick = async (by: Person, who: Person) => {
  by.emit("CMD:kickUser", { userToBeKicked: who.clientId });
  await app.settle();
};

describe("a kicked account that hosts the room", () => {
  it("can come back once the admin page makes it the host", async () => {
    const roomId = await app.createRoom(ownerBrowser);
    const owner = await app.connect(ownerBrowser, roomId);
    await kick(owner, await app.connect(kim, roomId));
    await expect(app.connect(kim, roomId)).rejects.toThrow("kicked");
    expect((await kim.post(`/rooms${roomId}/join`)).status).toBe(403);

    const made = await ownerBrowser.post(`/admin/rooms${roomId}/host`, {
      userId: kim.userId,
    });
    expect(made.status).toBe(200);
    expect((await kim.post(`/rooms${roomId}/join`)).status).toBe(200);
    const back = await app.connect(kim, roomId);
    expect(back.last("REC:roomHost")).toMatchObject({ isHost: true });
    expect(app.saved(roomId).access.revoked).toEqual([]);
  });

  it("only leaves for now when it's kicked from its own room", async () => {
    const roomId = await app.createRoom(kim);
    const owner = await app.connect(ownerBrowser, roomId);
    const first = await app.connect(kim, roomId);
    await kick(owner, first);
    expect(first.got("kicked")).toHaveLength(1);
    expect(first.socket.connected).toBe(false);

    // By themself, and from the admin page
    const second = await app.connect(kim, roomId);
    await kick(second, second);
    expect(second.socket.connected).toBe(false);
    const third = await app.connect(kim, roomId);
    const reply = await ownerBrowser.post(`/admin/rooms${roomId}/kick`, {
      clientId: third.clientId,
    });
    expect(reply.status).toBe(204);
    const back = await app.connect(kim, roomId);
    expect(back.last("REC:roomHost")).toMatchObject({ isHost: true });
  });

  it("gets back into a room saved while its host was still locked out", async () => {
    const roomId = await app.createRoom(kim);
    const saved = app.saved(roomId);
    saved.access.revoked = ["user:" + kim.userId, "some-guest"];
    app.db
      .prepare("UPDATE rooms SET data = ? WHERE roomId = ?")
      .run(JSON.stringify(saved), roomId);
    app.room(roomId).destroy();
    app.ctx.rooms.delete(roomId);
    expect((await kim.get(`/rooms${roomId}/info`)).status).toBe(200);
    await app.connect(kim, roomId);
    // Only the host: other kicks still stand
    expect(app.room(roomId).access.isRevoked("some-guest")).toBe(true);
  });

  it("stays out after handing the room to someone else and being kicked", async () => {
    const roomId = await app.createRoom(kim);
    const host = await app.connect(kim, roomId);
    const owner = await app.connect(ownerBrowser, roomId);
    host.emit("CMD:transferHost", { clientId: owner.clientId });
    await app.settle();
    await kick(owner, host);
    await expect(app.connect(kim, roomId)).rejects.toThrow("kicked");
  });
});

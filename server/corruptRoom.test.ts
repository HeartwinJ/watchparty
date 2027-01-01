// A room whose saved data can't be read: nobody can open it, but its host and the platform owner can still delete it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listAudit } from "./audit.ts";
import { getRoom } from "./utils/db.ts";
import { upsertHistory, describeHistoryItem } from "./utils/history.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type TestApp,
} from "./test/harness.ts";

const SECRET = "hunter2-room-password";
const CORRUPT = {
  "broken JSON": `${SECRET} {"access":{"password":"${SECRET}"}`,
  "JSON that isn't a room": "null",
};

let app: TestApp;
let owner: Browser;
let sam: Browser & { userId: string };
let warn: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  app = await startApp();
  owner = await app.owner();
  sam = await app.member("sam");
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** A room of sam's that was unloaded and then damaged */
async function corruptRoom(data: string) {
  const roomId = await app.createRoom(sam);
  app.room(roomId).destroy();
  app.ctx.rooms.delete(roomId);
  app.db
    .prepare("UPDATE rooms SET data = ? WHERE roomId = ?")
    .run(data, roomId);
  const url = "https://example.com/a.mp4";
  upsertHistory(app.db, {
    ...describeHistoryItem(url, null)!,
    roomId,
    url,
    meta: null,
    position: 1,
    duration: 10,
    finished: false,
  });
  return roomId;
}
const rowsOf = (roomId: string) => [
  getRoom(app.db, roomId),
  ...app.db.prepare("SELECT * FROM history WHERE roomId = ?").all(roomId),
];

describe.each(Object.entries(CORRUPT))("a room with %s", (_name, data) => {
  it("can't be opened, and the log doesn't quote it", async () => {
    const roomId = await corruptRoom(data);
    expect(app.ctx.loadRoom(roomId)).toBeUndefined();
    expect((await sam.get(`/rooms${roomId}/info`)).status).toBe(404);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("failed to load room"),
      roomId,
      expect.anything(),
    );
    const logged = [...warn.mock.calls, ...log.mock.calls]
      .flat()
      .map((a) => (a instanceof Error ? a.stack : String(a)))
      .join("\n");
    expect(logged).not.toContain("hunter2");
  });

  it("can be deleted by its host, which frees the slot", async () => {
    const roomId = await corruptRoom(data);
    expect((await sam.get("/rooms/mine")).json.hostedTotal).toBe(1);
    const r = await sam.delete(`/rooms${roomId}`);
    expect(r.status).toBe(204);
    expect(rowsOf(roomId)).toEqual([undefined]);
    expect((await sam.get("/rooms/mine")).json.hostedTotal).toBe(0);
    expect((await sam.delete(`/rooms${roomId}`)).status).toBe(404);
    const [event] = listAudit(app.db, { kinds: ["room.deleted"] });
    expect(event).toMatchObject({ roomId: roomId.slice(1) });
  });

  it("can be deleted by the platform owner through every route", async () => {
    const [a, b, c] = [
      await corruptRoom(data),
      await corruptRoom(data),
      await corruptRoom(data),
    ];
    expect((await owner.delete(`/rooms${a}`)).status).toBe(204);
    expect((await owner.delete(`/admin/rooms${b}`)).status).toBe(204);
    expect(
      (await owner.post("/admin/rooms/delete", { roomIds: [c.slice(1)] })).json,
    ).toEqual({ deleted: 1, failed: 0 });
    for (const id of [a, b, c]) {
      expect(rowsOf(id)).toEqual([undefined]);
    }
    expect(
      listAudit(app.db, { kinds: ["room.deleted"] }).map((e) => e.actor?.id),
    ).toContain("owner");
  });

  it("can't be deleted by anyone else", async () => {
    const roomId = await corruptRoom(data);
    const kim = await app.member("kim");
    expect((await kim.delete(`/rooms${roomId}`)).status).toBe(403);
    expect((await app.browser().delete(`/rooms${roomId}`)).status).toBe(401);
    expect((await kim.delete(`/admin/rooms${roomId}`)).status).toBe(403);
    expect(getRoom(app.db, roomId)).toBeDefined();
  });

  it("reports a failed delete", async () => {
    const roomId = await corruptRoom(data);
    app.db.exec(
      "CREATE TRIGGER no_delete BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'disk'); END",
    );
    for (const path of [`/rooms${roomId}`, `/admin/rooms${roomId}`]) {
      const r = await owner.delete(path);
      expect(r.status).toBe(500);
      expect(r.json).toEqual({ error: "delete_failed" });
    }
    expect(getRoom(app.db, roomId)).toBeDefined();
  });
});

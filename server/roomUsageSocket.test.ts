// Socket tests for usage tracking in a room (usage.ts): sessions per socket (never ghosts), names, plays, and usage
// that outlives a deleted room.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";
import { usageFor } from "./usage.ts";

const ROOM = "usage-room";
const AIO =
  "https://aio.example.com/api/v1/debrid/playback/secretblob/movie.mkv#wp-name=Spring";

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  // The handshake says who the socket is (app.ts sets these from the session)
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      const auth = s.handshake.auth as Record<string, unknown>;
      s.data.owner = true;
      s.data.userId = auth.userId ?? null;
      s.data.guestId = auth.guestId ?? null;
      s.data.ghost = auth.ghost === true;
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, "/" + ROOM);
  room.saveRoom();
  const clients: ClientSocket[] = [];
  const join = async (auth: Record<string, unknown> = {}) => {
    const socket = connect(`http://127.0.0.1:${port}/${ROOM}`, {
      transports: ["websocket"],
      query: { clientId: randomUUID() },
      auth: { sessionId: randomUUID() + randomUUID(), ...auth },
      forceNew: true,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    return socket;
  };
  const close = async () => {
    Room.onDeleted = null;
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  const sessions = () =>
    db.prepare("SELECT * FROM usage_sessions ORDER BY id").all() as any[];
  const plays = () =>
    db.prepare("SELECT * FROM usage_plays ORDER BY id").all() as any[];
  return { room, db, join, close, sessions, plays };
}

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe("Room usage", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("records sessions with names and plays with who chose them, never ghosts", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const alex = await t.join({ userId: "u1" });
    const guest = await t.join({ guestId: "g1" });
    const ghost = await t.join({ ghost: true, userId: "owner" });
    alex.emit("CMD:name", "Alex");
    ghost.emit("CMD:name", "Spy");
    alex.emit("CMD:host", AIO);
    await settle();
    expect(usageFor(t.db).present("/" + ROOM)).toEqual([
      { userId: "u1", name: "Alex" },
      { userId: null, name: null },
    ]);
    expect(t.plays()).toMatchObject([
      { roomId: "/" + ROOM, userId: "u1", title: "Spring" },
    ]);
    expect(JSON.stringify(t.plays())).not.toContain("secretblob");

    guest.disconnect();
    ghost.disconnect();
    await settle();
    const rows = t.sessions();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ userId: "u1", leftAt: null });
    expect(rows[1]).toMatchObject({ guestId: "g1" });
    expect(rows[1].leftAt).toEqual(expect.any(Number));
  });

  it("keeps usage when the room is deleted and closes its sessions", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const alex = await t.join({ userId: "u1" });
    alex.emit("CMD:host", "https://x.example/a/film.mp4");
    await settle();
    expect(t.room.deleteRoom(null)).toBe(true);
    await settle();
    expect(t.sessions()).toHaveLength(1);
    expect(t.sessions()[0].leftAt).toEqual(expect.any(Number));
    expect(t.plays()).toMatchObject([{ title: "film.mp4" }]);
  });
});

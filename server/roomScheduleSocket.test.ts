import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { getRoom, openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";
import { expireSchedule } from "./room/controls.ts";
import { SCHEDULE_ERROR } from "./schedule.ts";

const HOUR = 3_600_000;

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  // Owners control the room; a socket that connects with ?guest=1 is a guest (see roomAccessSocket.test.ts)
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      s.data.platformOwner = s.handshake.query.guest !== "1";
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, "/schedule-room");
  const clients: ClientSocket[] = [];
  const join = async (guest = false) => {
    const socket = connect(`http://127.0.0.1:${port}/schedule-room`, {
      transports: ["websocket"],
      query: { clientId: randomUUID(), ...(guest ? { guest: "1" } : {}) },
      auth: { sessionId: randomUUID() + randomUUID() },
      forceNew: true,
    });
    clients.push(socket);
    const first = next<RoomSchedule | null>(socket, "REC:schedule");
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    return { socket, first };
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  return { room, io, db, join, close };
}

const next = <T>(
  socket: ClientSocket,
  event: string,
  pred: (v: T) => boolean = () => true,
) =>
  new Promise<T>((resolve) => {
    const fn = (v: T) => {
      if (pred(v)) {
        socket.off(event, fn);
        resolve(v);
      }
    };
    socket.on(event, fn);
  });

const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

describe("Scheduled watch session (CMD:schedule)", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("is sent on connect, set by the host for everyone, announced and saved", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const host = await t.join();
    const guest = await t.join(true);
    expect(await host.first).toBeNull();
    expect(await guest.first).toBeNull();

    const at = Date.now() + 2 * HOUR;
    const got = next<RoomSchedule | null>(guest.socket, "REC:schedule");
    const chat = next<ChatMessage>(guest.socket, "REC:chat");
    host.socket.emit("CMD:schedule", { at: at + 123, note: " Movie night " });
    const rounded = Math.floor((at + 123) / 1000) * 1000;
    expect(await got).toEqual({ at: rounded, note: "Movie night" });
    const line = await chat;
    expect(line).toMatchObject({
      id: host.socket.io.opts.query?.clientId,
      cmd: "schedule",
    });
    expect(JSON.parse(line.msg ?? "")).toEqual({
      at: rounded,
      note: "Movie night",
    });
    expect(t.room.schedule).toEqual({ at: rounded, note: "Movie night" });
    // Saved with the room
    const saved = JSON.parse(getRoom(t.db, "/schedule-room")!.data!);
    expect(saved.schedule).toEqual({ at: rounded, note: "Movie night" });

    // A late joiner gets it on connect
    const late = await t.join(true);
    expect(await late.first).toEqual({ at: rounded, note: "Movie night" });

    // The same schedule again is a no-op (no chat line)
    const lines = t.room.chat.length;
    host.socket.emit("CMD:schedule", { at: rounded, note: "Movie night" });
    await settle();
    expect(t.room.chat.length).toBe(lines);

    // Cleared
    const cleared = next<RoomSchedule | null>(guest.socket, "REC:schedule");
    const clearLine = next<ChatMessage>(guest.socket, "REC:chat");
    host.socket.emit("CMD:schedule", null);
    expect(await cleared).toBeNull();
    expect((await clearLine).msg).toBe("");
    expect(t.room.schedule).toBeNull();
  });

  it("is a room control: guests are refused", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const guest = await t.join(true);
    const err = next<string>(guest.socket, "errorMessage");
    guest.socket.emit("CMD:schedule", { at: Date.now() + HOUR });
    expect(await err).toBe("Only the room's host can do that.");
    expect(t.room.schedule).toBeNull();
  });

  it("refuses invalid times and rate limits changes", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const host = await t.join();
    const err = next<string>(host.socket, "errorMessage");
    host.socket.emit("CMD:schedule", { at: Date.now() - HOUR });
    expect(await err).toBe(SCHEDULE_ERROR);
    expect(t.room.schedule).toBeNull();

    const limited = next<string>(host.socket, "errorMessage", (m) =>
      m.startsWith("Too many"),
    );
    for (let i = 1; i <= 11; i++) {
      host.socket.emit("CMD:schedule", { at: Date.now() + i * HOUR });
    }
    await limited;
    await settle();
    // The 11th change didn't apply
    expect(t.room.chat.filter((c) => c.cmd === "schedule")).toHaveLength(10);
  });

  it("survives a reload and clears itself 6 h after it started", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const at = Date.now() + HOUR;
    t.room.schedule = { at, note: "Fri" };
    const data = t.room.serialize();
    const copy = new Room(t.io, t.db, "/schedule-copy", data);
    expect(copy.schedule).toEqual({ at, note: "Fri" });
    // An old room without one, and one that's long over
    expect(
      new Room(t.io, t.db, "/schedule-old", JSON.stringify({})).schedule,
    ).toBeNull();
    copy.destroy();

    const host = await t.join();
    await host.first;
    const cleared = next<RoomSchedule | null>(host.socket, "REC:schedule");
    expireSchedule(t.room, at + 6 * HOUR - 1);
    expect(t.room.schedule).not.toBeNull();
    const lines = t.room.chat.length;
    expireSchedule(t.room, at + 6 * HOUR + 1);
    expect(await cleared).toBeNull();
    expect(t.room.schedule).toBeNull();
    // Quietly: no chat line
    expect(t.room.chat.length).toBe(lines);
  });
});

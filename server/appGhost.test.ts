// Ghost spectate wiring in app.ts: GHOST_SPECTATE, open mode, and the quiet room load for a ghost's connection.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as ioClient, type Socket } from "socket.io-client";
import defaultConfig from "./config.ts";
import { createApp, type AppConfig } from "./app.ts";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";

let ctx: ReturnType<typeof createApp> | undefined;
let base = "";
const sockets: Socket[] = [];
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-ghost-build-"));

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  sockets.splice(0).forEach((s) => s.disconnect());
  if (ctx) {
    for (const room of ctx.rooms.values()) {
      room.destroy();
    }
    ctx.io.close();
    await new Promise((r) => ctx!.server.close(r));
    ctx = undefined;
  }
  Room.ghostSpectate = false;
  vi.restoreAllMocks();
});

async function start(overrides: Partial<AppConfig> = {}) {
  const config: AppConfig = {
    ...defaultConfig,
    SPONSORBLOCK_URL: "off",
    INTRODB_URL: "off",
    THEINTRODB_URL: "off",
    ANISKIP_URL: "off",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "hunter22",
    SESSION_SECRET: "s".repeat(32),
    AIOSTREAMS_MANIFEST_URL: "",
    NODE_ENV: "test",
    BUILD_DIRECTORY: buildDir,
    GHOST_SPECTATE: "true",
    ...overrides,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  return ctx;
}

async function login() {
  const resp = await fetch(base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "hunter22" }),
  });
  return resp.headers.getSetCookie()[0]?.split(";")[0] ?? "";
}

/** A stored room someone else hosts, not loaded in memory */
function storedRoom(app: ReturnType<typeof createApp>) {
  const room = app.createNewRoom()!;
  room.hostUserId = "someone-else";
  room.saveRoom();
  room.destroy();
  app.rooms.delete(room.roomId);
  return room.roomId;
}

async function join(roomId: string, cookie: string, visible = false) {
  const socket = ioClient(base + roomId, {
    transports: ["websocket"],
    extraHeaders: cookie ? { cookie } : {},
    query: {
      roomId: roomId.slice(1),
      clientId: randomUUID(),
      ...(visible ? { visible: "1" } : {}),
    },
    auth: { sessionId: "x".repeat(32) },
    forceNew: true,
    reconnection: false,
  });
  sockets.push(socket);
  let ghost: GhostInfo | null = null;
  socket.on("REC:ghost", (info: GhostInfo) => (ghost = info));
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  await new Promise((r) => setTimeout(r, 50));
  return { socket, ghost: () => ghost };
}

const loadLine = (roomId: string) =>
  vi
    .mocked(console.log)
    .mock.calls.some(
      (c) => c[0] === "loading room %s into memory" && c[1] === roomId,
    );

describe("ghost spectate (app wiring)", () => {
  it("loads a room for a ghost without a log line, and logs a visible join", async () => {
    const app = await start();
    const cookie = await login();
    const quietRoom = storedRoom(app);
    const g = await join(quietRoom, cookie);
    expect(g.ghost()).toEqual({ active: true });
    expect(app.rooms.get(quietRoom)?.quiet).toBe(true);
    expect(loadLine(quietRoom)).toBe(false);
    expect(app.rooms.get(quietRoom)?.roster).toEqual([]);

    const loudRoom = storedRoom(app);
    const v = await join(loudRoom, cookie, true);
    expect(v.ghost()).toBeNull();
    expect(loadLine(loudRoom)).toBe(true);
    expect(app.rooms.get(loudRoom)?.roster.length).toBe(1);

    // Someone visible joining a quietly loaded room makes it a normal room again
    await join(quietRoom, cookie, true);
    expect(app.rooms.get(quietRoom)?.quiet).toBe(false);
  });

  it("never applies in open mode, where everyone is the platform owner", async () => {
    const app = await start({ ADMIN_PASSWORD: "" });
    expect(Room.ghostSpectate).toBe(false);
    const roomId = storedRoom(app);
    const s = await join(roomId, "");
    expect(s.ghost()).toBeNull();
    expect(app.rooms.get(roomId)?.roster.length).toBe(1);
    expect(loadLine(roomId)).toBe(true);
  });

  it("is off unless GHOST_SPECTATE is set", async () => {
    const app = await start({ GHOST_SPECTATE: false });
    expect(Room.ghostSpectate).toBe(false);
    const cookie = await login();
    const roomId = storedRoom(app);
    const s = await join(roomId, cookie);
    expect(s.ghost()).toBeNull();
  });
});

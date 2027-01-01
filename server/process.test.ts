// The server as a real process (server.ts): starting, settings, saving on SIGTERM, and what a crash costs. Each one
// runs in an empty directory of its own with nothing but the settings given here, so no .env is read.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect, type Socket } from "socket.io-client";
import { insertRoom, openDatabase } from "./utils/db.ts";

const SERVER = path.join(import.meta.dirname, "server.ts");
const PASSWORD = "owner-password";
const DAY = 24 * 3600_000;
const VIDEO = "https://example.com/movie.mp4";

let dir: string;
let dbFile: string;
let children: ChildProcess[] = [];
let sockets: Socket[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-process-"));
  dbFile = path.join(dir, "data", "watchparty.db");
  // Read from the working directory, like the Docker image has it
  fs.symlinkSync(path.join(import.meta.dirname, "../words"), dir + "/words");
});
afterEach(async () => {
  sockets.splice(0).forEach((s) => s.disconnect());
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGKILL");
      await gone;
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** Starts the server; `base` answers once it's listening */
async function start(env: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOST: "127.0.0.1",
      PORT: String(port),
      ADMIN_PASSWORD: PASSWORD,
      SESSION_SECRET: "process-test",
      // Nothing outside is contacted
      SPONSORBLOCK_URL: "off",
      INTRODB_URL: "off",
      THEINTRODB_URL: "off",
      ANISKIP_URL: "off",
      ...env,
    },
  });
  children.push(child);
  const run = { child, base: `http://127.0.0.1:${port}`, output: "" };
  for (const stream of [child.stdout, child.stderr]) {
    stream!.on("data", (chunk) => (run.output += chunk));
  }
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (r) => child.once("close", (code, signal) => r({ code, signal })),
  );
  return { ...run, run, exited };
}
type Server = Awaited<ReturnType<typeof start>>;

async function listening(s: Server) {
  await vi.waitFor(
    () =>
      expect(
        s.run.output.includes("listening on") || s.child.exitCode !== null,
      ).toBe(true),
    { timeout: 15_000, interval: 20 },
  );
  expect(s.run.output).toContain("listening on");
}

async function login(s: Server, username = "admin", password = PASSWORD) {
  const resp = await fetch(s.base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const cookie = resp.headers.getSetCookie()[0]?.split(";")[0];
  return { status: resp.status, cookie };
}

/** The platform owner in a room, ready to send commands */
async function enter(s: Server, cookie: string, roomId: string) {
  const socket = connect(s.base + roomId, {
    transports: ["websocket"],
    query: { clientId: randomUUID(), roomId: roomId.slice(1) },
    auth: { sessionId: randomUUID() },
    extraHeaders: { cookie },
    forceNew: true,
    reconnection: false,
  });
  sockets.push(socket);
  const got = new Map<string, any>();
  socket.onAny((event, arg) => got.set(event, arg));
  await vi.waitFor(() => expect(got.has("roster")).toBe(true), 5000);
  return { socket, got };
}

async function createRoom(s: Server, cookie: string) {
  const resp = await fetch(s.base + "/createRoom", {
    method: "POST",
    headers: { cookie },
  });
  return ((await resp.json()) as { name: string }).name;
}

/** What's in the database now, read by another process as a backup does */
function saved(roomId: string): any {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT data FROM rooms WHERE roomId = ?")
      .get(roomId);
    return row && JSON.parse(String(row.data));
  } finally {
    db.close();
  }
}

// Starting node with the server takes about a second
vi.setConfig({ testTimeout: 30_000 });

describe("stopping", () => {
  it.each(["SIGTERM", "SIGINT"] as const)(
    "%s saves what just happened, and the next start has it",
    async (signal) => {
      const s = await start();
      await listening(s);
      const { cookie } = await login(s);
      const roomId = await createRoom(s, cookie!);
      const { socket, got } = await enter(s, cookie!, roomId);
      socket.emit("CMD:host", VIDEO);
      socket.emit("CMD:seek", 1234);
      socket.emit("CMD:chat", "see you");
      await vi.waitFor(() =>
        expect(got.get("REC:chat")).toMatchObject({ msg: "see you" }),
      );
      s.child.kill(signal);
      expect(await s.exited).toEqual({ code: 0, signal: null });
      expect(s.run.output).toContain(`${signal} received, saving 1 rooms`);
      expect(saved(roomId)).toMatchObject({ video: VIDEO, videoTS: 1234 });
      // The watch session ended with the process
      const db = new DatabaseSync(dbFile, { readOnly: true });
      expect(
        db
          .prepare("SELECT COUNT(*) AS n FROM usage_sessions WHERE leftAt > 0")
          .get(),
      ).toEqual({ n: 1 });
      db.close();

      const again = await start();
      await listening(again);
      // The same secret: still signed in
      const back = await enter(again, cookie!, roomId);
      expect(back.got.get("REC:host")).toMatchObject({
        video: VIDEO,
        videoTS: 1234,
      });
      expect(back.got.get("chatinit").at(-1)).toMatchObject({ msg: "see you" });
    },
  );

  it("a crash keeps what was saved a second ago", async () => {
    const s = await start();
    await listening(s);
    const { cookie } = await login(s);
    const roomId = await createRoom(s, cookie!);
    const { socket } = await enter(s, cookie!, roomId);
    socket.emit("CMD:host", VIDEO);
    socket.emit("CMD:chat", "before the crash");
    // The save loop, without anyone asking
    await vi.waitFor(
      () => expect(saved(roomId).chat.at(-1).msg).toBe("before the crash"),
      { timeout: 5000, interval: 50 },
    );
    s.child.kill("SIGKILL");
    expect(await s.exited).toEqual({ code: null, signal: "SIGKILL" });

    const again = await start();
    await listening(again);
    const { got } = await enter(again, cookie!, roomId);
    expect(got.get("REC:host")).toMatchObject({ video: VIDEO });
    expect(got.get("chatinit").at(-1).msg).toBe("before the crash");
  });
});

describe("starting", () => {
  it.each([
    [
      "only the old APP_PASSWORD is set, rather than open to everyone",
      { ADMIN_PASSWORD: "", APP_PASSWORD: "old-password" },
      "APP_PASSWORD is no longer used",
      "old-password",
    ],
    [
      "ADMIN_USERNAME isn't a valid name",
      { ADMIN_USERNAME: "a b" },
      "ADMIN_USERNAME must be",
      PASSWORD,
    ],
  ])("refuses when %s", async (_when, env, message, secret) => {
    const s = await start(env);
    expect(await s.exited).toEqual({ code: 1, signal: null });
    expect(s.run.output).toContain(message);
    expect(s.run.output).not.toContain("listening on");
    expect(s.run.output).not.toContain(secret);
    expect(fs.existsSync(dbFile)).toBe(false);
  });

  it("refuses a database of a newer version and leaves it alone", async () => {
    const db = openDatabase(dbFile);
    insertRoom(db, "/precious");
    db.exec("PRAGMA user_version = 9999");
    db.close();
    const before = fs.readFileSync(dbFile);
    const s = await start();
    expect((await s.exited).code).not.toBe(0);
    expect(s.run.output).toContain("schema 9999");
    expect(s.run.output).not.toContain("listening on");
    expect(fs.readFileSync(dbFile)).toEqual(before);
  });

  it("deletes rooms nobody used for ROOM_MAX_IDLE_DAYS, except pinned ones", async () => {
    const db = openDatabase(dbFile);
    const now = Date.now();
    insertRoom(db, "/fresh", now - 9 * DAY);
    insertRoom(db, "/stale", now - 11 * DAY);
    insertRoom(db, "/pinned", now - 400 * DAY);
    db.exec("UPDATE rooms SET pinned = 1 WHERE roomId = '/pinned'");
    db.close();
    const s = await start({ ROOM_MAX_IDLE_DAYS: "10" });
    await listening(s);
    const left = new DatabaseSync(dbFile, { readOnly: true });
    expect(
      left
        .prepare("SELECT roomId FROM rooms ORDER BY roomId")
        .all()
        .map((r) => r.roomId),
    ).toEqual(["/fresh", "/pinned"]);
    left.close();
  });

  it("reads .env from where it runs, and real environment variables win", async () => {
    fs.writeFileSync(
      path.join(dir, ".env"),
      "ADMIN_USERNAME=fromfile\nADMIN_PASSWORD=file-password\n",
    );
    const s = await start();
    await listening(s);
    expect((await login(s, "fromfile", PASSWORD)).status).toBe(204);
    expect((await login(s, "fromfile", "file-password")).status).toBe(401);
    expect((await login(s, "admin", PASSWORD)).status).toBe(401);
    expect(s.run.output).not.toContain(PASSWORD);
  });

  it("without ADMIN_PASSWORD warns that everyone is the owner", async () => {
    const s = await start({ ADMIN_PASSWORD: "" });
    await listening(s);
    expect(s.run.output).toContain("authentication is DISABLED");
    const resp = await fetch(s.base + "/admin/rooms");
    expect(resp.status).toBe(200);
  });
});

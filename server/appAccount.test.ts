// The Account dialog's routes on the real app: changing your password or signing out other devices also drops the
// other devices' open room sockets, but keeps this browser's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import defaultConfig from "./config.ts";
import { createApp, type AppConfig } from "./app.ts";
import { openDatabase } from "./utils/db.ts";
import { createPasswordReset } from "./utils/passwordResets.ts";
import { insertUser } from "./utils/users.ts";
import { hashPasswordSync } from "./utils/passwords.ts";

let buildDir: string;
let ctx: ReturnType<typeof createApp> | undefined;
let base = "";
const clients: ClientSocket[] = [];

beforeEach(() => {
  buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-build-"));
  fs.writeFileSync(path.join(buildDir, "index.html"), "<!doctype html>SPA");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  clients.splice(0).forEach((c) => c.disconnect());
  if (ctx) {
    for (const room of ctx.rooms.values()) {
      room.destroy();
    }
    ctx.server.closeAllConnections();
    await new Promise<void>((r) => ctx!.io.close(() => r()));
    ctx.db.close();
  }
  ctx = undefined;
  fs.rmSync(buildDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function start() {
  const config: AppConfig = {
    ...defaultConfig,
    SPONSORBLOCK_URL: "off",
    INTRODB_URL: "off",
    THEINTRODB_URL: "off",
    ANISKIP_URL: "off",
    APP_PASSWORD: "",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "hunter22",
    SESSION_SECRET: "s".repeat(32),
    AIOSTREAMS_MANIFEST_URL: "",
    NODE_ENV: "test",
    BUILD_DIRECTORY: buildDir,
  };
  ctx = createApp({ config, db: openDatabase(":memory:") });
  await new Promise<void>((r) => ctx!.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(ctx.server.address() as AddressInfo).port}`;
  insertUser(ctx.db, {
    id: "sam1",
    username: "sam",
    passwordHash: hashPasswordSync("sam-password"),
  });
}

const cookieOf = (resp: Response) =>
  resp.headers.getSetCookie()[0].split(";")[0];

async function login(username: string, password: string) {
  const resp = await fetch(base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(resp.status).toBe(204);
  return cookieOf(resp);
}

const post = (p: string, cookie: string, body: unknown = {}) =>
  fetch(base + p, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });

async function createRoom(cookie: string) {
  const resp = await post("/createRoom", cookie, { video: "" });
  expect(resp.status).toBe(200);
  return ((await resp.json()) as { name: string }).name;
}

async function joinRoom(roomId: string, cookie: string) {
  const socket = connect(`${base}${roomId}`, {
    transports: ["websocket"],
    query: { clientId: randomUUID(), roomId: roomId.slice(1) },
    auth: { sessionId: randomUUID() + randomUUID() },
    extraHeaders: { Cookie: cookie },
    forceNew: true,
    reconnection: false,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
  return socket;
}

const disconnected = (s: ClientSocket) =>
  new Promise<string>((r) => s.once("disconnect", r));

describe("account settings on the real app", () => {
  it("changing the password drops the other devices' sockets, not this browser's", async () => {
    await start();
    const here = await login("sam", "sam-password");
    const there = await login("sam", "sam-password");
    const roomId = await createRoom(here);
    const mine = await joinRoom(roomId, here);
    const theirs = await joinRoom(roomId, there);
    const gone = disconnected(theirs);
    const resp = await post("/account/password", here, {
      currentPassword: "sam-password",
      newPassword: "brand-new-pw",
    });
    expect(resp.status).toBe(204);
    expect(await gone).toBe("io server disconnect");
    expect(mine.connected).toBe(true);
    // This browser's new cookie works for the room page's routes and a new socket
    const fresh = cookieOf(resp);
    expect(
      (await fetch(base + "/account", { headers: { Cookie: fresh } })).status,
    ).toBe(200);
    expect((await joinRoom(roomId, fresh)).connected).toBe(true);
    await expect(joinRoom(roomId, there)).rejects.toThrow("unauthorized");
  });

  it("signing out other devices drops their sockets", async () => {
    await start();
    const here = await login("admin", "hunter22");
    const there = await login("admin", "hunter22");
    const roomId = await createRoom(here);
    const mine = await joinRoom(roomId, here);
    const theirs = await joinRoom(roomId, there);
    const gone = disconnected(theirs);
    expect((await post("/account/signOutOthers", here)).status).toBe(204);
    expect(await gone).toBe("io server disconnect");
    expect(mine.connected).toBe(true);
  });

  it("logging out ends that session everywhere, not the account's others", async () => {
    await start();
    const here = await login("sam", "sam-password");
    const there = await login("sam", "sam-password");
    const roomId = await createRoom(here);
    const tab = await joinRoom(roomId, here);
    const theirs = await joinRoom(roomId, there);
    const gone = disconnected(tab);
    expect((await post("/logout", here)).status).toBe(204);
    expect(await gone).toBe("io server disconnect");
    // A copy of the cookie is worthless
    await expect(joinRoom(roomId, here)).rejects.toThrow("unauthorized");
    expect(theirs.connected).toBe(true);
  });

  it("a password reset drops every socket of the account", async () => {
    await start();
    const stolen = await login("sam", "sam-password");
    const roomId = await createRoom(stolen);
    const thief = await joinRoom(roomId, stolen);
    const gone = disconnected(thief);
    const { token } = createPasswordReset(ctx!.db, "sam1");
    const resp = await post(`/passwordReset/${token}`, "", {
      password: "brand-new-pw",
    });
    expect(resp.status).toBe(200);
    expect(await gone).toBe("io server disconnect");
  });
});

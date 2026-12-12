// Room passwords end to end over Socket.IO: namespace admission (app.ts wiring via admitRoomSockets), owner-only
// commands, REC:roomAccess, password changes revoking guests, and kicks revoking a guest's grant.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { getRoom, openDatabase, saveRoomData } from "./utils/db.ts";
import { Room } from "./room.ts";
import { createAuth } from "./utils/auth.ts";
import { admitRoomSockets, createRoomAuth } from "./utils/roomAuth.ts";
import {
  GUEST_COOKIE,
  newGuestId,
  signGuestGrants,
} from "./utils/guestToken.ts";
import { SESSION_COOKIE, signSession } from "./utils/session.ts";
import { insertUser } from "./utils/users.ts";

const SECRET = "socket-test-secret";
const ROOM = "/movie-night-room";

async function setup() {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const auth = createAuth({
    db,
    adminUsername: "admin",
    adminPassword: "instance-pw",
    sessionSecret: SECRET,
  });
  const rooms = new Map<string, Room>();
  const roomAuth = createRoomAuth({
    auth,
    guestKey: auth.guestKey,
    getRoom: (id) => {
      const r = rooms.get(id);
      return r
        ? {
            access: r.access,
            title: r.roomSettings.title,
            schedule: r.schedule,
          }
        : undefined;
    },
  });
  // Must run before any room's namespace exists, like in app.ts
  admitRoomSockets(io, roomAuth);
  const room = new Room(io, db, ROOM);
  rooms.set(ROOM, room);

  const ownerCookie = `${SESSION_COOKIE}=${signSession(SECRET, { userId: "owner", epoch: 0 })}`;
  /** A member account and its session cookie */
  const member = (username: string) => {
    const id = "m-" + username;
    insertUser(db, { id, username, passwordHash: "x" });
    return {
      id,
      cookie: `${SESSION_COOKIE}=${signSession(SECRET, { userId: id, epoch: 0 })}`,
    };
  };
  const guestCookie = (guestId = newGuestId(), epoch = room.access.epoch) => ({
    guestId,
    cookie: `${GUEST_COOKIE}=${signGuestGrants(auth.guestKey, [
      { roomId: ROOM, epoch, guestId, expiresAt: Date.now() + 60_000 },
    ])}`,
  });

  const clients: ClientSocket[] = [];
  const open = (cookie?: string, before?: (s: ClientSocket) => void) => {
    const socket = connect(`http://127.0.0.1:${port}${ROOM}`, {
      transports: ["websocket"],
      query: { clientId: randomUUID() },
      auth: { sessionId: randomUUID() + randomUUID() },
      extraHeaders: cookie ? { cookie } : {},
      forceNew: true,
      reconnection: false,
    });
    clients.push(socket);
    before?.(socket);
    return socket;
  };
  /** Resolves with the socket once connected, rejects with the connect_error */
  const join = async (cookie?: string, before?: (s: ClientSocket) => void) => {
    const socket = open(cookie, before);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    return socket;
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  return {
    io,
    db,
    room,
    rooms,
    port,
    ownerCookie,
    member,
    guestCookie,
    join,
    open,
    close,
  };
}

const next = <T = unknown>(socket: ClientSocket, event: string) =>
  new Promise<T>((resolve) => socket.once(event, (v: T) => resolve(v)));
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn();
  }
});

describe("room namespace admission", () => {
  it("admits owners and valid guests, refuses everyone else with 'unauthorized'", async () => {
    const t = await setup();
    cleanups.push(t.close);
    await t.join(t.ownerCookie);
    await t.join(t.guestCookie().cookie);
    await expect(t.join()).rejects.toThrow("unauthorized");
    // A guest grant from another epoch (the password changed since)
    await expect(
      t.join(t.guestCookie(undefined, t.room.access.epoch + 1).cookie),
    ).rejects.toThrow("unauthorized");
    // A guest cookie for another room
    const other = `${GUEST_COOKIE}=${signGuestGrants(
      createAuth({
        db: openDatabase(":memory:"),
        adminUsername: "admin",
        adminPassword: "x",
        sessionSecret: SECRET,
      }).guestKey,
      [
        {
          roomId: "/other-room-x",
          epoch: 0,
          guestId: newGuestId(),
          expiresAt: Date.now() + 60_000,
        },
      ],
    )}`;
    await expect(t.join(other)).rejects.toThrow("unauthorized");
  });

  it("while the room's password is off, guests still need a grant (the join route gives one without a password)", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.room.access.apply({ action: "enable", enabled: false });
    await t.join(t.guestCookie().cookie);
    await expect(t.join()).rejects.toThrow("unauthorized");
  });

  it("the main namespace is for owners only", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const main = (cookie?: string) => {
      const s = connect(`http://127.0.0.1:${t.port}/`, {
        transports: ["websocket"],
        extraHeaders: cookie ? { cookie } : {},
        forceNew: true,
        reconnection: false,
      });
      return new Promise<void>((resolve, reject) => {
        s.once("connect", () => {
          s.disconnect();
          resolve();
        });
        s.once("connect_error", (e) => {
          s.disconnect();
          reject(e);
        });
      });
    };
    await main(t.ownerCookie);
    await expect(main(t.guestCookie().cookie)).rejects.toThrow("unauthorized");
  });
});

describe("REC:roomAccess", () => {
  it("owners get the password, guests only whether it's on", async () => {
    const t = await setup();
    cleanups.push(t.close);
    let ownerInfo: RoomAccessInfo | undefined;
    let guestInfo: RoomAccessInfo | undefined;
    await t.join(t.ownerCookie, (s) =>
      s.on("REC:roomAccess", (v) => (ownerInfo = v)),
    );
    const guest = await t.join(t.guestCookie().cookie, (s) =>
      s.on("REC:roomAccess", (v) => (guestInfo = v)),
    );
    await settle();
    expect(ownerInfo).toEqual({
      enabled: true,
      password: t.room.access.password,
    });
    expect(guestInfo).toEqual({ enabled: true });
    // Nothing a guest receives on connect contains the password
    const seen: string[] = [];
    const spy = await t.join(t.guestCookie().cookie, (s) =>
      s.onAny((event, ...args) => seen.push(JSON.stringify([event, args]))),
    );
    await settle();
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.join("\n")).not.toContain(t.room.access.password);
    guest.disconnect();
    spy.disconnect();
  });
});

describe("owner-only commands", () => {
  it("guests can't change settings, the password, kick or delete chat", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const guest = await t.join(t.guestCookie().cookie);
    const errors: string[] = [];
    guest.on("errorMessage", (m: string) => errors.push(m));
    const before = t.room.access.serialize();

    guest.emit("CMD:chat", "hello");
    await settle();
    guest.emit("CMD:roomSettings", { title: "Guest title" });
    guest.emit("CMD:roomPassword", { action: "enable", enabled: false });
    guest.emit("CMD:roomPassword", { action: "set", password: "guest-pass" });
    guest.emit("CMD:deleteChatMessages", {});
    guest.emit("CMD:kickUser", {
      userToBeKicked: (owner.io.opts.query as { clientId: string }).clientId,
    });
    await settle(150);

    expect(t.room.roomSettings.title).toBe("");
    expect(t.room.access.serialize()).toEqual(before);
    expect(owner.connected).toBe(true);
    expect(JSON.parse(t.room.serialize()).chat).toHaveLength(1);
    expect(errors).toHaveLength(5);
    expect(errors[0]).toMatch(/host/);
  });

  it("guests can still play, pause, seek, chat and change the video", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const guest = await t.join(t.guestCookie().cookie);
    const hosted = next<HostState>(owner, "REC:host");
    guest.emit("CMD:host", "https://example.com/video.mp4");
    expect((await hosted).video).toBe("https://example.com/video.mp4");
    const paused = next(owner, "REC:pause");
    guest.emit("CMD:pause");
    await paused;
    const seeked = next<number>(owner, "REC:seek");
    guest.emit("CMD:seek", 42);
    expect(await seeked).toBe(42);
    const chat = next<ChatMessage>(owner, "REC:chat");
    guest.emit("CMD:chat", "hi from a guest");
    expect((await chat).msg).toBe("hi from a guest");
  });
});

describe("changing the room password", () => {
  it("owners can change it; guests are disconnected and can't reconnect with the old grant", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const { cookie } = t.guestCookie();
    const guest = await t.join(cookie);
    const revoked = next(guest, "REC:accessRevoked");
    const disconnected = next<string>(guest, "disconnect");
    const access = next<RoomAccessInfo>(owner, "REC:roomAccess");
    const chat = next<ChatMessage>(owner, "REC:chat");

    owner.emit("CMD:roomPassword", {
      action: "set",
      password: "nachos-and-more",
    });

    await revoked;
    expect(await disconnected).toBe("io server disconnect");
    expect(await access).toEqual({
      enabled: true,
      password: "nachos-and-more",
    });
    const line = await chat;
    expect(line.cmd).toBe("roomPassword");
    expect(line.msg).toBe("changed");
    expect(JSON.stringify(line)).not.toContain("nachos");
    await expect(t.join(cookie)).rejects.toThrow("unauthorized");
    // Saved right away
    expect(JSON.parse(getRoom(t.db, ROOM)!.data!).access).toMatchObject({
      password: "nachos-and-more",
      enabled: true,
      epoch: 1,
    });
  });

  it("turning it off keeps guests; regenerating gives a readable password", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const guest = await t.join(t.guestCookie().cookie);
    const guestAccess = next<RoomAccessInfo>(guest, "REC:roomAccess");
    const chat = next<ChatMessage>(owner, "REC:chat");
    owner.emit("CMD:roomPassword", { action: "enable", enabled: false });
    expect(await guestAccess).toEqual({ enabled: false });
    expect((await chat).msg).toBe("off");
    expect(guest.connected).toBe(true);

    const ownerAccess = next<RoomAccessInfo>(owner, "REC:roomAccess");
    const kicked = next(guest, "REC:accessRevoked");
    owner.emit("CMD:roomPassword", { action: "regenerate" });
    const info = await ownerAccess;
    expect(info.enabled).toBe(true);
    expect(info.password).toMatch(/^[a-z]+-[a-z]+-\d{2}$/);
    // Turning it back on revokes guests who joined while it was open
    await kicked;
  });

  it("rejects invalid passwords", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const err = next<string>(owner, "errorMessage");
    owner.emit("CMD:roomPassword", { action: "set", password: "ab" });
    expect(await err).toMatch(/4–64/);
  });

  it("says so when changes are over the rate limit", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const errors: string[] = [];
    owner.on("errorMessage", (m: string) => errors.push(m));
    // 20 changes per 10 s per room (shared with the room settings)
    for (let i = 0; i < 20; i++) {
      owner.emit("CMD:roomPassword", { action: "regenerate" });
    }
    await settle(150);
    expect(errors).toEqual([]);
    const epoch = t.room.access.epoch;
    owner.emit("CMD:roomPassword", { action: "regenerate" });
    await settle();
    expect(errors).toEqual([expect.stringMatching(/Too many changes/)]);
    expect(t.room.access.epoch).toBe(epoch);
  });
});

describe("kicking", () => {
  it("kicking a guest revokes their grant", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const owner = await t.join(t.ownerCookie);
    const { cookie, guestId } = t.guestCookie();
    const guest = await t.join(cookie);
    const kicked = next(guest, "kicked");
    const disconnected = next(guest, "disconnect");
    owner.emit("CMD:kickUser", {
      userToBeKicked: (guest.io.opts.query as { clientId: string }).clientId,
    });
    await kicked;
    await disconnected;
    expect(t.room.access.isRevoked(guestId)).toBe(true);
    await expect(t.join(cookie)).rejects.toThrow("unauthorized");
    // Another guest is unaffected
    await t.join(t.guestCookie().cookie);
    // Persisted
    expect(JSON.parse(getRoom(t.db, ROOM)!.data!).access.revoked).toEqual([
      guestId,
    ]);
  });

  it("a guest kicked while the password is off stays out until it's turned on", async () => {
    const t = await setup();
    cleanups.push(t.close);
    t.room.access.apply({ action: "enable", enabled: false });
    const owner = await t.join(t.ownerCookie);
    const { cookie, guestId } = t.guestCookie();
    const guest = await t.join(cookie);
    const other = await t.join(t.guestCookie().cookie);
    const kicked = next(guest, "kicked");
    const disconnected = next(guest, "disconnect");
    owner.emit("CMD:kickUser", {
      userToBeKicked: (guest.io.opts.query as { clientId: string }).clientId,
    });
    await kicked;
    await disconnected;
    expect(t.room.access.isRevoked(guestId)).toBe(true);
    // Reconnecting with the same browser's grant is refused, the other guest stays
    await expect(t.join(cookie)).rejects.toThrow("unauthorized");
    expect(other.connected).toBe(true);
    await t.join(t.guestCookie().cookie);
    // Turning the password on clears the kick list (a new epoch): a fresh grant from the password works again
    const access = next<RoomAccessInfo>(owner, "REC:roomAccess");
    owner.emit("CMD:roomPassword", { action: "enable", enabled: true });
    await access;
    expect(t.room.access.isRevoked(guestId)).toBe(false);
    await t.join(t.guestCookie(guestId).cookie);
  });

  it("kicking an owner just disconnects them", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join(t.ownerCookie);
    const b = await t.join(t.ownerCookie);
    const kicked = next(b, "kicked");
    a.emit("CMD:kickUser", {
      userToBeKicked: (b.io.opts.query as { clientId: string }).clientId,
    });
    await kicked;
    await t.join(t.ownerCookie);
  });
});

const idOf = (s: ClientSocket) =>
  (s.io.opts.query as { clientId: string }).clientId;

/** Records the latest value of an event */
function latest<T>(socket: ClientSocket, event: string) {
  const box: { value?: T } = {};
  socket.on(event, (v: T) => (box.value = v));
  return box;
}

describe("hosts and room controls", () => {
  afterEach(() => {
    Room.hostPolicy = null;
  });

  it("only the host and the platform owner get room controls and the password", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const sam = t.member("sam");
    const kim = t.member("kim");
    t.room.hostUserId = sam.id;
    const seen = new Map<
      string,
      { host?: RoomHostInfo; access?: RoomAccessInfo }
    >();
    const watch = (name: string) => (s: ClientSocket) => {
      seen.set(name, {});
      s.on("REC:roomHost", (v: RoomHostInfo) => (seen.get(name)!.host = v));
      s.on(
        "REC:roomAccess",
        (v: RoomAccessInfo) => (seen.get(name)!.access = v),
      );
    };
    const host = await t.join(sam.cookie, watch("host"));
    const member = await t.join(kim.cookie, watch("member"));
    const owner = await t.join(t.ownerCookie, watch("owner"));
    const guest = await t.join(t.guestCookie().cookie, watch("guest"));
    await settle();
    const pw = t.room.access.password;
    expect(seen.get("host")).toEqual({
      host: { isHost: true, canControl: true },
      access: { enabled: true, password: pw },
    });
    expect(seen.get("owner")).toEqual({
      host: { isHost: false, canControl: true },
      access: { enabled: true, password: pw },
    });
    for (const who of ["member", "guest"]) {
      expect(seen.get(who)).toEqual({
        host: { isHost: false, canControl: false },
        access: { enabled: true },
      });
    }

    // The roster marks accounts and the host
    const rosterNext = next<User[]>(guest, "roster");
    await t.join(t.guestCookie().cookie);
    const users = await rosterNext;
    const byId = new Map(users.map((u) => [u.id, u]));
    expect(byId.get(idOf(host))).toMatchObject({
      isAccount: true,
      isHost: true,
    });
    expect(byId.get(idOf(member))).toMatchObject({
      isAccount: true,
      isHost: false,
    });
    expect(byId.get(idOf(owner))).toMatchObject({
      isAccount: true,
      isHost: false,
    });
    expect(byId.get(idOf(guest))).toMatchObject({
      isAccount: false,
      isHost: false,
    });

    // A member who isn't the host is refused like a guest
    const errors: string[] = [];
    member.on("errorMessage", (m: string) => errors.push(m));
    member.emit("CMD:roomSettings", { title: "Mine now" });
    member.emit("CMD:roomPassword", { action: "regenerate" });
    member.emit("CMD:kickUser", { userToBeKicked: idOf(guest) });
    member.emit("CMD:deleteRoom");
    member.emit("CMD:transferHost", { clientId: idOf(member) });
    await settle();
    expect(errors).toEqual(Array(5).fill("Only the room's host can do that."));
    expect(t.room.roomSettings.title).toBe("");
    expect(t.room.access.password).toBe(pw);
    expect(t.room.hostUserId).toBe(sam.id);

    // The host and the platform owner can
    const settings = next<RoomSettings>(member, "REC:roomSettings");
    host.emit("CMD:roomSettings", { title: "Sam's room" });
    expect((await settings).title).toBe("Sam's room");
    const again = next<RoomSettings>(member, "REC:roomSettings");
    owner.emit("CMD:roomSettings", { title: "Owner's room" });
    expect((await again).title).toBe("Owner's room");
  });

  it("a new password disconnects anonymous guests but not accounts", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const kim = t.member("kim");
    const owner = await t.join(t.ownerCookie);
    const member = await t.join(kim.cookie);
    const guest = await t.join(t.guestCookie().cookie);
    const revoked = next(guest, "REC:accessRevoked");
    owner.emit("CMD:roomPassword", { action: "regenerate" });
    await revoked;
    await settle();
    expect(member.connected).toBe(true);
  });

  it("kicking a member keeps them out of this room (every tab) until the password changes", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const kim = t.member("kim");
    const owner = await t.join(t.ownerCookie);
    const tab1 = await t.join(kim.cookie);
    const tab2 = await t.join(kim.cookie);
    const kicked = [next(tab1, "kicked"), next(tab2, "kicked")];
    owner.emit("CMD:kickUser", { userToBeKicked: idOf(tab1) });
    await Promise.all(kicked);
    expect(t.room.access.isUserRevoked(kim.id)).toBe(true);
    await expect(t.join(kim.cookie)).rejects.toThrow("kicked");
    // Persisted
    expect(JSON.parse(getRoom(t.db, ROOM)!.data!).access.revoked).toEqual([
      "user:" + kim.id,
    ]);
    const access = next<RoomAccessInfo>(owner, "REC:roomAccess");
    owner.emit("CMD:roomPassword", { action: "regenerate" });
    await access;
    await t.join(kim.cookie);
  });

  it("the host can hand the room to a signed-in person, who then gets the controls and the password", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const sam = t.member("sam");
    const kim = t.member("kim");
    t.room.hostUserId = sam.id;
    const host = await t.join(sam.cookie);
    const target = await t.join(kim.cookie);
    const guest = await t.join(t.guestCookie().cookie);
    const errors: string[] = [];
    host.on("errorMessage", (m: string) => errors.push(m));

    // Only signed-in people who are in the room
    host.emit("CMD:transferHost", { clientId: idOf(guest) });
    host.emit("CMD:transferHost", { clientId: randomUUID() });
    host.emit("CMD:transferHost", { clientId: idOf(host) });
    host.emit("CMD:transferHost", null);
    host.emit("CMD:transferHost", { clientId: 5 });
    // Room.hostPolicy (app.ts: disabled accounts, the room limit)
    Room.hostPolicy = (userId) =>
      userId === kim.id
        ? "They already host 3 rooms, the most a member can."
        : null;
    host.emit("CMD:transferHost", { clientId: idOf(target) });
    await settle();
    expect(errors).toEqual([
      "Only someone who is signed in and in the room can become the host.",
      "Only someone who is signed in and in the room can become the host.",
      "They're already the host.",
      "They already host 3 rooms, the most a member can.",
    ]);
    expect(t.room.hostUserId).toBe(sam.id);
    Room.hostPolicy = null;

    const oldHost = latest<RoomHostInfo>(host, "REC:roomHost");
    const oldAccess = latest<RoomAccessInfo>(host, "REC:roomAccess");
    const newHost = next<RoomHostInfo>(target, "REC:roomHost");
    const newAccess = next<RoomAccessInfo>(target, "REC:roomAccess");
    const chat = next<ChatMessage>(guest, "REC:chat");
    host.emit("CMD:transferHost", { clientId: idOf(target) });
    expect(await newHost).toEqual({ isHost: true, canControl: true });
    expect(await newAccess).toEqual({
      enabled: true,
      password: t.room.access.password,
    });
    expect(await chat).toMatchObject({
      id: idOf(host),
      cmd: "hostTransfer",
      msg: idOf(target),
    });
    await settle();
    expect(oldHost.value).toEqual({ isHost: false, canControl: false });
    expect(oldAccess.value).toEqual({ enabled: true });
    expect(t.room.hostUserId).toBe(kim.id);
    // Saved with the room and in the rooms.hostUserId column
    const row = getRoom(t.db, ROOM)!;
    expect(row.hostUserId).toBe(kim.id);
    expect(JSON.parse(row.data!).hostUserId).toBe(kim.id);

    // The old host lost the controls; the platform owner can still move it
    host.emit("CMD:transferHost", { clientId: idOf(host) });
    await settle();
    expect(t.room.hostUserId).toBe(kim.id);
    const owner = await t.join(t.ownerCookie);
    const moved = next<ChatMessage>(guest, "REC:chat");
    owner.emit("CMD:transferHost", { clientId: idOf(host) });
    expect((await moved).cmd).toBe("hostTransfer");
    expect(t.room.hostUserId).toBe(sam.id);
  });
});

describe("persistence", () => {
  it("rooms from before accounts belong to the platform owner; hosts are saved", async () => {
    const t = await setup();
    cleanups.push(t.close);
    saveRoomData(t.db, "/older-room", JSON.stringify({ video: "" }), 1);
    const legacy = new Room(
      t.io,
      t.db,
      "/older-room",
      getRoom(t.db, "/older-room")!.data,
    );
    try {
      expect(legacy.hostUserId).toBe("owner");
      legacy.hostUserId = "m-sam";
      legacy.saveRoom();
      expect(getRoom(t.db, "/older-room")!.hostUserId).toBe("m-sam");
      const reloaded = new Room(
        t.io,
        t.db,
        "/older-room-2",
        getRoom(t.db, "/older-room")!.data,
      );
      expect(reloaded.hostUserId).toBe("m-sam");
      reloaded.destroy();
      // A null host is saved as the platform owner's
      legacy.hostUserId = null;
      legacy.saveRoom();
      expect(getRoom(t.db, "/older-room")!.hostUserId).toBe("owner");
    } finally {
      legacy.destroy();
    }
  });

  it("rooms from before room passwords get one generated and saved on load", async () => {
    const t = await setup();
    cleanups.push(t.close);
    saveRoomData(
      t.db,
      "/old-room-x",
      JSON.stringify({ video: "", chat: [] }),
      1,
    );
    const legacy = new Room(
      t.io,
      t.db,
      "/old-room-x",
      getRoom(t.db, "/old-room-x")!.data,
    );
    try {
      expect(legacy.access.enabled).toBe(true);
      expect(legacy.access.password).toMatch(/^[a-z]+-[a-z]+-\d{2}$/);
      const stored = JSON.parse(getRoom(t.db, "/old-room-x")!.data!).access;
      expect(stored.password).toBe(legacy.access.password);
      // Reloading keeps the same password
      const again = new Room(
        t.io,
        t.db,
        "/old-room-y",
        getRoom(t.db, "/old-room-x")!.data,
      );
      expect(again.access.password).toBe(legacy.access.password);
      again.destroy();
    } finally {
      legacy.destroy();
    }
  });
});

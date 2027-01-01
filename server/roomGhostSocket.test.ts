// Ghost spectate over Socket.IO (ghost.ts): a platform owner in a room they don't host is invisible and read-only.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";

const ROOM = "/ghost-room";
const VIDEO = "https://example.com/v.mp4";

type Who = {
  clientId: string;
  sessionId: string;
  /** "platform" = the platform owner (user "admin"); "member" = signed-in user "member1" (the host by default); "guest" */
  kind: "platform" | "member" | "guest";
  visible?: boolean;
};

async function setup(opts: { hostUserId?: string | null } = {}) {
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  // What admitRoomSockets sets from the session (see utils/roomAuth.ts)
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      const kind = s.handshake.query.kind;
      s.data.platformOwner = kind === "platform";
      s.data.userId =
        kind === "platform" ? "admin" : kind === "member" ? "member1" : null;
      s.data.guestId = kind === "guest" ? "g-" + randomUUID() : null;
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, ROOM);
  room.hostUserId = opts.hostUserId === undefined ? "member1" : opts.hostUserId;
  const clients: ClientSocket[] = [];
  const person = (kind: Who["kind"] = "member", visible = false): Who => ({
    clientId: randomUUID(),
    sessionId: randomUUID() + randomUUID(),
    kind,
    visible,
  });
  const join = async (who: Who = person()) => {
    const socket = connect(`http://127.0.0.1:${port}${ROOM}`, {
      transports: ["websocket"],
      query: {
        clientId: who.clientId,
        kind: who.kind,
        ...(who.visible ? { visible: "1" } : {}),
      },
      auth: { sessionId: who.sessionId },
      forceNew: true,
      reconnection: false,
    });
    clients.push(socket);
    const events: { event: string; args: unknown[] }[] = [];
    socket.onAny((event: string, ...args: unknown[]) =>
      events.push({ event, args }),
    );
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    const got = (event: string) =>
      events.filter((e) => e.event === event).map((e) => e.args);
    const lastOf = (event: string) => got(event).at(-1)?.[0];
    return { socket, who, events, got, lastOf, id: who.clientId };
  };
  const close = async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
  };
  return { room, io, join, person, close };
}

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const session = () => randomUUID().replace(/-/g, "").slice(0, 16);

describe("ghost spectate", () => {
  const cleanups: (() => Promise<void>)[] = [];
  beforeEach(() => {
    Room.ghostSpectate = true;
  });
  afterEach(async () => {
    Room.ghostSpectate = false;
    vi.restoreAllMocks();
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("is invisible: not in the roster, names, positions or call state, and the others hear nothing", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join();
    a.socket.emit("CMD:name", "Alex");
    t.room.video = VIDEO;
    await settle();
    const before = a.events.length;

    const g = await t.join(t.person("platform"));
    await settle();
    // Only the ghost knows
    expect(g.lastOf("REC:ghost")).toEqual({ active: true });
    expect(a.got("REC:ghost")).toEqual([]);
    // The ghost still gets the room's state to sync to, but never the call
    expect(g.lastOf("REC:host")).toMatchObject({ video: VIDEO });
    expect(g.got("REC:callState")).toEqual([]);
    expect(t.room.roster.map((u) => u.id)).toEqual([a.id]);
    // The 1 s tsMap broadcast reaches the ghost, without its position
    g.socket.emit("CMD:ts", 42);
    a.socket.emit("CMD:ts", 5);
    await settle(1100);
    expect(g.lastOf("REC:tsMap")).toEqual({ [a.id]: expect.any(Number) });
    expect(t.room.videoTS).toBe(5);

    // Nothing the visible person received mentions the ghost (only the periodic tsMap arrived)
    g.socket.disconnect();
    await settle();
    const after = a.events.slice(before);
    expect(after.every((e) => e.event === "REC:tsMap")).toBe(true);
    expect(JSON.stringify(after)).not.toContain(g.id);
  });

  it("ignores every command that changes the room or that others could see", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join();
    t.room.video = VIDEO;
    t.room.playlist = [
      { name: "x", channel: "", duration: 0, url: "https://e.com/1.mp4" },
      { name: "y", channel: "", duration: 0, url: "https://e.com/2.mp4" },
    ] as PlaylistVideo[];
    a.socket.emit("CMD:chat", "hello");
    await settle();
    const snapshot = t.room.serialize();
    const before = a.events.length;

    const g = await t.join(t.person("platform"));
    const s = g.socket;
    const chatMsg = JSON.parse(snapshot).chat[0];
    const reaction = {
      value: "👍",
      msgId: chatMsg.id,
      msgTimestamp: chatMsg.timestamp,
    };
    s.emit("CMD:name", "Spy");
    s.emit("CMD:picture", "https://e.com/p.png");
    s.emit("CMD:host", "https://e.com/other.mp4");
    s.emit("CMD:play");
    s.emit("CMD:pause");
    s.emit("CMD:seek", 99);
    s.emit("CMD:playbackRate", 2);
    s.emit("CMD:loop", true);
    s.emit("CMD:ts", 500);
    s.emit("CMD:duration", 1000);
    s.emit("CMD:chat", "boo");
    s.emit("CMD:chatV2", { msg: "boo" });
    s.emit("CMD:addReaction", reaction);
    s.emit("CMD:joinScreenShare", { file: false });
    s.emit("CMD:subtitle", "https://e.com/s.vtt");
    s.emit("CMD:subtitleOffset", 3);
    s.emit("CMD:subtitleTiming", { offset: 2, scale: 1.04 });
    s.emit("CMD:subtitleSync", { action: "claim", video: VIDEO, key: "k" });
    s.emit("CMD:playlistNext", VIDEO);
    s.emit("CMD:playlistAdd", "https://e.com/3.mp4");
    s.emit("CMD:playlistPlay", { index: 0, url: "https://e.com/1.mp4" });
    s.emit("CMD:playlistMove", { index: 0, toIndex: 1 });
    s.emit("CMD:playlistDelete", 0);
    s.emit("CMD:videoMeta", { url: VIDEO, meta: null });
    s.emit("CMD:playbackIssue", { reason: "nope" });
    s.emit("CMD:roomSettings", { title: "Mine" });
    s.emit("CMD:roomPassword", { action: "regenerate" });
    s.emit("CMD:kickUser", { userToBeKicked: a.id });
    s.emit("CMD:deleteChatMessages", {});
    s.emit("CMD:nextEpisode", { action: "cancel" });
    s.emit("CMD:readyState", { ready: false, buffering: true, time: 1 });
    s.emit("CMD:readyCheckSkip");
    s.emit("signalSS", { to: a.id, msg: {} });
    s.emit("CMD:callModerate", { action: "mute", clientId: a.id });
    s.emit("CMD:somethingNew", { anything: true });
    s.emit("CMD:deleteRoom");
    await settle(200);

    expect(t.room.serialize()).toBe(snapshot);
    expect(t.room.roomSettings.title).toBe("");
    expect(a.socket.connected).toBe(true);
    const after = a.events.slice(before);
    expect(after.every((e) => e.event === "REC:tsMap")).toBe(true);
    expect(g.got("errorMessage")).toEqual([]);
  });

  it("answers CMD:askHost", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const g = await t.join(t.person("platform"));
    t.room.video = VIDEO;
    g.socket.emit("CMD:askHost");
    await settle();
    expect(g.lastOf("REC:host")).toMatchObject({ video: VIDEO });
  });

  it("can't be made host and doesn't count as the host being present", async () => {
    const t = await setup({ hostUserId: "admin" });
    cleanups.push(t.close);
    // In a room the platform owner hosts they're visible, so use a member-hosted one and look from the host's side
    t.room.hostUserId = "member1";
    const host = await t.join(t.person("member"));
    const g = await t.join(t.person("platform"));
    await settle();
    host.socket.emit("CMD:transferHost", { clientId: g.id });
    await settle();
    expect(t.room.hostUserId).toBe("member1");
    expect(host.lastOf("errorMessage")).toMatch(/signed in and in the room/);
    // The roster only has the host, marked as the host
    expect(host.lastOf("roster")).toEqual([
      expect.objectContaining({ id: host.id, isHost: true }),
    ]);
    // The ghost's own transferHost is dropped (read-only)
    g.socket.emit("CMD:transferHost", { clientId: host.id });
    await settle();
    expect(g.got("errorMessage")).toEqual([]);
  });

  it("can't join the call or see it, and gets no call signals", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    const g = await t.join(t.person("platform"));
    g.socket.emit("CMD:call", {
      action: "join",
      session: session(),
      muted: true,
    });
    a.socket.emit("CMD:call", {
      action: "join",
      session: session(),
      muted: true,
    });
    b.socket.emit("CMD:call", {
      action: "join",
      session: session(),
      muted: true,
    });
    await settle();
    expect(
      (a.lastOf("REC:callState") as CallState).members.map((m) => m.clientId),
    ).toEqual([a.id, b.id]);
    // A signal addressed to the ghost goes nowhere
    a.socket.emit("CMD:callSignal", {
      to: g.id,
      toSession: session(),
      description: { type: "offer", sdp: "v=0" },
    });
    a.socket.emit("CMD:call", { action: "state", muted: false });
    await settle();
    expect(g.got("REC:callState")).toEqual([]);
    expect(g.got("REC:callSignal")).toEqual([]);
  });

  it("never touches a visible session of the same person, and can't be kicked", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const me = t.person("platform", true);
    const visible = await t.join(me);
    // The same browser (clientId and session) as a ghost in another tab
    const g = await t.join({ ...me, visible: false });
    await settle();
    expect(visible.socket.connected).toBe(true);
    expect(t.room.roster.map((u) => u.id)).toEqual([me.clientId]);
    // A visible reconnect takes over the visible socket only
    const visible2 = await t.join(me);
    await settle();
    expect(visible.socket.connected).toBe(false);
    expect(visible2.socket.connected).toBe(true);
    expect(g.socket.connected).toBe(true);

    // Kicking that clientId removes the visible session, never the ghost
    const host = await t.join();
    host.socket.emit("CMD:kickUser", { userToBeKicked: me.clientId });
    await settle();
    expect(visible2.socket.connected).toBe(false);
    expect(g.socket.connected).toBe(true);

    // A ghost from another browser with a clientId someone already claimed is still admitted, and claims nothing
    const other = await t.join();
    const g2 = await t.join({
      ...t.person("platform"),
      clientId: other.id,
    });
    await settle();
    expect(g2.socket.connected).toBe(true);
    expect(other.socket.connected).toBe(true);
    // Leaving doesn't take the visible person with the same clientId out of the room
    g2.socket.disconnect();
    await settle();
    expect(t.room.roster.map((u) => u.id)).toContain(other.id);
  });

  it("doesn't start or join a ready check", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const a = await t.join();
    t.room.video = VIDEO;
    t.room.paused = false;
    await settle();
    const checks = a.got("REC:readyCheck").length;
    await t.join(t.person("platform"));
    await settle(200);
    expect(t.room.paused).toBe(false);
    expect(a.got("REC:readyCheck").length).toBe(checks);
    expect(a.got("REC:pause")).toEqual([]);
  });

  it("logs nothing for a ghost's connection", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const g = await t.join(t.person("platform"));
    g.socket.emit("CMD:play");
    g.socket.emit("CMD:chatV2", null);
    g.socket.disconnect();
    await settle();
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("joins visibly when asked, in the platform owner's own rooms, for others, and when disabled", async () => {
    const t = await setup({ hostUserId: "admin" });
    cleanups.push(t.close);
    const own = await t.join(t.person("platform"));
    expect(own.got("REC:ghost")).toEqual([]);
    t.room.hostUserId = "member1";
    const asked = await t.join(t.person("platform", true));
    const member = await t.join(t.person("member"));
    const guest = await t.join(t.person("guest"));
    Room.ghostSpectate = false;
    const disabled = await t.join(t.person("platform"));
    await settle();
    for (const c of [asked, member, guest, disabled]) {
      expect(c.got("REC:ghost")).toEqual([]);
    }
    expect(t.room.roster.map((u) => u.id).sort()).toEqual(
      [own.id, asked.id, member.id, guest.id, disabled.id].sort(),
    );
  });

  it("disconnects ghosts left in a room that's unloaded", async () => {
    const t = await setup();
    cleanups.push(t.close);
    const g = await t.join(t.person("platform"));
    const gone = new Promise((r) => g.socket.once("disconnect", r));
    t.room.destroy();
    await gone;
  });
});

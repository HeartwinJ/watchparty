// SponsorBlock in a room: segments are looked up on host changes (YouTube only, while a category is on), the first
// report skips everyone, undo goes back and never skips that segment again.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";
import type { SponsorBlockService } from "./sponsorBlock.ts";

const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const YT2 = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const SEGMENTS: SponsorSegment[] = [
  { uuid: "s1", category: "sponsor", start: 10, end: 40 },
  { uuid: "o1", category: "outro", start: 200, end: 230 },
];

async function setup(service: SponsorBlockService | null) {
  Room.sponsorBlock = service;
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  io.on("new_namespace", (nsp) =>
    nsp.use((s, next) => {
      s.data.platformOwner = true;
      next();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, "/sb-room");
  const clients: ClientSocket[] = [];
  const join = async () => {
    const socket = connect(`http://127.0.0.1:${port}/sb-room`, {
      transports: ["websocket"],
      query: { clientId: randomUUID() },
      auth: { sessionId: randomUUID() + randomUUID() },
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
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
    Room.sponsorBlock = null;
  };
  return { room, join, close };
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
const record = <T>(socket: ClientSocket, event: string) => {
  const got: T[] = [];
  socket.on(event, (v: T) => got.push(v));
  return got;
};

describe("Room SponsorBlock", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) {
      await fn();
    }
  });

  it("looks up a YouTube video's segments and sends them, also on connect", async () => {
    const segments = vi.fn(async () => SEGMENTS);
    const t = await setup({ segments });
    cleanups.push(t.close);
    const a = await t.join();
    const got = next<SponsorSegmentsInfo | null>(
      a,
      "REC:sponsorSegments",
      (v) => Boolean(v),
    );
    a.emit("CMD:host", YT);
    expect(await got).toEqual({ video: YT, segments: SEGMENTS, unskipped: [] });
    expect(segments).toHaveBeenCalledWith("dQw4w9WgXcQ");
    const b = await t.join();
    // b got it on connect (the listener is added after connect, so ask the room)
    expect(t.room["sponsor"].snapshot()?.segments).toEqual(SEGMENTS);
    b.disconnect();
  });

  it("doesn't look up other videos, or while every category is off", async () => {
    const segments = vi.fn(async () => SEGMENTS);
    const t = await setup({ segments });
    cleanups.push(t.close);
    const a = await t.join();
    a.emit("CMD:host", "https://example.com/video.mp4");
    await settle();
    t.room.roomSettings = { ...t.room.roomSettings, sponsorBlock: [] };
    a.emit("CMD:host", YT);
    await settle();
    expect(segments).not.toHaveBeenCalled();
    // Turning it on looks the current video up
    const got = next<SponsorSegmentsInfo | null>(
      a,
      "REC:sponsorSegments",
      (v) => Boolean(v),
    );
    a.emit("CMD:roomSettings", { sponsorBlock: ["sponsor"] });
    expect((await got)?.video).toBe(YT);
  });

  it("drops segments that arrive after the room moved on, and survives lookup failures", async () => {
    let release: (v: SponsorSegment[]) => void = () => {};
    const segments = vi
      .fn<SponsorBlockService["segments"]>()
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockImplementationOnce(async () => {
        throw new Error("sponsorblock: http 500");
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = await setup({ segments });
    cleanups.push(t.close);
    const a = await t.join();
    const got = record<SponsorSegmentsInfo | null>(a, "REC:sponsorSegments");
    a.emit("CMD:host", YT);
    await settle();
    a.emit("CMD:host", YT2);
    await settle();
    release(SEGMENTS);
    await settle();
    expect(got.filter(Boolean)).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("skips everyone once per segment, only enabled categories", async () => {
    const t = await setup({ segments: async () => SEGMENTS });
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    const loaded = next(a, "REC:sponsorSegments", Boolean);
    a.emit("CMD:host", YT);
    await loaded;
    const seeks = record<number>(b, "REC:seek");
    const skips = record<SponsorSkipInfo | null>(b, "REC:sponsorSkip");
    a.emit("CMD:sponsorSkip", { uuid: "s1" });
    b.emit("CMD:sponsorSkip", { uuid: "s1" });
    a.emit("CMD:sponsorSkip", { uuid: "o1" }); // outro isn't on by default
    a.emit("CMD:sponsorSkip", { uuid: "zz" });
    a.emit("CMD:sponsorSkip", "junk");
    await settle();
    expect(seeks).toEqual([40]);
    expect(skips).toEqual([
      { uuid: "s1", category: "sponsor", start: 10, end: 40 },
    ]);
    expect(t.room.videoTS).toBe(40);
  });

  it("undo seeks everyone back and never skips that segment again", async () => {
    const t = await setup({ segments: async () => SEGMENTS });
    cleanups.push(t.close);
    const a = await t.join();
    const b = await t.join();
    const loaded = next(a, "REC:sponsorSegments", Boolean);
    a.emit("CMD:host", YT);
    await loaded;
    a.emit("CMD:sponsorSkip", { uuid: "s1" });
    await settle();
    const aSeeks = record<number>(a, "REC:seek");
    const bSeeks = record<number>(b, "REC:seek");
    const skips = record<SponsorSkipInfo | null>(b, "REC:sponsorSkip");
    const snap = next<SponsorSegmentsInfo | null>(b, "REC:sponsorSegments");
    b.emit("CMD:sponsorSkip", { action: "undo", uuid: "s1" });
    expect((await snap)?.unskipped).toEqual(["s1"]);
    await settle();
    expect(aSeeks).toEqual([10]);
    expect(bSeeks).toEqual([10]);
    expect(skips).toEqual([null]);
    expect(t.room.videoTS).toBe(10);
    await new Promise((r) => setTimeout(r, 1100));
    a.emit("CMD:sponsorSkip", { uuid: "s1" });
    b.emit("CMD:sponsorSkip", { action: "undo", uuid: "nope" });
    await settle();
    expect(aSeeks).toEqual([10]);
  });

  it("does nothing without a service", async () => {
    const t = await setup(null);
    cleanups.push(t.close);
    const a = await t.join();
    const got = record(a, "REC:sponsorSegments");
    a.emit("CMD:host", YT);
    a.emit("CMD:sponsorSkip", { uuid: "s1" });
    await settle();
    expect(got.filter(Boolean)).toEqual([]);
  });
});

// CMD:episodePlay (the episode list) over a real socket, with a fake resolver.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Server } from "socket.io";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { openDatabase } from "./utils/db.ts";
import { Room } from "./room.ts";
import { EPISODE_PLAY_LIMIT, parseEpisodePlay } from "./room/episodes.ts";
import { QUEUE_MAX } from "./room/queue.ts";
import type { EpisodeResolver, EpisodeResult } from "./addons/nextEpisode.ts";

const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000001:1:2",
  imdbId: "tt0000001",
  season: 1,
  episode: 2,
  title: "Example Show",
  episodeTitle: "Second",
  poster: "https://images.example/p.jpg",
  bingeGroup: "grp",
};
const STREAM = "https://aio.example.com/playback/two.mkv#wp-name=Example";
const urlOf = (id: string) => `https://aio.example.com/playback/${id}.mkv`;
const found = (id: string): EpisodeResult => ({
  kind: "found",
  meta: { ...meta, id, episode: Number(id.split(":")[2]) },
  name: `Example Show · ${id}`,
  url: urlOf(id),
});
const E4 = "tt0000001:1:4";
const E5 = "tt0000001:1:5";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn();
  }
});

async function watching(resolver: EpisodeResolver | null) {
  Room.episodeResolver = resolver;
  const server = http.createServer();
  const io = new Server(server, { transports: ["websocket"] });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const db = openDatabase(":memory:");
  const room = new Room(io, db, "/episodes-room");
  const clients: ClientSocket[] = [];
  const join = async () => {
    const socket = connect(`http://127.0.0.1:${port}/episodes-room`, {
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
  cleanups.push(async () => {
    clients.forEach((c) => c.disconnect());
    room.destroy();
    io.close();
    db.close();
    await new Promise((r) => server.close(r));
    Room.episodeResolver = null;
  });
  const a = await join();
  const b = await join();
  room.cmdHost(null, STREAM, meta);
  return { room, a, b };
}

const answer = (socket: ClientSocket) =>
  new Promise<EpisodePlayResult>((r) => socket.once("REC:episodePlay", r));

/** A resolver whose lookups finish when the test says so */
function deferred() {
  const waiting = new Map<string, (r: EpisodeResult) => void>();
  const resolver: EpisodeResolver = (_c, id) =>
    new Promise((r) => waiting.set(id, r));
  return {
    resolver,
    started: (id: string) =>
      vi.waitFor(() => expect(waiting.has(id)).toBe(true)),
    finish: (id: string) => waiting.get(id)!(found(id)),
  };
}

describe("parseEpisodePlay", () => {
  it("accepts an id with a mode and nothing else", () => {
    expect(parseEpisodePlay({ id: E4, mode: "play", x: 1 })).toEqual({
      id: E4,
      mode: "play",
    });
    for (const bad of [
      null,
      undefined,
      "x",
      { id: 4, mode: "play" },
      { id: E4 },
      { id: E4, mode: "loop" },
      { id: "t".repeat(65), mode: "queue" },
    ]) {
      expect(parseEpisodePlay(bad)).toBeNull();
    }
  });
});

describe("CMD:episodePlay", () => {
  it("plays the episode for the room; the answer has no URL and goes only to who asked", async () => {
    const resolver = vi.fn<EpisodeResolver>(async (_c, id) => found(id));
    const t = await watching(resolver);
    const other = vi.fn();
    t.b.on("REC:episodePlay", other);
    const hosted = new Promise((r) => t.b.once("REC:host", r));
    const done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    expect(await done).toEqual({ id: E4, mode: "play", status: "done" });
    await hosted;
    expect(resolver).toHaveBeenCalledWith(meta, E4);
    expect(t.room.video).toBe(urlOf(E4));
    expect(t.room.videoMeta?.id).toBe(E4);
    expect(other).not.toHaveBeenCalled();
  });

  it("queues the episode with its name, poster and metadata", async () => {
    const t = await watching(async (_c, id) => found(id));
    const done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "queue" });
    expect((await done).status).toBe("done");
    expect(t.room.video).toBe(STREAM);
    expect(t.room.playlist).toMatchObject([
      {
        url: urlOf(E4),
        name: `Example Show · ${E4}`,
        img: meta.poster,
        meta: { id: E4 },
      },
    ]);
  });

  it("says when the queue is full", async () => {
    const t = await watching(async (_c, id) => found(id));
    t.room.playlist = Array.from({ length: QUEUE_MAX }, (_, i) => ({
      name: `${i}`,
      url: `https://example.com/${i}.mp4`,
      channel: "",
      duration: 0,
      type: "file",
    }));
    const done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "queue" });
    expect(await done).toMatchObject({ reason: "queue_full" });
    expect(t.room.playlist).toHaveLength(QUEUE_MAX);
  });

  it("passes on why there's no stream, and keeps the video", async () => {
    const t = await watching(async () => ({
      kind: "failed",
      reason: "no_stream",
    }));
    const done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    expect(await done).toMatchObject({ status: "failed", reason: "no_stream" });
    expect(t.room.video).toBe(STREAM);
  });

  it("is unavailable without AIOStreams or without a show", async () => {
    const t = await watching(null);
    let done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    expect(await done).toMatchObject({ reason: "unavailable" });
    const resolver = vi.fn<EpisodeResolver>(async (_c, id) => found(id));
    Room.episodeResolver = resolver;
    t.room.videoMeta = null;
    done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    expect(await done).toMatchObject({ reason: "unavailable" });
    expect(resolver).not.toHaveBeenCalled();
  });

  it("the latest choice wins, whichever lookup finishes first", async () => {
    const d = deferred();
    const t = await watching(d.resolver);
    const first = answer(t.a);
    const second = answer(t.b);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    await d.started(E4);
    t.b.emit("CMD:episodePlay", { id: E5, mode: "play" });
    await d.started(E5);
    d.finish(E4);
    expect(await first).toMatchObject({ reason: "changed" });
    expect(t.room.video).toBe(STREAM);
    d.finish(E5);
    expect((await second).status).toBe("done");
    expect(t.room.video).toBe(urlOf(E5));
  });

  it("doesn't replace a video chosen during the lookup", async () => {
    const d = deferred();
    const t = await watching(d.resolver);
    const done = answer(t.a);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    await d.started(E4);
    t.room.cmdHost(null, "https://example.com/other.mp4");
    d.finish(E4);
    expect(await done).toMatchObject({ reason: "changed" });
    expect(t.room.video).toBe("https://example.com/other.mp4");
  });

  it("does nothing once the person has left", async () => {
    const d = deferred();
    const t = await watching(d.resolver);
    t.a.emit("CMD:episodePlay", { id: E4, mode: "play" });
    await d.started(E4);
    t.a.disconnect();
    await vi.waitFor(() =>
      expect(t.room.io.of(t.room.roomId).sockets.size).toBe(1),
    );
    d.finish(E4);
    await new Promise((r) => setImmediate(r));
    expect(t.room.video).toBe(STREAM);
  });

  it("ignores malformed commands and limits lookups per socket", async () => {
    const resolver = vi.fn<EpisodeResolver>(async () => ({
      kind: "failed",
      reason: "not_found",
    }));
    const t = await watching(resolver);
    const answers: EpisodePlayResult[] = [];
    t.a.on("REC:episodePlay", (r) => answers.push(r));
    t.a.emit("CMD:episodePlay", { id: 1 });
    for (let i = 0; i <= EPISODE_PLAY_LIMIT.max; i++) {
      t.a.emit("CMD:episodePlay", { id: E4, mode: "queue" });
    }
    await vi.waitFor(() =>
      expect(answers).toHaveLength(EPISODE_PLAY_LIMIT.max + 1),
    );
    expect(resolver).toHaveBeenCalledTimes(EPISODE_PLAY_LIMIT.max);
    expect(
      answers.filter((a) => "reason" in a && a.reason === "busy"),
    ).toHaveLength(1);
  });
});

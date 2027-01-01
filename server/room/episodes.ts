// The episode list over the player: CMD:episodePlay plays any episode of the current show for the room, or queues it.
// The server picks the stream like the next-episode card does (addons/nextEpisode.ts), so no URL reaches the list.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { playlistAdd, queueIsFull } from "./queue.ts";
import type { SocketHandlers } from "./types.ts";

/** Per socket: every command may be a stream lookup at AIOStreams */
export const EPISODE_PLAY_LIMIT = { max: 6, windowMs: 10_000 };

export function registerEpisodeHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:episodePlay", (data: unknown) => episodePlay(room, socket, data));
}

/** Null for anything malformed. The resolver checks that the id is an episode of the current show. */
export function parseEpisodePlay(raw: unknown): EpisodePlayCommand | null {
  const d = raw as { id?: unknown; mode?: unknown } | null | undefined;
  if (
    typeof d?.id !== "string" ||
    d.id.length > 64 ||
    (d.mode !== "play" && d.mode !== "queue")
  ) {
    return null;
  }
  return { id: d.id, mode: d.mode };
}

async function episodePlay(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseEpisodePlay(raw);
  if (!cmd) {
    return;
  }
  const fail = (
    reason: Extract<EpisodePlayResult, { status: "failed" }>["reason"],
  ) => socket.emit("REC:episodePlay", { ...cmd, status: "failed", reason });
  if (!room.episodePlayLimiter.allow(socket.id)) {
    fail("busy");
    return;
  }
  const current = room.videoMeta;
  const resolver = Room.episodeResolver;
  if (!current || !resolver) {
    fail("unavailable");
    return;
  }
  if (cmd.mode === "play" && !room.floodLimits.allow("video", socket)) {
    fail("busy");
    return;
  }
  const { hostChanges } = room;
  const play = cmd.mode === "play" ? ++room.episodePlays : null;
  const result = await resolver(current, cmd.id);
  if (room.destroyed || !socket.connected) {
    return;
  }
  if (
    play !== null &&
    (room.hostChanges !== hostChanges || room.episodePlays !== play)
  ) {
    // Someone chose another video or episode during the lookup: that one stays
    fail("changed");
    return;
  }
  if (result.kind === "failed") {
    fail(result.reason);
    return;
  }
  if (play !== null) {
    room.cmdHost(socket, result.url, result.meta);
  } else {
    if (queueIsFull(room, socket)) {
      fail("queue_full");
      return;
    }
    await playlistAdd(room, socket, result.url, {
      name: result.name,
      img: result.meta.poster,
      meta: result.meta,
    });
  }
  socket.emit("REC:episodePlay", { ...cmd, status: "done" });
}

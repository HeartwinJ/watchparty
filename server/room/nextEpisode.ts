// Next episode wiring (the controller is ../nextEpisodeController.ts): CMD:nextEpisode and what the controller needs
// from the room.
import { Room } from "../room.ts";
import { NextEpisodeController } from "../nextEpisodeController.ts";
import { nextEpisodeWindow } from "../nextEpisodeWindow.ts";
import type { SocketHandlers } from "./types.ts";

export function registerNextEpisodeHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:nextEpisode", (data: unknown) => {
    const d = data as { action?: unknown; url?: unknown } | null;
    if (d?.action === "ended" && d.url === room.video) {
      // Played to the end: the history entry counts as finished before the next episode replaces it
      room.history.markEnded(room.video);
    }
    room.nextEpisode.command(data, room.getActor(socket));
  });
}

/** The room's next-episode card: reads the room's state, broadcasts REC:nextEpisode and hosts the next episode */
export function createNextEpisodeController(room: Room) {
  return new NextEpisodeController({
    video: () => room.video,
    videoMeta: () => room.videoMeta,
    playlistLength: () => room.playlist.length,
    loop: () => room.loop,
    // The current video's credits (room.episodes is reset on every host change), with the duration the offer reported
    offset: (duration) =>
      nextEpisodeWindow({
        offset: room.roomSettings.nextEpisodeOffset,
        duration,
        segments: room.episodes.snapshot()?.segments,
      }),
    resolver: () => Room.nextEpisodeResolver,
    emit: (state) => {
      if (!room.destroyed) {
        room.io.of(room.roomId).emit("REC:nextEpisode", state);
      }
    },
    play: (url, meta, by) => {
      if (room.destroyed) {
        // Deleted during the lookup: io.of() would recreate its namespace
        return;
      }
      const socket = by
        ? room.io.of(room.roomId).sockets.get(room.socketIdMap[by.id])
        : undefined;
      room.cmdHost(socket ?? null, url, meta, { via: "nextEpisode" });
    },
  });
}

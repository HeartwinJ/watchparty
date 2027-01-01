// Pick together wiring (the session is ../pickTogether.ts, the controller ../pickController.ts): CMD:pick and what
// the controller needs from the room (queue, the accounts' Watch later lists, history, chat, catalogs, taste).
import { Room } from "../room.ts";
import { PickController } from "../pickController.ts";
import { buildTasteProfile, recordTasteSwipe } from "../taste.ts";
import { listRoomHistory } from "../utils/history.ts";
import { seriesProgressOf } from "../utils/seriesProgress.ts";
import { playQueueItem } from "./queue.ts";
import { listWatchlist } from "../utils/watchlistStore.ts";
import { addWatchlistTitle, playWatchlistItem } from "./watchlist.ts";
import type { SocketHandlers } from "./types.ts";

export function registerPickHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  // Open to accounts and guests, never ghosts (on() drops it for them)
  on("CMD:pick", (data: unknown) => {
    const { action } = (data ?? {}) as { action?: unknown };
    if (action === "play" && !room.floodLimits.allow("video", socket)) {
      return;
    }
    return room.pick.command(
      {
        clientId: socket.clientId,
        userId:
          typeof socket.data?.userId === "string" ? socket.data.userId : null,
        name: room.nameMap[socket.clientId],
        reply: (message) => socket.emit("errorMessage", message),
      },
      data,
    );
  });
}

/** The room's Pick together controller (in memory only) */
export function createPickController(room: Room) {
  return new PickController({
    broadcast: (state) => {
      if (!room.destroyed) {
        room.io.of(room.roomId).emit("REC:pick", state);
      }
    },
    sendDeck: (clientId, deck) =>
      room.socketOf(clientId)?.emit("REC:pickDeck", deck),
    chat: (line) => room.addChatMessage(null, line),
    roomSize: () => room.roster.length,
    queue: () => room.playlist,
    watchlist: (userId) => listWatchlist(room.db, userId),
    history: () => listRoomHistory(room.db, room.roomId),
    seriesProgress: (userIds, seriesId) =>
      seriesProgressOf(room.db, userIds, seriesId),
    playQueueItem: (url, by) => playQueueItem(room, url, by),
    playWatchlistItem: (userId, id, by) =>
      playWatchlistItem(room, userId, id, by),
    saveForLater: (clientId, userId, title) => {
      if (!room.destroyed) {
        addWatchlistTitle(room, userId, room.socketOf(clientId) ?? null, title);
      }
    },
    playHistoryItem: (entry, by) =>
      room.cmdHost(
        room.socketOf(by) ?? null,
        entry.url,
        entry.meta,
        undefined,
        {
          start: entry.position,
        },
      ),
    discover: () => Room.pickServices?.discover ?? null,
    catalog: () => Room.pickServices?.catalog ?? null,
    loadTaste: (userId) =>
      buildTasteProfile(room.db, userId, async (type, id) => {
        const catalog = Room.pickServices?.catalog;
        return catalog ? (await catalog.meta(type, id)).genres : [];
      }),
    recordSwipe: (userId, swipe) => recordTasteSwipe(room.db, userId, swipe),
    log: (msg) => console.warn(msg),
  });
}

// The room's Watch later list (../watchlist.ts): CMD:watchlist, REC:watchlist, playing or queueing a saved link, and
// where a saved title starts (REC:watchlistOpen). Open to guests like the queue; ghosts are kept out by `on`.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { createWindowLimiter } from "../callState.ts";
import { baseOf, pickVideoMeta, seriesStartMeta } from "../pickController.ts";
import { seriesProgressOf } from "../utils/seriesProgress.ts";
import { listRoomHistory, safeUrlName } from "../utils/history.ts";
import { fetchYoutubeVideo, getYoutubeVideoID } from "../utils/youtube.ts";
import {
  parseTitleInput,
  parseWatchlistCommand,
  WATCHLIST_LIMITS,
  youTubeThumbnail,
  type StoredWatchlistItem,
} from "../watchlist.ts";
import { playlistAdd } from "./queue.ts";
import type { SocketHandlers } from "./types.ts";

const FULL_MESSAGE = `The Watch later list is full (${WATCHLIST_LIMITS.max} titles). Remove something first.`;

export function createWatchlistLimiter() {
  return createWindowLimiter(WATCHLIST_LIMITS.commandsPer10s, 10_000);
}

export function registerWatchlistHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:watchlist", (data: unknown) => watchlistCommand(room, socket, data));
}

/** REC:watchlist to everyone (ghosts included: it's what the room sees in the Queue panel) and saves the room */
export function broadcastWatchlist(room: Room) {
  if (room.destroyed) {
    return;
  }
  room.io.of(room.roomId).emit("REC:watchlist", room.watchlist.snapshot());
  room.saveRoom();
}

async function watchlistCommand(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseWatchlistCommand(raw);
  if (!cmd || !room.watchlistLimiter.allow(socket.clientId)) {
    return;
  }
  const by = room.getActor(socket);
  switch (cmd.action) {
    case "add":
      addWatchlistTitle(room, socket, cmd.item);
      return;
    case "addLink": {
      if (room.watchlist.hasUrl(cmd.url)) {
        return;
      }
      const { title, poster } = await linkDetails(cmd.url, cmd.name);
      if (room.destroyed) {
        return;
      }
      const { result, item } = room.watchlist.addLink(
        cmd.url,
        title,
        poster,
        by,
        Date.now(),
      );
      added(room, socket, result, item);
      return;
    }
    case "remove":
      if (room.watchlist.remove(cmd.id)) {
        broadcastWatchlist(room);
      }
      return;
    case "move":
      if (room.watchlist.move(cmd.id, cmd.toIndex)) {
        broadcastWatchlist(room);
      }
      return;
    case "play":
      playWatchlistItem(room, cmd.id, socket);
      return;
    case "queue": {
      const item = room.watchlist.get(cmd.id);
      if (!item?.url) {
        return;
      }
      room.watchlist.remove(item.id);
      broadcastWatchlist(room);
      await playlistAdd(room, socket, item.url, {
        name: item.title,
        img: item.poster,
        meta: null,
      });
      return;
    }
    case "open": {
      const item = room.watchlist.get(cmd.id);
      if (item?.kind !== "title") {
        return;
      }
      const meta = await startMeta(
        room,
        item,
        (socket.data.userId as string | null) ?? null,
      ).catch((e) => {
        console.warn(
          "[watchlist] episode lookup failed:",
          (e as Error)?.name ?? e,
        );
        return null;
      });
      const info: WatchlistOpen = { id: item.id, meta };
      socket.emit("REC:watchlistOpen", info);
      return;
    }
  }
}

/**
 * Adds a catalog title as that person (CMD:watchlist add, a Watch later swipe in Pick together): validated like the
 * command, a duplicate does nothing, a full list tells them
 */
export function addWatchlistTitle(room: Room, socket: Socket, raw: unknown) {
  const input = parseTitleInput(raw);
  if (!input) {
    return;
  }
  const { result, item } = room.watchlist.addTitle(
    input,
    room.getActor(socket),
    Date.now(),
  );
  added(room, socket, result, item);
}

/** After an add: the new list for everyone and a chat line, or why it wasn't added */
function added(
  room: Room,
  socket: Socket,
  result: "added" | "duplicate" | "full",
  item: StoredWatchlistItem | null,
) {
  if (result === "full") {
    socket.emit("errorMessage", FULL_MESSAGE);
    return;
  }
  if (result !== "added" || !item) {
    // Already on the list: nothing changes
    return;
  }
  broadcastWatchlist(room);
  room.addChatMessage(socket, {
    id: socket.clientId,
    cmd: "watchlistAdd",
    msg: item.title,
  });
}

/** A link's title and thumbnail: the name it came with, the YouTube title, or a short safe name (never the URL) */
async function linkDetails(
  url: string,
  name: string | undefined,
): Promise<{ title: string; poster: string | null }> {
  const poster = youTubeThumbnail(url);
  if (name && !/^[a-z][a-z0-9+.-]*:\/\//i.test(name)) {
    return { title: name, poster };
  }
  const ytId = getYoutubeVideoID(url);
  if (ytId) {
    try {
      const video = await fetchYoutubeVideo(ytId);
      if (video?.name) {
        return {
          title: video.name.slice(0, WATCHLIST_LIMITS.titleMax),
          poster: video.img ?? poster,
        };
      }
    } catch (e) {
      console.warn("[watchlist] YouTube lookup failed:", (e as Error)?.name);
    }
    return { title: "YouTube video", poster };
  }
  return { title: safeUrlName(url), poster };
}

/** Where a saved title starts: the movie, or the room's next unwatched episode (like Pick together) */
function startMeta(
  room: Room,
  item: StoredWatchlistItem,
  userId: string | null,
): Promise<VideoMeta | null> {
  const card = {
    id: item.catalogId!,
    type: item.type,
    name: item.title,
    poster: item.poster,
  };
  if (item.type === "movie") {
    return Promise.resolve(pickVideoMeta(card, null, null));
  }
  return seriesStartMeta(card, Room.pickServices?.catalog ?? null, [
    ...listRoomHistory(room.db, room.roomId).filter(
      (e) => e.meta && baseOf(e.meta) === card.id,
    ),
    // The opener's own progress on the show, from any room (keyed like history's groups)
    ...(userId ? seriesProgressOf(room.db, [userId], "meta:" + card.id) : []),
  ]);
}

/** Plays a saved link for the room and takes it off the list (CMD:watchlist play, Pick together's Play now) */
export function playWatchlistItem(
  room: Room,
  id: string,
  by: Socket | string,
): boolean {
  const item = room.watchlist.get(id);
  if (!item?.url) {
    return false;
  }
  room.watchlist.remove(id);
  broadcastWatchlist(room);
  const socket = typeof by === "string" ? (room.socketOf(by) ?? null) : by;
  room.cmdHost(socket, item.url, null);
  room.history.setHint(item.url, { name: item.title, img: item.poster });
  return true;
}

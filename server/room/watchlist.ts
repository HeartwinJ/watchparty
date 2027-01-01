// Watch later in the room (../watchlist.ts, ../utils/watchlistStore.ts): CMD:watchlist edits the caller's own account
// list, REC:watchlist goes only to that account's sockets in this room, a saved link plays or is queued here, and
// REC:watchlistOpen says where a saved title starts. Accounts only: guests have no list, ghosts are kept out by `on`.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { createWindowLimiter } from "../callState.ts";
import { GHOST_ROOM } from "../ghost.ts";
import { baseOf, pickVideoMeta, seriesStartMeta } from "../pickController.ts";
import { seriesProgressOf } from "../utils/seriesProgress.ts";
import { listRoomHistory, safeUrlName } from "../utils/history.ts";
import { fetchYoutubeVideo, getYoutubeVideoID } from "../utils/youtube.ts";
import {
  addWatchlistLink,
  addWatchlistTitle as storeTitle,
  getWatchlistItem,
  hasWatchlistUrl,
  listWatchlist,
  moveWatchlistItem,
  removeWatchlistItem,
} from "../utils/watchlistStore.ts";
import {
  parseTitleInput,
  parseWatchlistCommand,
  publicItem,
  WATCHLIST_LIMITS,
  youTubeThumbnail,
  type AddResult,
  type StoredWatchlistItem,
} from "../watchlist.ts";
import { playlistAdd, queueIsFull } from "./queue.ts";
import type { SocketHandlers } from "./types.ts";

export const WATCHLIST_FULL_MESSAGE = `Your Watch later list is full (${WATCHLIST_LIMITS.max} titles). Remove something first.`;

export function createWatchlistLimiter() {
  return createWindowLimiter(WATCHLIST_LIMITS.commandsPer10s, 10_000);
}

/** The Socket.IO room of one account's sockets in a room's namespace */
const accountRoom = (userId: string) => `wp:account:${userId}`;

const accountOf = (socket: Socket): string | null =>
  typeof socket.data?.userId === "string" && socket.data.userId
    ? socket.data.userId
    : null;

export function registerWatchlistHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:watchlist", (data: unknown) => watchlistCommand(room, socket, data));
}

/**
 * On connect (accounts, not ghosts): the socket joins its account's group and gets its list. Guests get nothing:
 * they have no list.
 */
export function connectWatchlist(room: Room, socket: Socket) {
  const userId = accountOf(socket);
  if (!userId) {
    return;
  }
  socket.join(accountRoom(userId));
  socket.emit("REC:watchlist", snapshot(room, userId));
}

function snapshot(room: Room, userId: string): WatchlistItem[] {
  return listWatchlist(room.db, userId).map(publicItem);
}

/** REC:watchlist to that account's sockets in this room only (never broadcast, never to ghosts) */
export function emitWatchlist(room: Room, userId: string) {
  if (room.destroyed) {
    return;
  }
  room.io
    .of(room.roomId)
    .to(accountRoom(userId))
    .except(GHOST_ROOM)
    .emit("REC:watchlist", snapshot(room, userId));
}

async function watchlistCommand(room: Room, socket: Socket, raw: unknown) {
  const userId = accountOf(socket);
  const cmd = parseWatchlistCommand(raw);
  if (!userId || !cmd || !room.watchlistLimiter.allow(socket.clientId)) {
    return;
  }
  const db = room.db;
  switch (cmd.action) {
    case "list":
      socket.emit("REC:watchlist", snapshot(room, userId));
      return;
    case "add":
      addWatchlistTitle(room, userId, socket, cmd.item);
      return;
    case "addLink": {
      if (hasWatchlistUrl(db, userId, cmd.url)) {
        return;
      }
      const { title, poster } = await linkDetails(cmd.url, cmd.name);
      if (room.destroyed) {
        return;
      }
      const { result } = addWatchlistLink(db, userId, {
        url: cmd.url,
        title,
        poster,
      });
      added(room, userId, socket, result);
      return;
    }
    case "remove":
      if (removeWatchlistItem(db, userId, cmd.id)) {
        emitWatchlist(room, userId);
      }
      return;
    case "move":
      if (moveWatchlistItem(db, userId, cmd.id, cmd.toIndex)) {
        emitWatchlist(room, userId);
      }
      return;
    case "play":
      if (room.floodLimits.allow("video", socket)) {
        playWatchlistItem(room, userId, cmd.id, socket);
      }
      return;
    case "queue": {
      const item = getWatchlistItem(db, userId, cmd.id);
      if (!item?.url || queueIsFull(room, socket)) {
        return;
      }
      // It leaves the list only when it gets into the queue (which may fill up during the title lookup), and only gets
      // in if it's still on the list: pressing twice, or removing it meanwhile, doesn't queue it again
      await playlistAdd(
        room,
        socket,
        item.url,
        { name: item.title, img: item.poster, meta: null },
        () => {
          const removed = Boolean(removeWatchlistItem(db, userId, item.id));
          if (removed) {
            emitWatchlist(room, userId);
          }
          return removed;
        },
      );
      return;
    }
    case "open": {
      const item = getWatchlistItem(db, userId, cmd.id);
      if (item?.kind !== "title") {
        return;
      }
      const meta = await watchlistStartMeta(room, item, userId).catch((e) => {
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
 * Adds a catalog title to an account's list (CMD:watchlist add, a Watch later swipe in Pick together): validated like
 * the command, a duplicate does nothing, a full list tells that socket
 */
export function addWatchlistTitle(
  room: Room,
  userId: string,
  socket: Socket | null,
  raw: unknown,
) {
  const input = parseTitleInput(raw);
  if (!input) {
    return;
  }
  added(room, userId, socket, storeTitle(room.db, userId, input).result);
}

/** After an add: the new list for that account's sockets, or why it wasn't added. Never a chat line: it's personal. */
function added(
  room: Room,
  userId: string,
  socket: Socket | null,
  result: AddResult,
) {
  if (result === "full") {
    socket?.emit("errorMessage", WATCHLIST_FULL_MESSAGE);
    return;
  }
  if (result === "added") {
    emitWatchlist(room, userId);
  }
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

/**
 * Where a saved title starts: the movie, or the next unwatched episode of a series (like Pick together) from this
 * room's history and the account's own progress in every room
 */
export function watchlistStartMeta(
  room: Room,
  item: StoredWatchlistItem,
  userId: string,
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
    // Progress is keyed like history's groups; seriesProgressOf also finds a Kitsu season's under the IMDb id
    ...seriesProgressOf(room.db, [userId], "meta:" + card.id),
  ]);
}

/**
 * Plays an account's saved link for the room and takes it off that list (CMD:watchlist play, Pick together's Play
 * now). False when it isn't on the list (anymore).
 */
export function playWatchlistItem(
  room: Room,
  userId: string,
  id: string,
  by: Socket | string | null,
): boolean {
  const item = getWatchlistItem(room.db, userId, id);
  if (!item?.url) {
    return false;
  }
  removeWatchlistItem(room.db, userId, id);
  emitWatchlist(room, userId);
  const socket = typeof by === "string" ? (room.socketOf(by) ?? null) : by;
  room.cmdHost(socket, item.url, null);
  room.history.setHint(item.url, { name: item.title, img: item.poster });
  return true;
}

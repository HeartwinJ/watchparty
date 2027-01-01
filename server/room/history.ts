// The room's History tab: what this room watched, newest first (utils/history.ts records it). CMD:historyList is a
// pure read (ghosts may send it too) that sends REC:history to that socket and subscribes it to later changes;
// CMD:historyPlay / historyQueue act on an entry by id (the server resolves the URL: it's never in REC:history);
// CMD:historyRemove is a room control.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import {
  deleteHistory,
  getHistoryEntry,
  listRoomItems,
  type HistoryEntry,
} from "../utils/history.ts";
import { playlistAdd } from "./queue.ts";
import type { SocketHandlers } from "./types.ts";

/** Sockets that asked for the list (CMD:historyList) get every change; nobody else pays for it */
export const HISTORY_WATCHERS = "wp:history";
/** CMD:historyList per socket per 10 s */
const LIST_MAX = 10;
/** Changes are batched: one REC:history per this many ms at most */
const BROADCAST_DELAY_MS = 500;

export function registerHistoryHandlers(
  room: Room,
  { socket, on, hostOnly }: SocketHandlers,
) {
  on("CMD:historyList", () => {
    if (!room.historyLimiter.allow(socket.id)) {
      return;
    }
    socket.join(HISTORY_WATCHERS);
    socket.emit("REC:history", historyInfo(room));
  });
  on("CMD:historyPlay", (data: unknown) => {
    const entry = roomEntry(room, socket, data);
    if (entry && room.floodLimits.allow("video", socket)) {
      // Where the room left off; a finished item starts over (and never past the intro)
      room.cmdHost(socket, entry.url, entry.meta, undefined, {
        start: entry.finished ? 0 : Math.max(0, entry.position),
      });
    }
  });
  on("CMD:historyQueue", (data: unknown) => {
    const entry = roomEntry(room, socket, data);
    if (entry) {
      return playlistAdd(room, socket, entry.url, {
        name: [entry.title, entry.subtitle].filter(Boolean).join(" · "),
        img: entry.poster,
        meta: entry.meta,
      });
    }
  });
  on(
    "CMD:historyRemove",
    hostOnly((data: unknown) => {
      const entry = roomEntry(room, socket, data);
      if (entry && deleteHistory(room.db, entry.id)) {
        scheduleHistoryBroadcast(room);
      }
    }),
  );
}

/** REC:history's payload: titles only, never URLs */
function historyInfo(room: Room): RoomHistoryInfo {
  try {
    return { items: listRoomItems(room.db, room.roomId) };
  } catch (e) {
    console.warn("[history] list failed:", e);
    return { items: [] };
  }
}

/** An entry of this room's history from `{id}`; anything else (another room's id, garbage) gets an error */
function roomEntry(
  room: Room,
  socket: Socket,
  data: unknown,
): HistoryEntry | undefined {
  const id = (data as { id?: unknown } | null)?.id;
  const entry =
    typeof id === "number" && Number.isSafeInteger(id) && id > 0
      ? getHistoryEntry(room.db, id)
      : undefined;
  if (!entry || entry.roomId !== room.roomId) {
    socket.emit("errorMessage", "That isn't in this room's history anymore.");
    return undefined;
  }
  return entry;
}

/** Sends the list to every subscribed socket once the current burst of writes is over */
export function scheduleHistoryBroadcast(room: Room) {
  if (room.historyBroadcastTimer || room.destroyed) {
    return;
  }
  room.historyBroadcastTimer = setTimeout(() => {
    room.historyBroadcastTimer = undefined;
    if (!room.destroyed) {
      room.io
        .of(room.roomId)
        .to(HISTORY_WATCHERS)
        .emit("REC:history", historyInfo(room));
    }
  }, BROADCAST_DELAY_MS);
}

/** The visible accounts in the room right now (series progress is recorded for them; ghosts are never in the roster) */
export function accountsInRoom(room: Room): string[] {
  const ids = new Set<string>();
  for (const p of room.roster) {
    const userId = room.socketOf(p.id)?.data?.userId;
    if (
      typeof userId === "string" &&
      room.socketOf(p.id)?.data?.ghost !== true
    ) {
      ids.add(userId);
    }
  }
  return [...ids];
}

export const HISTORY_LIST_LIMIT = { max: LIST_MAX, windowMs: 10_000 };

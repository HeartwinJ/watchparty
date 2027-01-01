// Screen and file share: starting/stopping a share (it becomes the room's video) and relaying its P2P signaling.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import { FLOOD_LIMITS } from "../floodLimits.ts";
import { playlistNext } from "./queue.ts";
import type { SocketHandlers } from "./types.ts";

/** How long a share waits for a sharer who dropped out before it ends for everyone */
export const SHARE_GRACE_MS = 10_000;

export function registerScreenShareHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:joinScreenShare", (data) => {
    joinScreenSharing(room, socket, data);
  });
  on("CMD:leaveScreenShare", () => leaveScreenSharing(room, socket));
  on("signalSS", (data: unknown) => sendSignal(room, socket, data));
}

/** Always answers: the page is capturing already, and stops when it hears this */
function refuseShare(socket: Socket, message: string) {
  socket.emit("REC:shareRefused", { message });
}

function joinScreenSharing(room: Room, socket: Socket, raw: unknown) {
  const data = raw as { file?: boolean } | null;
  if (!data) {
    return;
  }
  const sharer = room.getRosterForApp().find((user) => user.isScreenShare);
  if (sharer) {
    // Someone's already sharing
    refuseShare(socket, "There is already an active share in this room");
    return;
  }
  if (!room.floodLimits.allow("video", socket)) {
    refuseShare(socket, FLOOD_LIMITS.video.message);
    return;
  }
  if (data.file) {
    room.cmdHost(socket, "fileshare://" + socket.clientId);
  } else {
    room.cmdHost(socket, "screenshare://" + socket.clientId);
  }
  room.io.of(room.roomId).emit("roster", room.getRosterForApp());
}

function leaveScreenSharing(room: Room, socket: Socket) {
  const sharer = room.getRosterForApp().find((user) => user.isScreenShare);
  if (!sharer) {
    // It already ended (a viewer pressed Stop video, the grace period ran out)
    return;
  }
  if (sharer.id !== socket.clientId) {
    socket.emit("errorMessage", "Not the active sharer");
    return;
  }
  endShare(room);
}

/** The share is over for everyone: the queue goes on, or nothing plays */
function endShare(room: Room) {
  room.cmdHost(null, "");
  playlistNext(room, null);
}

/**
 * Called about once a second: ends a share (like Stop sharing) whose sharer has been out of the room for
 * SHARE_GRACE_MS, so viewers aren't left on its frozen last frame. A short network drop doesn't end it.
 */
export function expireShare(room: Room, now: number) {
  const sharerId = room.getSharerId();
  if (!sharerId || room.roster.some((user) => user.id === sharerId)) {
    room.sharerGoneSince = null;
    return;
  }
  room.sharerGoneSince ??= now;
  if (now - room.sharerGoneSince >= SHARE_GRACE_MS) {
    endShare(room);
  }
}

function sendSignal(room: Room, socket: Socket, raw: unknown) {
  const data = raw as { to: string; msg: string; sharer?: boolean } | null;
  if (!data || typeof data.to !== "string") {
    return;
  }
  const fromClientId = socket.clientId;
  const toId = room.socketIdMap[data.to];
  if (toId) {
    room.io.of(room.roomId).to(toId).emit("signalSS", {
      from: fromClientId,
      msg: data.msg,
      sharer: data.sharer,
    });
  }
}

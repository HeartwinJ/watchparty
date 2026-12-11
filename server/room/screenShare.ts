// Screen and file share: starting/stopping a share (it becomes the room's video) and relaying its P2P signaling.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import type { SocketHandlers } from "./types.ts";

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

function joinScreenSharing(room: Room, socket: Socket, raw: unknown) {
  const data = raw as { file?: boolean } | null;
  if (!data) {
    return;
  }
  const sharer = room.getRosterForApp().find((user) => user.isScreenShare);
  if (sharer) {
    // Someone's already sharing
    socket.emit(
      "errorMessage",
      "There is already an active share in this room",
    );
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
  if (!sharer || sharer?.id !== socket.clientId) {
    socket.emit("errorMessage", "Not the active sharer");
    return;
  }
  room.cmdHost(socket, "");
  room.io.of(room.roomId).emit("roster", room.getRosterForApp());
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

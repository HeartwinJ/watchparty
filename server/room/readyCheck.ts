// Ready check wiring (the state machine is ../readyCheck.ts): CMD:readyState, CMD:readyCheckSkip and the effects
// (pause everyone / play again) that every other part of the room applies through applyReadyCheck.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import { parseReadyReport, type ReadyCheckEffect } from "../readyCheck.ts";
import type { SocketHandlers } from "./types.ts";

export function registerReadyCheckHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:readyState", (data: unknown) => setReadyState(room, socket, data));
  on("CMD:readyCheckSkip", () =>
    applyReadyCheck(room, room.readyCheck.skip(socket.clientId, Date.now())),
  );
}

const isReadyCheckOn = (room: Room) => room.roomSettings.readyCheck;

export const readyCheckContext = (room: Room) => ({
  // Only while a video is playing, and never for screen/file share (live)
  eligible:
    isReadyCheckOn(room) &&
    Boolean(room.video) &&
    !room.paused &&
    !room.getSharerId(),
  members: room.roster.map((u) => u.id),
  now: Date.now(),
});

/** CMD:readyState {ready, buffering?, time?} */
function setReadyState(room: Room, socket: Socket, raw: unknown) {
  const report = parseReadyReport(raw);
  if (report) {
    applyReadyCheck(
      room,
      room.readyCheck.report(socket.clientId, report, readyCheckContext(room)),
    );
  }
}

/**
 * Starting a check pauses everyone (no actor, so clients don't say "Alex paused") and lines them up at the
 * stalled viewer's position; ending it plays again unless a manual pause/play or a new video ended it.
 */
export function applyReadyCheck(room: Room, effect: ReadyCheckEffect | null) {
  if (!effect) {
    return;
  }
  const ns = room.io.of(room.roomId);
  ns.emit("REC:readyCheck", room.readyCheck.getState());
  if (effect.type === "start") {
    room.paused = true;
    ns.emit("REC:pause");
    if (effect.seekTo !== undefined) {
      room.videoTS = effect.seekTo;
      ns.emit("REC:seek", effect.seekTo);
    }
  } else if (effect.type === "end" && effect.resume && room.video) {
    room.paused = false;
    ns.emit("REC:play", room.video);
  }
}

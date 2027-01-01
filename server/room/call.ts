// Voice/video call wiring (membership is ../callState.ts): CMD:call, CMD:callSignal relay, CMD:callModerate (room
// controls), REC:callState broadcasts (never to ghosts) and the reconnect grace timer.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import {
  CALL_LIMITS,
  parseCallCommand,
  parseCallModeration,
  parseCallSignal,
} from "../callState.ts";
import { GHOST_ROOM } from "../ghost.ts";
import type { SocketHandlers } from "./types.ts";

export function registerCallHandlers(
  room: Room,
  { socket, on, hostOnly }: SocketHandlers,
) {
  // Open to guests; moderation is for the host
  on("CMD:call", (data: unknown) => callCommand(room, socket, data));
  on("CMD:callSignal", (data: unknown) => relayCallSignal(room, socket, data));
  on(
    "CMD:callModerate",
    hostOnly((data) => moderateCall(room, socket, data)),
  );
}

export function emitCallState(room: Room) {
  if (!room.destroyed) {
    room.io
      .of(room.roomId)
      .except(GHOST_ROOM)
      .emit("REC:callState", room.call.snapshot());
  }
}

/**
 * People who lost access to the room are out of the call right away (no grace period): every member `gone` picks by
 * the socket.data they joined with, connected or reconnecting.
 */
export function removeFromCall(
  room: Room,
  gone: (data: Record<string, unknown>, clientId: string) => boolean,
) {
  let changed = false;
  for (const [clientId, data] of room.callPeople) {
    if (!room.call.has(clientId)) {
      room.callPeople.delete(clientId);
    } else if (gone(data, clientId)) {
      room.callPeople.delete(clientId);
      changed = room.call.remove(clientId) || changed;
    }
  }
  if (changed) {
    emitCallState(room);
  }
}

/** Removes members whose grace period ran out, then waits for the next one */
function scheduleCallExpiry(room: Room) {
  clearTimeout(room.callExpiryTimer);
  room.callExpiryTimer = undefined;
  const next = room.call.nextExpiry();
  if (next === null || room.destroyed) {
    return;
  }
  room.callExpiryTimer = setTimeout(
    () => {
      if (room.call.expire(Date.now()).length) {
        emitCallState(room);
      }
      scheduleCallExpiry(room);
    },
    Math.max(0, next - Date.now()) + 5,
  );
}

/**
 * A socket of the room disconnected: forgets its rate limits and, if it spoke for a call member (possibly an older
 * one that a new tab took over from), starts that member's grace period.
 */
export function callSocketGone(room: Room, socket: Socket) {
  room.callCommandLimiter.forget(socket.id);
  room.callSignalLimiter.forget(socket.id);
  if (room.call.disconnect(socket.clientId, socket.id, Date.now())) {
    emitCallState(room);
    scheduleCallExpiry(room);
  }
}

/**
 * CMD:call {action: join|leave|state}. The client decides join-muted (video playing), the camera and `wantsVideo`
 * (it shows the video tiles), and keeps them on a rejoin.
 */
function callCommand(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseCallCommand(raw);
  if (!cmd || !room.callCommandLimiter.allow(socket.id)) {
    return;
  }
  const { clientId } = socket;
  if (cmd.action === "join") {
    const outcome = room.call.join(clientId, socket.id, cmd, Date.now());
    if (outcome === "full") {
      socket.emit(
        "errorMessage",
        `The call is full (${CALL_LIMITS.maxMembers} people).`,
      );
      // This socket gets the state anyway, so it stops waiting
      socket.emit("REC:callState", room.call.snapshot());
      return;
    }
    for (const event of room.call.takeModerations(clientId)) {
      socket.emit("REC:callModerated", event);
    }
    if (outcome === "removed") {
      socket.emit("REC:callState", room.call.snapshot());
      return;
    }
    room.callPeople.set(clientId, socket.data);
    emitCallState(room);
    scheduleCallExpiry(room);
  } else if (cmd.action === "leave") {
    if (room.call.leave(clientId, socket.id)) {
      room.callPeople.delete(clientId);
      emitCallState(room);
    }
  } else if (room.call.setState(clientId, socket.id, cmd)) {
    emitCallState(room);
  }
}

/**
 * CMD:callSignal {to, toSession, description | candidate}: relayed as REC:callSignal only between two connected
 * call members, rebuilt from validated fields, size capped and rate limited per socket. The server sets `from`
 * and the sender's `session`.
 */
function relayCallSignal(room: Room, socket: Socket, raw: unknown) {
  if (!room.callSignalLimiter.allow(socket.id)) {
    return;
  }
  const signal = parseCallSignal(raw);
  if (!signal || !room.call.canRelay(socket.clientId, socket.id, signal.to)) {
    return;
  }
  const toSocket = room.call.socketOf(signal.to);
  const session = room.call.sessionOf(socket.clientId);
  if (!toSocket || !session) {
    return;
  }
  const { to: _to, ...payload } = signal;
  const event: CallSignalEvent = {
    ...payload,
    from: socket.clientId,
    session,
  };
  room.io.of(room.roomId).to(toSocket).emit("REC:callSignal", event);
}

/**
 * CMD:callModerate {action: mute|camera|remove, clientId} (host only). Mute / camera ask their client to mute or to
 * turn the camera off (nobody can unmute you or turn your camera on); remove drops them from the call. Someone who's
 * reconnecting gets it when they're back.
 */
function moderateCall(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseCallModeration(raw);
  if (
    !cmd ||
    !room.call.has(cmd.clientId) ||
    !room.callCommandLimiter.allow(socket.id)
  ) {
    return;
  }
  const target = room.call.socketOf(cmd.clientId);
  const event: CallModeratedEvent = {
    action: cmd.action,
    by: room.getActor(socket),
  };
  // Tell them first, so their client explains the removal before the new state arrives
  if (target) {
    room.io.of(room.roomId).to(target).emit("REC:callModerated", event);
  }
  room.call.moderate(cmd.clientId, event, Date.now());
  if (cmd.action === "remove" || !target) {
    emitCallState(room);
  }
}

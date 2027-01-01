// Room controls (host and platform owner only, every handler wrapped in hostOnly): room-wide settings, the room
// password, the scheduled watch session, removing a person, deleting the room and making someone else the host.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import {
  applyRoomSettingsPatch,
  diffRoomSettings,
  parseRoomSettingsPatch,
} from "../roomSettings.ts";
import {
  parseRoomPasswordCommand,
  type RoomPasswordCommand,
} from "../roomAccess.ts";
import { recordAudit } from "../audit.ts";
import {
  isScheduleExpired,
  parseScheduleCommand,
  sameSchedule,
} from "../schedule.ts";
import { applyReadyCheck } from "./readyCheck.ts";
import { loadSponsorSegments } from "./sponsorBlock.ts";
import { removeFromCall } from "./call.ts";
import type { SocketHandlers } from "./types.ts";

export function registerRoomControlHandlers(
  room: Room,
  { socket, on, hostOnly }: SocketHandlers,
) {
  on(
    "CMD:kickUser",
    hostOnly((data) => kickUser(room, socket, data)),
  );
  on(
    "CMD:roomPassword",
    hostOnly((data) => setRoomPassword(room, socket, data)),
  );
  on(
    "CMD:deleteRoom",
    hostOnly(() =>
      room.deleteRoom(room.getActor(socket), {
        actorId: accountOf(socket),
      }),
    ),
  );
  on(
    "CMD:transferHost",
    hostOnly((data) => transferHost(room, socket, data)),
  );
  on(
    "CMD:roomSettings",
    hostOnly((data) => setRoomSettings(room, socket, data)),
  );
  on(
    "CMD:schedule",
    hostOnly((data) => setSchedule(room, socket, data)),
  );
}

// --- Scheduled watch session (pure validation in server/schedule.ts) ---

/**
 * CMD:schedule {at, note?} | null: sets, changes or clears when the room plans to watch. REC:schedule goes to
 * everyone (and on connect), the room is saved and a chat line announces it.
 */
function setSchedule(room: Room, socket: Socket, raw: unknown) {
  const result = parseScheduleCommand(raw);
  if (!result.ok) {
    socket.emit("errorMessage", result.error);
    return;
  }
  if (sameSchedule(room.schedule, result.schedule)) {
    return;
  }
  if (!room.scheduleLimiter.allow()) {
    socket.emit(
      "errorMessage",
      "Too many changes at once. Wait a few seconds and try again.",
    );
    return;
  }
  applySchedule(room, result.schedule);
  // msg: JSON {at, note?} when set or changed, "" when cleared; clients format the time in their own timezone
  room.addChatMessage(null, {
    id: socket.clientId,
    cmd: "schedule",
    msg: result.schedule ? JSON.stringify(result.schedule) : "",
  });
}

function applySchedule(room: Room, schedule: RoomSchedule | null) {
  room.schedule = schedule;
  room.io.of(room.roomId).emit("REC:schedule", room.schedule);
  room.saveRoom();
}

/** From the room's 1 s timer: a schedule whose start was over 6 h ago is cleared quietly (no chat line) */
export function expireSchedule(room: Room, now = Date.now()) {
  if (!room.destroyed && isScheduleExpired(room.schedule, now)) {
    applySchedule(room, null);
  }
}

// --- Room settings ---

/**
 * CMD:roomSettings (patch): validates and merges a partial update, broadcasts the full settings to everyone
 * (REC:roomSettings), and announces the change in chat once the settings stop changing. No-op patches are ignored
 * (and don't count against the rate limit).
 */
function setRoomSettings(room: Room, socket: Socket, raw: unknown) {
  const patch = parseRoomSettingsPatch(raw);
  if (!patch) {
    return;
  }
  const { settings, changed } = applyRoomSettingsPatch(
    room.roomSettings,
    patch,
  );
  if (!changed.length || !room.settingsLimiter.allow()) {
    return;
  }
  // Announce someone else's pending edits before applying this one, so they aren't attributed to them
  if (room.settingsChat && room.settingsChat.actorId !== socket.clientId) {
    flushSettingsChat(room);
  }
  const before = room.roomSettings;
  room.roomSettings = settings;
  room.io.of(room.roomId).emit("REC:roomSettings", room.roomSettings);
  if (!room.roomSettings.readyCheck) {
    // Turned off while waiting: stop waiting and play
    applyReadyCheck(room, room.readyCheck.disable(Date.now()));
  }
  if (!before.sponsorBlock.length) {
    // SponsorBlock was off, so the current video's segments were never looked up
    loadSponsorSegments(room);
  }
  queueSettingsChat(room, socket.clientId, before);
}

/**
 * Debounces the chat line: edits by the same person within ROOM_SETTINGS_CHAT_DELAY_MS are announced once, as one
 * `cmd: "roomSettings"` line per setting that ended up different. Another person's edit flushes the pending ones.
 */
function queueSettingsChat(room: Room, actorId: string, before: RoomSettings) {
  clearTimeout(room.settingsChat?.timer);
  room.settingsChat = {
    actorId,
    before: room.settingsChat?.before ?? before,
    timer: setTimeout(
      () => flushSettingsChat(room),
      Room.ROOM_SETTINGS_CHAT_DELAY_MS,
    ),
  };
}

function flushSettingsChat(room: Room) {
  const pending = room.settingsChat;
  if (!pending) {
    return;
  }
  clearTimeout(pending.timer);
  room.settingsChat = undefined;
  for (const key of diffRoomSettings(pending.before, room.roomSettings)) {
    room.addChatMessage(null, {
      id: pending.actorId,
      cmd: "roomSettings",
      msg: JSON.stringify({ [key]: room.roomSettings[key] }),
    });
  }
}

/** The account behind a socket (null for guests), for the audit log */
export const accountOf = (socket: Socket): string | null =>
  typeof socket.data?.userId === "string" ? socket.data.userId : null;

// --- People ---

/**
 * Host only. Kicking a guest revokes their grant and kicking an account revokes it for this room, so they can't
 * reconnect or rejoin (until the password changes or is turned on). The room's host and the platform owner are only
 * disconnected.
 */
function kickUser(room: Room, socket: Socket, raw: unknown) {
  const data = raw as { userToBeKicked?: unknown } | null;
  if (!data || typeof data.userToBeKicked !== "string") {
    return;
  }
  kickPerson(room, data.userToBeKicked, accountOf(socket));
}

/**
 * Removes a person (by clientId) from the room, as CMD:kickUser does (also the admin page's "Remove", via
 * Room.kick). `actorId` is who did it, for the audit log. False when they aren't in the room.
 */
export function kickPerson(
  room: Room,
  clientId: string,
  actorId: string | null,
): boolean {
  const target = room.socketOf(clientId);
  if (!target || room.destroyed) {
    return false;
  }
  const guestId: unknown = target.data?.guestId;
  const userId: unknown = target.data?.userId;
  const sockets = [target];
  let same: ((data: Socket["data"]) => boolean) | undefined;
  if (typeof userId === "string") {
    if (target.data?.platformOwner !== true && userId !== room.hostUserId) {
      room.access.revokeUser(userId);
      same = (data) => data?.userId === userId;
    }
  } else if (typeof guestId === "string") {
    room.access.revoke(guestId);
    same = (data) => data?.guestId === guestId;
  }
  if (same) {
    room.saveRoom();
    // The same guest/account in other tabs or devices
    for (const s of room.io.of(room.roomId).sockets.values()) {
      if (s !== target && same(s.data)) {
        sockets.push(s);
      }
    }
  }
  removeFromCall(room, (data, id) => id === clientId || Boolean(same?.(data)));
  recordAudit(room.db, {
    kind: "room.kick",
    actorId,
    roomId: room.roomId,
    targetUserId: typeof userId === "string" ? userId : null,
    detail: room.nameMap[clientId] || null,
  });
  for (const s of sockets) {
    s.emit("kicked");
    s.disconnect();
  }
  return true;
}

/**
 * CMD:transferHost {clientId} (host or platform owner): makes a signed-in person in the room the host. They must
 * be connected, not disabled and under the room limit (Room.hostPolicy). Everyone gets the new roster,
 * REC:roomHost and REC:roomAccess (the password follows the host), plus a hostTransfer chat line.
 */
function transferHost(room: Room, socket: Socket, raw: unknown) {
  const clientId = (raw as { clientId?: unknown } | null)?.clientId;
  if (typeof clientId !== "string") {
    return;
  }
  const target = room.socketOf(clientId);
  const userId: unknown = target?.data?.userId;
  if (!target || typeof userId !== "string") {
    socket.emit(
      "errorMessage",
      "Only someone who is signed in and in the room can become the host.",
    );
    return;
  }
  if (userId === room.hostUserId) {
    socket.emit("errorMessage", "They're already the host.");
    return;
  }
  const refused = Room.hostPolicy?.(userId) ?? null;
  if (refused) {
    socket.emit("errorMessage", refused);
    return;
  }
  room.setHost(userId);
  recordAudit(room.db, {
    kind: "room.host",
    actorId: accountOf(socket),
    roomId: room.roomId,
    targetUserId: userId,
  });
  room.addChatMessage(null, {
    id: socket.clientId,
    cmd: "hostTransfer",
    msg: clientId,
  });
}

// --- Room password (guest access, see roomAccess.ts) ---

/**
 * CMD:roomPassword (host only): regenerate, set or turn the password on/off. A new password or turning it on
 * revokes every guest grant (the epoch changes), so connected anonymous guests are disconnected with
 * REC:accessRevoked and see the room password screen (accounts stay). The chat line never contains the password.
 */
function setRoomPassword(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseRoomPasswordCommand(raw);
  if (!cmd) {
    socket.emit("errorMessage", "Room passwords need 4–64 characters.");
    return;
  }
  if (!room.settingsLimiter.allow()) {
    socket.emit(
      "errorMessage",
      "Too many changes at once. Wait a few seconds and try again.",
    );
    return;
  }
  applyRoomPassword(room, cmd, socket.clientId, accountOf(socket));
}

/**
 * Applies a room password command (CMD:roomPassword, or the admin page via Room.applyPassword with `clientId` "":
 * a chat line without a person). Returns what changed (null = nothing).
 */
export function applyRoomPassword(
  room: Room,
  cmd: RoomPasswordCommand,
  clientId: string,
  actorId: string | null,
): "changed" | "on" | "off" | null {
  if (room.destroyed) {
    return null;
  }
  const epoch = room.access.epoch;
  const change = room.access.apply(cmd);
  if (!change) {
    return null;
  }
  recordAudit(room.db, {
    kind: "room.password",
    actorId,
    roomId: room.roomId,
    detail: change,
  });
  room.saveRoom();
  const revoked = (data: Socket["data"]) =>
    room.access.epoch !== epoch && typeof data?.userId !== "string";
  removeFromCall(room, revoked);
  const ns = room.io.of(room.roomId);
  for (const s of ns.sockets.values()) {
    if (revoked(s.data)) {
      s.emit("REC:accessRevoked");
      s.disconnect();
    } else {
      room.emitRoomAccess(s);
    }
  }
  room.addChatMessage(null, {
    id: clientId,
    cmd: "roomPassword",
    msg: change,
  });
  return change;
}

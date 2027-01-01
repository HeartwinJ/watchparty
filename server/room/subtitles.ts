// Subtitles: the room subtitle (CMD:subtitle), its timing (CMD:subtitleOffset, CMD:subtitleTiming, saved per video in
// subtitle_offsets) and room auto-sync (CMD:subtitleSync; the state machine is ../subtitleAutoSync.ts).
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { getSubtitleTiming, saveSubtitleTiming } from "../utils/db.ts";
import {
  normalizeSubtitleOffset,
  normalizeSubtitleScale,
  parseSubtitleTiming,
  subtitleOffsetKey,
  subtitleTimingChatMsg,
  type SubtitleTiming,
} from "../utils/subtitleOffset.ts";
import {
  parseSubtitleSyncCommand,
  type SubtitleSyncEnd,
} from "../subtitleAutoSync.ts";
import type { SocketHandlers } from "./types.ts";

export function registerSubtitleHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:subtitle", (data: unknown) => {
    addSubtitles(room, data);
  });
  on("CMD:subtitleOffset", (data: unknown) => {
    setSubtitleOffset(room, socket, data);
  });
  on("CMD:subtitleTiming", (data: unknown) =>
    setSubtitleTiming(room, socket, data),
  );
  on("CMD:subtitleSync", (data: unknown) =>
    subtitleSyncCommand(room, socket, data),
  );
}

function addSubtitles(room: Room, data: unknown) {
  if (typeof data !== "string" || data.length > 10000) {
    return;
  }
  room.subtitle = data;
  room.io.of(room.roomId).emit("REC:subtitle", room.subtitle);
}

/** The saved timing for a video (offset 0, scale 1 when none was saved or it has no stable key) */
export function loadSubtitleTiming(
  room: Room,
  video: string | null,
  meta: VideoMeta | null = null,
): SubtitleTiming {
  const none = { offset: 0, scale: 1 };
  const key = subtitleOffsetKey(video, meta);
  if (!key) {
    return none;
  }
  try {
    const saved = getSubtitleTiming(room.db, key);
    return saved
      ? {
          offset: normalizeSubtitleOffset(saved.offset) ?? 0,
          scale: normalizeSubtitleScale(saved.scale) ?? 1,
        }
      : none;
  } catch (e) {
    console.warn("failed to load subtitle offset:", e);
    return none;
  }
}

export function setLoadedTiming(room: Room, timing: SubtitleTiming) {
  room.subtitleOffset = timing.offset;
  room.subtitleScale = timing.scale;
}

/** Whether the room has a non-default subtitle timing */
export const hasSubtitleTiming = (room: Room) =>
  room.subtitleOffset !== 0 || room.subtitleScale !== 1;

/**
 * CMD:subtitleOffset: sets the room-wide offset (validated, clamped to ±24 h, rounded to 0.05 s) and keeps the time
 * scale (so ±0.1 s nudges don't undo a drift correction).
 */
function setSubtitleOffset(room: Room, socket: Socket, data: unknown) {
  const offset = normalizeSubtitleOffset(data);
  if (offset !== undefined) {
    commitSubtitleTiming(room, socket, { offset, scale: room.subtitleScale });
  }
}

/**
 * CMD:subtitleTiming {offset, scale, auto?}: sets both (scale 0.9–1.1); Reset sends {offset: 0, scale: 1}. `auto`:
 * the result of someone's auto-sync wand, announced as a `subtitleAutoSync` chat line.
 */
function setSubtitleTiming(room: Room, socket: Socket, data: unknown) {
  const timing = parseSubtitleTiming(data);
  if (timing) {
    const auto = (data as { auto?: unknown }).auto === true;
    commitSubtitleTiming(room, socket, timing, auto);
  }
}

/**
 * A timing set by a person (by hand, or with their auto-sync wand: `auto`): tells the others
 * (REC:subtitleOffset {offset, scale, actor, auto?}), saves it for this video, and announces it in chat once it stops
 * changing (a `subtitleAutoSync` line when the last change was the wand's).
 */
function commitSubtitleTiming(
  room: Room,
  socket: Socket,
  timing: SubtitleTiming,
  auto = false,
) {
  setLoadedTiming(room, timing);
  room.subtitleSync.manualOffset();
  socket.broadcast.emit("REC:subtitleOffset", {
    ...timing,
    actor: room.getActor(socket),
    ...(auto ? { auto: true } : {}),
  });
  saveCurrentSubtitleTiming(room);
  clearTimeout(room.subtitleOffsetChatTimer);
  room.subtitleOffsetChatTimer = setTimeout(() => {
    room.addChatMessage(socket, {
      id: socket.clientId,
      cmd: auto ? "subtitleAutoSync" : "subtitleOffset",
      msg: subtitleTimingChatMsg({
        offset: room.subtitleOffset,
        scale: room.subtitleScale,
      }),
    });
  }, Room.SUBTITLE_OFFSET_CHAT_DELAY_MS);
}

/** Saves the room's timing for the current video (when it has a stable key) */
function saveCurrentSubtitleTiming(room: Room) {
  const key = subtitleOffsetKey(room.video, room.videoMeta);
  if (key) {
    try {
      saveSubtitleTiming(room.db, key, {
        offset: room.subtitleOffset,
        scale: room.subtitleScale,
      });
    } catch (e) {
      console.warn("failed to save subtitle offset:", e);
    }
  }
}

/**
 * CMD:subtitleSync (room auto-sync, subtitleAutoSync.ts): grants one viewer the job per (video, subtitle), applies
 * its result room-wide (REC:subtitleOffset with `auto`, saved like a manual offset, a `subtitleAutoSync` chat line)
 * unless the offset was set by hand, and tells everyone (REC:subtitleSync).
 */
function subtitleSyncCommand(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseSubtitleSyncCommand(raw);
  if (!cmd) {
    return;
  }
  const ns = room.io.of(room.roomId);
  const ctx = {
    enabled: room.roomSettings.autoSyncSubtitles,
    video: room.video,
    now: Date.now(),
  };
  const by = room.getActor(socket);
  const base = { video: cmd.video, key: cmd.key };
  if (cmd.action === "claim") {
    const outcome = room.subtitleSync.claim(socket.clientId, cmd, ctx);
    if (outcome.granted) {
      ns.emit("REC:subtitleSync", { status: "running", ...base, by });
    } else {
      socket.emit("REC:subtitleSync", {
        status: "denied",
        ...base,
        reason: outcome.reason,
      });
    }
    return;
  }
  if (cmd.action === "failed") {
    if (room.subtitleSync.failed(socket.clientId, cmd)) {
      ns.emit("REC:subtitleSync", { status: "released", ...base });
    } else if (room.subtitleSync.isDone(cmd.key)) {
      ns.emit("REC:subtitleSync", { status: "done", ...base, offset: null });
    }
    return;
  }
  const outcome = room.subtitleSync.result(socket.clientId, cmd, ctx);
  if (!outcome) {
    return;
  }
  const offset =
    outcome.apply && cmd.offset !== null
      ? normalizeSubtitleOffset(cmd.offset)
      : undefined;
  const scale = normalizeSubtitleScale(cmd.scale ?? 1);
  if (offset !== undefined && scale !== undefined) {
    setLoadedTiming(room, { offset, scale });
    ns.emit("REC:subtitleOffset", { offset, scale, actor: by, auto: true });
    saveCurrentSubtitleTiming(room);
    room.addChatMessage(socket, {
      id: socket.clientId,
      cmd: "subtitleAutoSync",
      msg: subtitleTimingChatMsg({ offset, scale }),
    });
  }
  const applied = offset !== undefined && scale !== undefined;
  ns.emit("REC:subtitleSync", {
    status: "done",
    ...base,
    by,
    offset: applied ? offset : null,
    ...(applied && scale !== 1 ? { scale } : {}),
  });
}

/**
 * Tells everyone that running auto-sync jobs ended without a result (the claimer left, or 3 min passed):
 * `released` (others try again) or, out of attempts, a final `done` with no offset. Clients clear "X is syncing…".
 */
export function announceSubtitleSyncEnds(room: Room, ends: SubtitleSyncEnd[]) {
  const video = room.subtitleSync.getVideo();
  if (!video) {
    return;
  }
  for (const { key, status } of ends) {
    room.io
      .of(room.roomId)
      .emit(
        "REC:subtitleSync",
        status === "released"
          ? { status, video, key }
          : { status, video, key, offset: null },
      );
  }
}

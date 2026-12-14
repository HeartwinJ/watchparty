// Episode segments (catalog videos with VideoMeta; lookups and the tracker are ../episodeSegments.ts): looks up the
// current video's intro/recap/credits timestamps and handles CMD:episodeSkip.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { parseEpisodeSkipCommand } from "../episodeSegments.ts";
import { endIntroSkip, seekVideo, undoIntroSkip } from "./playback.ts";
import type { SocketHandlers } from "./types.ts";

export function registerEpisodeSegmentHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:episodeSkip", (data: unknown) => {
    if (room.episodeLimiter.allow(socket.id)) {
      episodeSkip(room, socket, data);
    }
  });
}

/** An intro starting this close to 0 (seconds) replaces a still-fresh fixed skip directly, without going back to 0 */
const INTRO_AT_START_SEC = 3;

/**
 * Looks up the current video's segments (catalog videos only, i.e. with VideoMeta) and sends them to everyone,
 * unless the room has moved on to another video (or other metadata) meanwhile. Safe to call again: a lookup runs once
 * per video. Timestamps with an intro (or IntroDB's confirmed "no intro") replace a still-fresh fixed skip: an intro
 * at the very start is skipped straight away (the room goes from the fixed point to its end), otherwise the room goes
 * back to 0 and the real intro is skipped when players reach it.
 */
export function loadEpisodeSegments(room: Room) {
  const service = Room.episodeSegments;
  const video = room.video;
  const metaId = room.videoMeta?.id;
  if (!service || !video || !metaId || !room.episodes.request(video, metaId)) {
    return;
  }
  service.lookup(metaId).then(
    (found) => {
      if (
        room.destroyed ||
        !found ||
        room.video !== video ||
        room.videoMeta?.id !== metaId ||
        !room.episodes.arrive(video, found)
      ) {
        return;
      }
      const snapshot = room.episodes.snapshot();
      if (snapshot) {
        room.io.of(room.roomId).emit("REC:episodeSegments", snapshot);
      }
      if (
        (room.episodes.hasIntro || room.episodes.noIntro) &&
        room.introSkip.timestampsArrived(video, room.videoTS)
      ) {
        const atStart = snapshot?.segments.find(
          (s) => s.kind === "intro" && s.start <= INTRO_AT_START_SEC,
        );
        const seg =
          atStart && room.roomSettings.skipIntro
            ? room.episodes.skipIf(atStart.id, () => true)
            : null;
        if (seg) {
          endIntroSkip(room);
          room.history.setIntroSkip(video, 0);
          skipTo(room, seg, false);
          room.history.save(room.historySnapshot());
          if (!room.paused) {
            // A fixed start past the end of the video may have left players paused at its end
            room.io.of(room.roomId).emit("REC:play", room.video);
          }
        } else {
          undoIntroSkip(room);
        }
      }
    },
    (e) => {
      room.episodes.failed(metaId);
      console.warn("Episode segments lookup failed:", String(e?.message));
    },
  );
}

/** CMD:duration: resolves segments that run to the end (credits) and resends them if that changed anything */
export function episodeDuration(room: Room, raw: unknown) {
  if (room.episodes.setDuration(room.video, raw)) {
    room.io
      .of(room.roomId)
      .emit("REC:episodeSegments", room.episodes.snapshot());
  }
}

/**
 * CMD:episodeSkip. `{id}`: a player reached an intro while the room skips intros; the first report skips everyone to
 * its end (no chat line, the notice says it). `{id, manual: true}`: someone pressed "Skip intro"/"Skip recap" (anyone
 * may, like a seek; a chat line says who). `{id, action: "undo"}`: watch it after all: never auto-skipped again for
 * this video, and everyone goes back to its start like a normal seek. Credits are never skipped here.
 */
function episodeSkip(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseEpisodeSkipCommand(raw);
  if (!cmd || !room.video) {
    return;
  }
  const ns = room.io.of(room.roomId);
  if (cmd.action === "undo") {
    const seg = room.episodes.undo(cmd.id);
    if (!seg) {
      return;
    }
    ns.emit("REC:episodeSegments", room.episodes.snapshot());
    ns.emit("REC:episodeSkip", null);
    seekVideo(room, socket, seg.start);
    socket.emit("REC:seek", seg.start);
    return;
  }
  const seg = room.episodes.skipIf(
    cmd.id,
    (s) =>
      cmd.manual
        ? s.kind === "intro" || s.kind === "recap"
        : s.kind === "intro" && room.roomSettings.skipIntro,
    Date.now(),
    cmd.manual,
  );
  if (!seg) {
    return;
  }
  skipTo(room, seg, cmd.manual);
  if (cmd.manual) {
    room.addChatMessage(socket, {
      id: socket.clientId,
      cmd: "episodeSkip",
      msg: seg.kind,
    });
  }
  room.history.save(room.historySnapshot());
}

/** Skips everyone to the end of `seg` like a seek without a chat line, and shows the "Skipped intro" notice */
function skipTo(room: Room, seg: EpisodeSegment, manual: boolean) {
  const ns = room.io.of(room.roomId);
  room.introSkip.interact();
  room.videoTS = seg.end;
  room.nextEpisode.seek(seg.end);
  room.tsMap = {};
  room.ignoreTsUntil = Date.now() + 1000;
  ns.emit("REC:tsMap", room.tsMap);
  ns.emit("REC:seek", seg.end);
  const info: EpisodeSkipInfo = {
    id: seg.id,
    kind: seg.kind,
    start: seg.start,
    end: seg.end,
    manual,
  };
  ns.emit("REC:episodeSkip", info);
}

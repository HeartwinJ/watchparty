// Episode segments (catalog videos with VideoMeta; lookups and the tracker are ../episodeSegments.ts): looks up the
// current video's intro/recap/credits timestamps and handles CMD:episodeSkip.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { parseEpisodeSkipCommand } from "../episodeSegments.ts";
import { seekVideo, undoIntroSkip } from "./playback.ts";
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

/**
 * Looks up the current video's segments (catalog videos only, i.e. with VideoMeta) and sends them to everyone,
 * unless the room has moved on to another video (or other metadata) meanwhile. Safe to call again: a lookup runs once
 * per video. Timestamps with an intro (or IntroDB's confirmed "no intro") undo a still-fresh fixed skip, so the real
 * intro data takes over.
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
        undoIntroSkip(room);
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
    manual: cmd.manual,
  };
  ns.emit("REC:episodeSkip", info);
  if (cmd.manual) {
    room.addChatMessage(socket, {
      id: socket.clientId,
      cmd: "episodeSkip",
      msg: seg.kind,
    });
  }
  room.history.save(room.historySnapshot());
}

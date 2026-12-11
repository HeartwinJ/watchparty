// SponsorBlock (YouTube only; segments and skips are tracked by ../sponsorBlock.ts): looks up the current video's
// segments and handles CMD:sponsorSkip.
import type { Socket } from "socket.io";
import { Room } from "../room.ts";
import { parseSponsorSkipCommand } from "../sponsorBlock.ts";
import { getYoutubeVideoID } from "../utils/youtube.ts";
import { seekVideo } from "./playback.ts";
import type { SocketHandlers } from "./types.ts";

export function registerSponsorBlockHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:sponsorSkip", (data: unknown) => {
    if (room.sponsorLimiter.allow(socket.id)) {
      sponsorSkip(room, socket, data);
    }
  });
}

/**
 * Looks up the current video's SponsorBlock segments (YouTube only, while the room skips any category) and sends
 * them to everyone, unless the room has moved on to another video meanwhile.
 */
export function loadSponsorSegments(room: Room) {
  const service = Room.sponsorBlock;
  const video = room.video;
  const id = video ? getYoutubeVideoID(video) : "";
  if (
    !service ||
    !id ||
    !room.roomSettings.sponsorBlock.length ||
    room.sponsor.loaded
  ) {
    return;
  }
  service.segments(id).then(
    (segments) => {
      if (
        !room.destroyed &&
        segments.length &&
        room.sponsor.load(video, segments)
      ) {
        room.io
          .of(room.roomId)
          .emit("REC:sponsorSegments", room.sponsor.snapshot());
      }
    },
    (e) => console.warn("SponsorBlock lookup failed:", String(e?.message)),
  );
}

/**
 * CMD:sponsorSkip. `{uuid}`: a player reached a segment; the first report skips everyone to its end (no chat line,
 * the notice says it). `{action: "undo", uuid}`: watch it after all: never skipped again for this video, and
 * everyone goes back to its start like a normal seek.
 */
function sponsorSkip(room: Room, socket: Socket, raw: unknown) {
  const cmd = parseSponsorSkipCommand(raw);
  if (!cmd || !room.video) {
    return;
  }
  const ns = room.io.of(room.roomId);
  if (cmd.action === "undo") {
    const seg = room.sponsor.undo(cmd.uuid);
    if (!seg) {
      return;
    }
    ns.emit("REC:sponsorSegments", room.sponsor.snapshot());
    ns.emit("REC:sponsorSkip", null);
    seekVideo(room, socket, seg.start);
    socket.emit("REC:seek", seg.start);
    return;
  }
  const seg = room.sponsor.skip(cmd.uuid, room.roomSettings.sponsorBlock);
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
  const info: SponsorSkipInfo = {
    uuid: seg.uuid,
    category: seg.category,
    start: seg.start,
    end: seg.end,
  };
  ns.emit("REC:sponsorSkip", info);
  room.history.save(room.historySnapshot());
}

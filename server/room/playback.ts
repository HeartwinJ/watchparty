// Playback and sync: hosting a video, play/pause/seek, speed, loop, drift reports (CMD:ts), the duration (history,
// intro skip), the current video's metadata and playback issues. Intro skip's room effects live here too (the
// tracker is ../introSkip.ts); host changes themselves are Room.cmdHost.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import { expandYouTubeLink } from "../utils/youtube.ts";
import {
  canonicalYouTubeUrl,
  isYouTubeListOrPage,
} from "../utils/youtubeUrl.ts";
import { parsePlaybackIssue, parseVideoMetaCommand } from "../videoMeta.ts";
import { queueVideos } from "./queue.ts";
import { episodeDuration, loadEpisodeSegments } from "./episodeSegments.ts";
import { applyReadyCheck } from "./readyCheck.ts";
import { loadSubtitleTiming, setLoadedTiming } from "./subtitles.ts";
import type { SocketHandlers } from "./types.ts";

export function registerPlaybackHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  // "" stops the video (and leaves the queue)
  on("CMD:host", (data: unknown) =>
    typeof data === "string" ? startHosting(room, socket, data) : undefined,
  );
  on("CMD:play", () => {
    playVideo(room, socket);
  });
  on("CMD:pause", () => {
    pauseVideo(room, socket);
  });
  on("CMD:seek", (data: unknown) => {
    seekVideo(room, socket, data);
  });
  on("CMD:playbackRate", (data: unknown, opts: unknown) => {
    setPlaybackRate(room, socket, data, opts);
  });
  on("CMD:loop", (data: unknown) => {
    setLoop(room, data);
  });
  on("CMD:ts", (data: unknown) => setTimestamp(room, socket, data));
  // The current video's duration in seconds (for the history's finished flag)
  on("CMD:duration", (data: unknown) => {
    room.history.setDuration(room.video, data);
    episodeDuration(room, data);
    if (room.introSkip.duration(room.video, data, room.videoTS) === "undo") {
      undoIntroSkip(room);
    }
  });
  on("CMD:askHost", () => {
    socket.emit("REC:host", room.getHostState());
    // REC:host makes the page forget these
    socket.emit("REC:sponsorSegments", room.sponsor.snapshot());
    socket.emit("REC:episodeSegments", room.episodes.snapshot());
  });
  on("CMD:videoMeta", (data: unknown) => setVideoMeta(room, data));
  on("CMD:playbackIssue", (data: unknown) =>
    reportPlaybackIssue(room, socket, data),
  );
}

function startHosting(room: Room, socket: Socket, data: string) {
  if (!room.floodLimits.allow("video", socket)) {
    return;
  }
  if (isYouTubeListOrPage(data)) {
    return hostYouTubeList(room, socket, data);
  }
  // Pasted YouTube links come in many forms (m., music., no www, Shorts): one form plays everywhere
  room.cmdHost(socket, canonicalYouTubeUrl(data));
}

/** A YouTube playlist link: play the linked (or first) video and queue the rest of the list after it */
async function hostYouTubeList(room: Room, socket: Socket, data: string) {
  const { hostChanges } = room;
  const expanded = await expandYouTubeLink(data);
  if (room.destroyed || !socket.connected || room.hostChanges !== hostChanges) {
    // Room deleted, or they left (or were kicked), or someone chose another video during the lookup: that one stays
    return;
  }
  if (!expanded) {
    room.cmdHost(socket, canonicalYouTubeUrl(data));
    return;
  }
  if ("error" in expanded) {
    socket.emit("errorMessage", expanded.error);
    return;
  }
  const [first, ...rest] = expanded.videos;
  room.cmdHost(socket, first.url);
  room.history.setHint(first.url, first);
  queueVideos(room, socket, rest, expanded.title);
}

function playVideo(room: Room, socket: Socket) {
  if (!room.video) {
    return;
  }
  applyReadyCheck(room, room.readyCheck.cancel(Date.now()));
  room.introSkip.interact();
  socket.broadcast.emit("REC:play", room.video, room.getActor(socket));
  const chatMsg = {
    id: socket.clientId,
    cmd: "play",
    msg: room.tsMap[socket.clientId]?.toString(),
  };
  room.paused = false;
  room.addChatMessage(socket, chatMsg);
}

function pauseVideo(room: Room, socket: Socket) {
  if (!room.video) {
    return;
  }
  applyReadyCheck(room, room.readyCheck.cancel(Date.now()));
  room.introSkip.interact();
  socket.broadcast.emit("REC:pause", room.getActor(socket));
  const chatMsg = {
    id: socket.clientId,
    cmd: "pause",
    msg: room.tsMap[socket.clientId]?.toString(),
  };
  room.paused = true;
  room.addChatMessage(socket, chatMsg);
  room.history.save(room.historySnapshot());
}

export function seekVideo(room: Room, socket: Socket, data: unknown) {
  // Must be a real number: Number(null), Number("") etc. would silently become 0, and
  // NaN/Infinity serialize to null and break clients
  if (!room.video || typeof data !== "number" || !Number.isFinite(data)) {
    return;
  }
  room.videoTS = data;
  room.history.seeked(room.video);
  room.nextEpisode.seek(data);
  // Someone picked a position (e.g. "Watch from start"): the skip is over, and positions count as watched again
  room.history.setIntroSkip(room.video, 0);
  endIntroSkip(room);
  // Forget everyone's old positions: otherwise drift correction pulls the room back to where it was
  room.tsMap = {};
  room.ignoreTsUntil = Date.now() + 1000;
  room.io.of(room.roomId).emit("REC:tsMap", room.tsMap);
  socket.broadcast.emit("REC:seek", data);
  const chatMsg = { id: socket.clientId, cmd: "seek", msg: data?.toString() };
  room.addChatMessage(socket, chatMsg);
  room.history.save(room.historySnapshot());
}

/**
 * `opts.hold`: a temporary change while someone holds Space (2× and, with `opts.end`, back), which posts no chat line.
 * The room goes back to the speed from before once everyone holding has let go or left.
 */
function setPlaybackRate(
  room: Room,
  socket: Socket,
  data: unknown,
  opts?: unknown,
) {
  // Browsers only support rates in roughly this range, anything else is garbage
  if (
    typeof data !== "number" ||
    !Number.isFinite(data) ||
    data < 0.0625 ||
    data > 16
  ) {
    return;
  }
  const { hold, end } = (opts ?? {}) as Record<string, unknown>;
  if (hold === true) {
    // Older pages don't send `end`: the second hold in a row from the same person is their release
    if (end === true || room.rateHold?.holders.has(socket.clientId)) {
      endRateHold(room, socket.clientId);
      return;
    }
    room.rateHold ??= { holders: new Set(), rate: room.playbackRate };
    room.rateHold.holders.add(socket.clientId);
  } else {
    // Someone chose a speed: that one stays when a hold ends
    room.rateHold = null;
  }
  room.playbackRate = data;
  room.io.of(room.roomId).emit("REC:playbackRate", data);
  if (hold === true) {
    return;
  }
  const chatMsg = {
    id: socket.clientId,
    cmd: "playbackRate",
    msg: data?.toString(),
  };
  room.addChatMessage(socket, chatMsg);
}

/** Someone let go of Space, or left while holding it */
export function endRateHold(room: Room, clientId: string) {
  const held = room.rateHold;
  if (!held?.holders.delete(clientId) || held.holders.size) {
    return;
  }
  room.rateHold = null;
  room.playbackRate = held.rate;
  room.io.of(room.roomId).emit("REC:playbackRate", held.rate);
}

function setLoop(room: Room, data: unknown) {
  if (typeof data !== "boolean") {
    return;
  }
  room.loop = data;
  room.io.of(room.roomId).emit("REC:loop", data);
}

function setTimestamp(room: Room, socket: Socket, data: unknown) {
  if (typeof data !== "number" || !Number.isFinite(data)) {
    return;
  }
  // Prevent lagging TS updates from the old video (or from before a seek) from messing up our timestamps
  if (Date.now() < room.ignoreTsUntil) {
    return;
  }
  // This is negative for live streams, so allow overwriting
  // Otherwise, only increment this value to prevent a lagging viewer from holding up the room state
  if (data < 0 || data > room.videoTS) {
    room.videoTS = data;
  }
  if (data < 0) {
    // A live stream: room time is relative to the live edge, so a skip had no effect; hide the notice
    endIntroSkip(room);
  }
  // Normalize the received TS based on how long since the last tsMap emit
  // Later sends will have higher values so subtract the difference
  // Add 1 as we will emit 1 second from the last one
  const timeSinceTsMap = Date.now() - room.lastTsMap;
  room.tsMap[socket.clientId] = data - timeSinceTsMap / 1000 + 1;
  room.nextEpisode.tick(room.videoTS);
}

/** Forgets the current video's skip and hides everyone's "Skipped intro" notice */
export function endIntroSkip(room: Room) {
  if (room.introSkip.clear()) {
    room.io.of(room.roomId).emit("REC:introSkip", null);
  }
}

/**
 * The skipped video turned out too short (CMD:duration), or real intro timestamps arrived (room/episodeSegments.ts),
 * before anyone touched playback: everyone back to 0, like a host change (reports from the skip point are ignored for
 * a second), without a chat line.
 */
export function undoIntroSkip(room: Room) {
  endIntroSkip(room);
  room.history.setIntroSkip(room.video, 0);
  room.history.seeked(room.video);
  room.videoTS = 0;
  room.nextEpisode.seek(0);
  room.tsMap = {};
  room.ignoreTsUntil = Date.now() + 1000;
  // Players that started past the end may still report that start as "ended"
  room.ignoreEnded = { url: room.video, until: Date.now() + 1000 };
  const ns = room.io.of(room.roomId);
  ns.emit("REC:tsMap", room.tsMap);
  ns.emit("REC:seek", 0);
  if (!room.paused) {
    // A start past the end of the video left players paused at its end ("ended"): resume them
    ns.emit("REC:play", room.video);
  }
}

// CMD:videoMeta {url, meta}: describes the current video. Ignored unless `url` is still the room's video, so a
// late message can't attach metadata to something else. Cleared by cmdHost whenever the video changes.
function setVideoMeta(room: Room, raw: unknown) {
  const data = parseVideoMetaCommand(raw);
  if (!data || !room.video || data.url !== room.video) {
    return;
  }
  room.videoMeta = data.meta;
  room.io.of(room.roomId).emit("REC:videoMeta", room.videoMeta);
  room.history.metaAttached(room.historySnapshot());
  room.usage.metaAttached(room.roomId, room.video, room.videoMeta);
  // The metadata gives the video a stable identity, so restore the offset saved for this title/episode
  const timing = loadSubtitleTiming(room, room.video, room.videoMeta);
  room.subtitleSync.offsetLoaded(timing.offset !== 0 || timing.scale !== 1);
  if (
    timing.offset !== room.subtitleOffset ||
    timing.scale !== room.subtitleScale
  ) {
    setLoadedTiming(room, timing);
    room.io.of(room.roomId).emit("REC:subtitleOffset", timing);
  }
  loadEpisodeSegments(room);
}

// CMD:playbackIssue {reason}: this viewer's browser can't play the video. Rate limited, then shown to everyone.
function reportPlaybackIssue(room: Room, socket: Socket, raw: unknown) {
  const reason = parsePlaybackIssue(raw);
  if (!reason || !room.video || !room.issueLimiter.allow(socket.clientId)) {
    return;
  }
  const issue: PlaybackIssue = {
    userId: socket.clientId,
    name: room.nameMap[socket.clientId] || "Someone",
    reason,
  };
  room.io.of(room.roomId).emit("REC:playbackIssue", issue);
}

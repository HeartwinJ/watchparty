// The queue (playlist): CMD:playlistNext/Add/Play/Move/Delete, and Pick together's "Play now" for a queued item.
import type { Socket } from "socket.io";
import type { Room } from "../room.ts";
import {
  expandYouTubeLink,
  fetchYoutubeVideo,
  getYoutubeVideoID,
} from "../utils/youtube.ts";
import { canonicalYouTubeUrl } from "../utils/youtubeUrl.ts";
import { parsePlaylistAdd } from "../videoMeta.ts";
import type { SocketHandlers } from "./types.ts";

/** Videos in a room's queue at most: the whole list is saved and sent to everyone on every change */
export const QUEUE_MAX = 500;

/** How long an add waits for earlier ones whose YouTube lookup is still running (ms) */
const ADD_ORDER_WAIT_MS = 5000;

/**
 * Keeps adds in the order they arrived although their lookups finish in any order: call it when the add arrives, await
 * `ready` after the lookup and call `done` once it's in the queue (or won't be). A lookup that hangs holds up later
 * adds for ADD_ORDER_WAIT_MS at most; it's added whenever it does finish.
 */
function takeTurn(room: Room) {
  const before = room.queueTurn;
  let done = () => {};
  room.queueTurn = new Promise((resolve) => (done = resolve));
  let timer: NodeJS.Timeout | undefined;
  const ready = Promise.race([
    before,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ADD_ORDER_WAIT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  return { ready, done };
}

/** Whether the queue is full; says so to who wanted to add something */
export function queueIsFull(room: Room, socket: Socket | null) {
  if (room.playlist.length < QUEUE_MAX) {
    return false;
  }
  socket?.emit("errorMessage", `The queue is full (${QUEUE_MAX} videos)`);
  return true;
}

export function registerQueueHandlers(
  room: Room,
  { socket, on }: SocketHandlers,
) {
  on("CMD:playlistNext", (data: unknown) => {
    if (typeof data === "string") {
      playlistNext(room, data);
    }
  });
  on("CMD:playlistAdd", (data: unknown) => {
    playlistAddCommand(room, socket, data);
  });
  on("CMD:playlistPlay", (data: unknown) => {
    playlistPlay(room, socket, data);
  });
  on("CMD:playlistMove", (data: unknown) => {
    playlistMove(room, data);
  });
  on("CMD:playlistDelete", (data: unknown) => {
    playlistDelete(room, data);
  });
}

/** Pick together's "Play now" for a queue item: takes it out of the queue and plays it (false when it's gone) */
export function playQueueItem(room: Room, url: string, by: string): boolean {
  const index = room.playlist.findIndex((v) => v.url === url);
  if (index === -1) {
    return false;
  }
  playAt(room, index, room.socketOf(by) ?? null);
  return true;
}

/**
 * CMD:playlistPlay {index, url}: takes an item out of the queue and plays it, in one step: when two people press Play
 * now on it, the second one finds another item at `index` and changes nothing.
 */
function playlistPlay(room: Room, socket: Socket, raw: unknown) {
  const { index, url } = (raw ?? {}) as Record<string, unknown>;
  if (
    url !== undefined &&
    isItemAt(room, index, url) &&
    room.floodLimits.allow("video", socket)
  ) {
    playAt(room, index, socket);
  }
}

/**
 * Whether `index` is a valid queue index, and still that of the item the sender meant: the queue may have changed
 * before the command arrived. Older pages don't send the `url`.
 */
function isItemAt(room: Room, index: unknown, url: unknown): index is number {
  // splice() treats NaN as 0 and negatives as offsets from the end, so be strict
  return (
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < room.playlist.length &&
    (url === undefined || room.playlist[index].url === url)
  );
}

function playAt(room: Room, index: number, socket: Socket | null) {
  const [item] = room.playlist.splice(index, 1);
  room.io.of(room.roomId).emit("playlist", room.playlist);
  room.cmdHost(socket, item.url, item.meta ?? null, {
    via: "queue",
    name: item.name,
    duration: item.duration,
  });
  room.history.setHint(item.url, item);
}

/** `data`: the URL that just ended; null (or "") advances whatever is playing */
export function playlistNext(room: Room, data: string | null) {
  // Clients pass the URL that just ended. If it isn't the current video, the playlist already advanced (another
  // viewer's report, or one lagging from before a host change): ignore it. A video that ends within its first
  // second still advances; only a report for the same URL right after it was hosted again (or an undone intro
  // skip) can't be told apart from a stale one, and is ignored for a second.
  // Nothing playing (someone pressed Stop video): what ended is that video, and the queue waits for someone.
  if (data && !(room.video && isSameVideo(data, room.video))) {
    return;
  }
  if (
    data &&
    room.ignoreEnded &&
    Date.now() < room.ignoreEnded.until &&
    isSameVideo(data, String(room.ignoreEnded.url))
  ) {
    return;
  }
  if (data) {
    // Clients send the URL that just ended
    room.history.markEnded(room.video);
  }
  const next = room.playlist.shift();
  room.io.of(room.roomId).emit("playlist", room.playlist);
  if (next) {
    room.cmdHost(null, next.url, next.meta ?? null, {
      via: "queue",
      name: next.name,
      duration: next.duration,
    });
    room.history.setHint(next.url, next);
  }
}

/**
 * Room.playlistAdd: adds a URL to the queue (CMD:playlistAdd, POST /createRoom's playlist, Watch later). `claim` runs
 * right before it's added, after the lookup and the checks: when it returns false, nothing is added.
 */
export async function playlistAdd(
  room: Room,
  socket: Socket | null,
  data: string,
  extra?: { name: string | null; img: string | null; meta: VideoMeta | null },
  claim?: () => boolean,
) {
  const turn = takeTurn(room);
  try {
    await addInTurn(room, socket, data, extra, turn.ready, claim);
  } finally {
    turn.done();
  }
}

async function addInTurn(
  room: Room,
  socket: Socket | null,
  data: string,
  extra:
    | { name: string | null; img: string | null; meta: VideoMeta | null }
    | undefined,
  ready: Promise<void>,
  claim?: () => boolean,
) {
  if (typeof data !== "string" || !data || data.length > 20000) {
    return;
  }
  data = canonicalYouTubeUrl(data);
  const youtubeVideoId = getYoutubeVideoID(data);
  const item: PlaylistVideo = {
    name: extra?.name || data,
    channel: extra?.meta ? "Movies & Shows" : "Video URL",
    duration: 0,
    url: data,
    type: "file",
    ...(extra?.img ? { img: extra.img } : {}),
    ...(extra?.meta ? { meta: extra.meta } : {}),
  };
  let video: PlaylistVideo | null = null;
  try {
    if (youtubeVideoId) {
      video = await fetchYoutubeVideo(youtubeVideoId);
    }
  } catch (e) {
    // Failed to fetch YouTube video info but can still add the URL
    console.warn(e);
  }
  await ready;
  if (room.destroyed || socket?.connected === false) {
    // Deleted or unloaded, or they left (or were kicked), while the YouTube lookup ran
    return;
  }
  if (queueIsFull(room, socket) || claim?.() === false) {
    return;
  }
  if (video) {
    room.playlist.push(video);
  } else {
    room.playlist.push(item);
  }
  room.io.of(room.roomId).emit("playlist", room.playlist);
  const clientId = socket?.clientId;
  if (clientId) {
    const chatMsg = {
      id: clientId,
      cmd: "playlistAdd",
      msg: data,
    };
    room.addChatMessage(socket, chatMsg);
  }
  if (!room.video) {
    playlistNext(room, null);
  }
}

/** CMD:playlistDelete {index, url}, or a bare index (older pages) */
function playlistDelete(room: Room, raw: unknown) {
  const { index, url } = (
    typeof raw === "number" ? { index: raw } : (raw ?? {})
  ) as Record<string, unknown>;
  if (!isItemAt(room, index, url)) {
    return;
  }
  room.playlist.splice(index, 1);
  room.io.of(room.roomId).emit("playlist", room.playlist);
}

/** CMD:playlistMove {index, toIndex, url} (older pages: without the url) */
function playlistMove(room: Room, raw: unknown) {
  const { index, toIndex, url } = (raw ?? {}) as Record<string, unknown>;
  if (!isItemAt(room, index, url) || !isItemAt(room, toIndex, undefined)) {
    return;
  }
  const [item] = room.playlist.splice(index, 1);
  room.playlist.splice(toIndex, 0, item);
  room.io.of(room.roomId).emit("playlist", room.playlist);
}

// CMD:playlistAdd: a URL string, or {url, name?, img?, meta?} from the source picker. A YouTube playlist link queues
// its videos.
async function playlistAddCommand(room: Room, socket: Socket, raw: unknown) {
  const item = parsePlaylistAdd(raw);
  if (!item) {
    return;
  }
  const turn = takeTurn(room);
  try {
    const expanded = await expandYouTubeLink(item.url);
    if (!expanded) {
      await addInTurn(room, socket, item.url, item, turn.ready);
      return;
    }
    await turn.ready;
    if (room.destroyed || !socket.connected) {
      // Deleted, or they left (or were kicked) during the lookup
      return;
    }
    if ("error" in expanded) {
      socket.emit("errorMessage", expanded.error);
      return;
    }
    queueVideos(room, socket, expanded.videos, expanded.title);
  } finally {
    turn.done();
  }
}

/**
 * Adds a YouTube playlist's videos to the end of the queue at once, with one chat line
 * `{cmd: "playlistAddMany", msg: JSON {count, title}}` (title = the playlist's, may be "").
 */
export function queueVideos(
  room: Room,
  socket: Socket,
  videos: PlaylistVideo[],
  title: string,
) {
  if (!videos.length || queueIsFull(room, socket)) {
    return;
  }
  // What still fits
  videos = videos.slice(0, QUEUE_MAX - room.playlist.length);
  room.playlist.push(...videos);
  room.io.of(room.roomId).emit("playlist", room.playlist);
  room.addChatMessage(socket, {
    id: socket.clientId,
    cmd: "playlistAddMany",
    msg: JSON.stringify({ count: videos.length, title: title.slice(0, 200) }),
  });
  if (!room.video) {
    playlistNext(room, null);
  }
}

/** The same video: the same URL, or the same YouTube video in another URL form */
function isSameVideo(a: string, b: string) {
  if (a === b) {
    return true;
  }
  const aYt = getYoutubeVideoID(a);
  return Boolean(aYt) && aYt === getYoutubeVideoID(b);
}

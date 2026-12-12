// Pure helpers for the Media Session API (media keys, lock screen, headphone buttons, the OS media overlay): what the
// session says about the room's video and which actions it offers. The hook (hooks/useMediaSession.ts) applies them.
import { episodeLabel } from "../nextEpisode/logic";
import { mediaKindLabel, shortMediaTitle } from "../shell/roomInfo";
import { classifyMedia, isWebRTCShare } from "./media";

export interface SessionMetadata {
  title: string;
  artist: string;
  album: string;
  artwork: { src: string }[];
}

/** Every action handler the room may register; all of them are cleared on cleanup */
export const SESSION_ACTIONS = [
  "play",
  "pause",
  "seekbackward",
  "seekforward",
  "seekto",
  "nexttrack",
] as const;
export type SessionAction = (typeof SESSION_ACTIONS)[number];

/** Seconds the seek buttons move, like the player's ←/→ keys */
export const SESSION_SEEK_SEC = 10;

/** Text that must not reach the OS: a URL, or text carrying one (an AIOStreams playback link has a credential) */
const looksLikeUrl = (text: string) => /[a-z][a-z0-9+.-]*:\/\//i.test(text);

const isWebImage = (src: string | null | undefined): src is string =>
  Boolean(src && /^https?:\/\//i.test(src));

/**
 * The session's metadata for the room's video, or null when nothing plays. Title: the AIOStreams title (with the
 * episode code and title as the artist line), else the readable name (`#wp-name=`, proxy display name, file name),
 * never a URL. Album: the room's name. Artwork: the title's poster.
 */
export function sessionMetadata(opts: {
  roomMedia: string;
  videoMeta: VideoMeta | null;
  /** The room's display name for the media (getMediaDisplayName) */
  displayName: string;
  /** The room's name (roomDisplayName) */
  roomName: string;
}): SessionMetadata | null {
  const { roomMedia, videoMeta, displayName, roomName } = opts;
  const kind = classifyMedia(roomMedia);
  if (kind === "none") {
    return null;
  }
  const album = roomName;
  if (kind === "screenshare" || kind === "fileshare") {
    return { title: mediaKindLabel(roomMedia), artist: "", album, artwork: [] };
  }
  if (videoMeta?.title) {
    const episode = [episodeLabel(videoMeta), videoMeta.episodeTitle]
      .filter(Boolean)
      .join(" · ");
    return {
      title: videoMeta.title,
      artist: episode,
      album,
      artwork: isWebImage(videoMeta.poster) ? [{ src: videoMeta.poster }] : [],
    };
  }
  const short = shortMediaTitle(roomMedia, displayName);
  const title =
    short && !looksLikeUrl(short) ? short : mediaKindLabel(roomMedia);
  return { title, artist: "", album, artwork: [] };
}

/** What comes next: the offered next episode (its card's Play now), else the queue's first item (its Play now) */
export function nextTrackKind(opts: {
  playlistLength: number;
  nextEpisodeOffered: boolean;
}): "nextEpisode" | "queue" | null {
  if (opts.nextEpisodeOffered) {
    return "nextEpisode";
  }
  return opts.playlistLength > 0 ? "queue" : null;
}

/**
 * The action handlers to register: none without media or for a ghost (view only); play/pause otherwise (a screen
 * share can't be paused, but its handlers keep the browser from pausing the local stream); seeking only for media
 * with a duration that isn't a share (like the seek bar and the ←/→ keys); next only when something is next.
 */
export function sessionActions(opts: {
  roomMedia: string;
  ghost: boolean;
  /** The player's hasDuration() */
  hasDuration: boolean;
  next: "nextEpisode" | "queue" | null;
}): SessionAction[] {
  const { roomMedia, ghost, hasDuration, next } = opts;
  if (!roomMedia || ghost) {
    return [];
  }
  const actions: SessionAction[] = ["play", "pause"];
  if (hasDuration && !isWebRTCShare(roomMedia)) {
    actions.push("seekbackward", "seekforward", "seekto");
  }
  if (next) {
    actions.push("nexttrack");
  }
  return actions;
}

export interface SessionPosition {
  duration: number;
  position: number;
  playbackRate: number;
}

/**
 * The position state for setPositionState, or null when there is none (no finite duration: live streams, shares,
 * still loading). The position is clamped to the duration and the rate to a positive number, since
 * setPositionState throws otherwise.
 */
export function sessionPosition(opts: {
  duration: number;
  position: number;
  rate: number;
}): SessionPosition | null {
  const { duration, position, rate } = opts;
  if (!Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  const at = Number.isFinite(position) ? position : 0;
  return {
    duration,
    position: Math.min(Math.max(at, 0), duration),
    playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
  };
}

/** How far the OS's own extrapolation may drift from the player before we tell it again (seconds) */
const POSITION_TOLERANCE_SEC = 1;

export interface SentPosition {
  state: SessionPosition | null;
  /** Date.now() when it was sent */
  at: number;
  playing: boolean;
}

/**
 * Whether to send a new position state: the first one, a cleared one, a new duration, rate or play state, or a
 * position that's off from what the OS extrapolates from the last one (a seek, a stall, the drift controller).
 */
export function positionNeedsUpdate(
  last: SentPosition | null,
  next: SessionPosition | null,
  now: number,
  playing: boolean,
): boolean {
  if (!last) {
    return true;
  }
  if (!last.state || !next) {
    return last.state !== next;
  }
  if (
    last.playing !== playing ||
    Math.abs(last.state.duration - next.duration) > 0.5 ||
    Math.abs(last.state.playbackRate - next.playbackRate) > 0.001
  ) {
    return true;
  }
  const elapsed = last.playing
    ? ((now - last.at) / 1000) * last.state.playbackRate
    : 0;
  const expected = Math.min(last.state.position + elapsed, last.state.duration);
  return Math.abs(expected - next.position) > POSITION_TOLERANCE_SEC;
}

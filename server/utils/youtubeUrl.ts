// Recognizing YouTube links. Pure and dependency-free: the client imports this file too (src/utils/utils.ts,
// src/components/App/YouTube.ts), so a link is classified the same way in the browser and on the server.

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
]);

/** Path prefixes that are followed by a video id, e.g. /shorts/ID */
const ID_PATHS = new Set(["shorts", "live", "embed", "v", "e"]);

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const parse = (input: string): URL | null => {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }
    return YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
  } catch {
    return null;
  }
};

/**
 * Whether the link is on YouTube (any of its hosts: www., m., music., no subdomain, youtu.be; http or https), so it
 * plays in the YouTube player rather than the <video> element.
 */
export const isYouTubeUrl = (input: string): boolean => parse(input) !== null;

/**
 * The video id of a YouTube link: watch?v=ID, youtu.be/ID, /shorts/ID, /live/ID, /embed/ID, /v/ID.
 * Undefined for other links and for YouTube pages that aren't a video (a channel, a playlist without v=).
 */
export const youTubeVideoId = (input: string): string | undefined => {
  const url = parse(input);
  if (!url) {
    return undefined;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  let id: string | null | undefined;
  if (url.hostname.toLowerCase() === "youtu.be") {
    id = segments[0];
  } else {
    id = url.searchParams.get("v");
    if (!id && segments.length >= 2 && ID_PATHS.has(segments[0])) {
      id = segments[1];
    }
  }
  return id && VIDEO_ID.test(id) ? id : undefined;
};

/**
 * Rewrites a YouTube video link to https://www.youtube.com/watch?v=ID, so every viewer, the queue and the history
 * see one form of it. Anything else (other links, YouTube pages without a video id) is returned unchanged.
 */
export const canonicalYouTubeUrl = (input: string): string => {
  const id = youTubeVideoId(input);
  return id ? `https://www.youtube.com/watch?v=${id}` : input;
};

const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/;

/** The playlist id (`list=`) of a YouTube link: playlist?list=ID, or watch?v=VIDEO&list=ID. Undefined otherwise. */
export const youTubePlaylistId = (input: string): string | undefined => {
  const id = parse(input)?.searchParams.get("list");
  return id && PLAYLIST_ID.test(id) ? id : undefined;
};

/**
 * Whether a YouTube link needs more than canonicalYouTubeUrl before it can play: it names a playlist, or it isn't a
 * video at all (a channel, the home page). Both would otherwise leave the player on the previous video.
 */
export const isYouTubeListOrPage = (input: string): boolean =>
  isYouTubeUrl(input) &&
  (youTubePlaylistId(input) !== undefined ||
    youTubeVideoId(input) === undefined);

import config from "../config.ts";
import { PT_HOURS_REGEX, PT_MINUTES_REGEX, PT_SECONDS_REGEX } from "./regex.ts";
import { TtlCache } from "../addons/cache.ts";
import {
  canonicalYouTubeUrl,
  isYouTubeListOrPage,
  isYouTubeUrl,
  youTubePlaylistId,
  youTubeVideoId,
} from "./youtubeUrl.ts";
import { parsePlaylistPage, type PlaylistPage } from "./youtubePlaylistPage.ts";

/**
 * Minimal fetch-based client for the YouTube Data API v3 (search, videos, playlistItems).
 * Every call returns empty results when no YOUTUBE_API_KEY is configured.
 */

const API_BASE = "https://www.googleapis.com/youtube/v3/";

interface YtSnippet {
  title?: string;
  channelTitle?: string;
  thumbnails?: { default?: { url?: string } };
  resourceId?: { videoId?: string };
}
interface YtSearchItem {
  id?: { videoId?: string };
  snippet?: YtSnippet;
}
interface YtVideo {
  id?: string;
  snippet?: YtSnippet;
  contentDetails?: { duration?: string };
}
interface YtPlaylistItem {
  snippet?: YtSnippet;
}
interface YtPlaylist {
  snippet?: { title?: string };
}

// Overridable for tests
let fetchFn: typeof fetch = (...args) => fetch(...args);
let apiKey = config.YOUTUBE_API_KEY;
export function setYoutubeClient(opts: {
  fetchFn?: typeof fetch;
  apiKey?: string;
}) {
  if (opts.fetchFn) {
    fetchFn = opts.fetchFn;
  }
  if (opts.apiKey !== undefined) {
    apiKey = opts.apiKey;
  }
}

async function ytGet<T>(
  resource: string,
  params: Record<string, string>,
): Promise<T[] | null> {
  return (await ytPage<T>(resource, params))?.items ?? null;
}

async function ytPage<T>(
  resource: string,
  params: Record<string, string>,
): Promise<{ items: T[]; nextPageToken?: string } | null> {
  if (!apiKey) {
    return null;
  }
  const url = new URL(resource, API_BASE);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  url.searchParams.set("key", apiKey);
  const resp = await fetchFn(url, { signal: AbortSignal.timeout(10000) });
  if (!resp.ok) {
    // Don't include the URL, it contains the API key
    throw new Error(`YouTube API ${resource} failed: ${resp.status}`);
  }
  const data = (await resp.json()) as {
    items?: T[];
    nextPageToken?: string;
  };
  return { items: data.items ?? [], nextPageToken: data.nextPageToken };
}

export const mapYoutubeSearchResult = (video: YtSearchItem): PlaylistVideo => {
  return {
    channel: video.snippet?.channelTitle ?? "",
    url: "https://www.youtube.com/watch?v=" + video?.id?.videoId,
    name: video.snippet?.title ?? "",
    img: video.snippet?.thumbnails?.default?.url ?? "",
    duration: 0,
    type: "youtube",
  };
};

export const mapYoutubeListResult = (video: YtVideo): PlaylistVideo => {
  return {
    url: "https://www.youtube.com/watch?v=" + video.id,
    name: video.snippet?.title ?? "",
    img: video.snippet?.thumbnails?.default?.url ?? "",
    channel: video.snippet?.channelTitle ?? "",
    duration: getVideoDuration(video.contentDetails?.duration ?? ""),
    type: "youtube",
  };
};

export const mapYoutubePlaylistResult = (
  item: YtPlaylistItem,
): PlaylistVideo => {
  return {
    url: "https://www.youtube.com/watch?v=" + item.snippet?.resourceId?.videoId,
    name: item.snippet?.title ?? "",
    img: item.snippet?.thumbnails?.default?.url ?? "",
    channel: item.snippet?.channelTitle ?? "",
    duration: 0,
    type: "youtube",
  };
};

/** GET /youtube's `q`: a non-blank string of at most 500 characters, else undefined (400 invalid_params) */
export const parseYoutubeQuery = (raw: unknown): string | undefined =>
  typeof raw === "string" && raw.trim() && raw.length <= 500 ? raw : undefined;

export const searchYoutube = async (
  query: string,
): Promise<PlaylistVideo[]> => {
  const items = await ytGet<YtSearchItem>("search", {
    part: "snippet",
    type: "video",
    maxResults: "25",
    q: query,
  });
  return items?.map(mapYoutubeSearchResult) ?? [];
};

export const youtubePlaylist = async (
  playlistId: string,
): Promise<PlaylistVideo[]> => {
  const items = await ytGet<YtPlaylistItem>("playlistItems", {
    part: "snippet",
    playlistId,
    maxResults: "50", // API maximum
  });
  return items?.map(mapYoutubePlaylistResult) ?? [];
};

export const fetchYoutubeVideo = async (
  id: string,
): Promise<PlaylistVideo | null> => {
  const items = await ytGet<YtVideo>("videos", {
    part: "snippet,contentDetails",
    id,
  });
  const top = items?.[0];
  return top ? mapYoutubeListResult(top) : null;
};

/** The video id of a YouTube link in any of its forms (see youtubeUrl.ts) */
export const getYoutubeVideoID = (url: string) => youTubeVideoId(url);

export const getVideoDuration = (string: string): number => {
  if (!string) {
    return 0;
  }
  const hoursParts = PT_HOURS_REGEX.exec(string);
  const minutesParts = PT_MINUTES_REGEX.exec(string);
  const secondsParts = PT_SECONDS_REGEX.exec(string);

  const hours = hoursParts ? parseInt(hoursParts[1]) : 0;
  const minutes = minutesParts ? parseInt(minutesParts[1]) : 0;
  const seconds = secondsParts ? parseInt(secondsParts[1]) : 0;

  const totalSeconds = seconds + minutes * 60 + hours * 60 * 60;
  return totalSeconds;
};

export const isYouTube = isYouTubeUrl;

/** At most this many videos of a pasted playlist go to the room (the keyless page has the first 100) */
export const PLAYLIST_MAX_VIDEOS = 200;
const PAGE_MAX_BYTES = 8 * 1024 * 1024;
const playlistCache = new TtlCache<PlaylistPage | null>({ maxEntries: 50 });

/** Through the Data API (YOUTUBE_API_KEY): every page up to PLAYLIST_MAX_VIDEOS, skipping private/deleted videos */
async function playlistFromApi(id: string): Promise<PlaylistPage | null> {
  const items: PlaylistVideo[] = [];
  let pageToken: string | undefined;
  do {
    const page = await ytPage<YtPlaylistItem>("playlistItems", {
      part: "snippet",
      playlistId: id,
      maxResults: "50",
      ...(pageToken ? { pageToken } : {}),
    });
    if (!page) {
      return null;
    }
    for (const item of page.items) {
      const title = item.snippet?.title;
      if (
        item.snippet?.resourceId?.videoId &&
        title !== "Private video" &&
        title !== "Deleted video"
      ) {
        items.push(mapYoutubePlaylistResult(item));
      }
    }
    pageToken = page.nextPageToken;
  } while (pageToken && items.length < PLAYLIST_MAX_VIDEOS);
  if (!items.length) {
    return null;
  }
  const meta = await ytGet<YtPlaylist>("playlists", { part: "snippet", id });
  return {
    title: meta?.[0]?.snippet?.title ?? "",
    items: items.slice(0, PLAYLIST_MAX_VIDEOS),
  };
}

/** Without a key: the public playlist page (its first 100 videos). Mixes (RD…) and private lists have no page. */
async function playlistFromPage(id: string): Promise<PlaylistPage | null> {
  const resp = await fetchFn(
    `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}&hl=en`,
    {
      signal: AbortSignal.timeout(10000),
      headers: {
        "user-agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        "accept-language": "en",
        // Skips the EU cookie consent page
        cookie: "SOCS=CAI",
      },
    },
  );
  if (!resp.ok) {
    throw new Error(`YouTube playlist page failed: ${resp.status}`);
  }
  const html = await resp.text();
  return html.length > PAGE_MAX_BYTES ? null : parsePlaylistPage(html);
}

/** A playlist's title and videos: the Data API when YOUTUBE_API_KEY is set, else (or if that fails) its public page */
export async function fetchYouTubePlaylist(
  id: string,
): Promise<PlaylistPage | null> {
  return playlistCache.wrap(id, 10 * 60 * 1000, async () => {
    if (apiKey) {
      try {
        const fromApi = await playlistFromApi(id);
        if (fromApi) {
          return fromApi;
        }
      } catch (e: any) {
        console.warn("[youtubePlaylist]", e?.message);
      }
    }
    return playlistFromPage(id);
  });
}

/** Tests: forget cached playlists */
export const clearPlaylistCache = () => playlistCache.clear();

export type ExpandedYouTubeLink =
  /** Play videos[0], queue the rest (or queue them all) */
  { videos: PlaylistVideo[]; title: string } | { error: string };

/**
 * A pasted YouTube playlist link as the videos to play: playlist?list=ID starts at its first video, watch?v=X&list=ID
 * at X (the rest of the list after it). Null when the link is an ordinary video (or a playlist that couldn't be
 * loaded but names a video: that video alone). An error for links that can't play: a playlist that couldn't be
 * loaded, or a YouTube page that isn't a video.
 */
export async function expandYouTubeLink(
  input: string,
): Promise<ExpandedYouTubeLink | null> {
  if (!isYouTubeListOrPage(input)) {
    return null;
  }
  const videoId = youTubeVideoId(input);
  const listId = youTubePlaylistId(input);
  if (!listId) {
    return { error: "That YouTube link isn't a video or a playlist." };
  }
  let playlist: PlaylistPage | null = null;
  try {
    playlist = await fetchYouTubePlaylist(listId);
  } catch (e: any) {
    console.warn("[youtubePlaylist]", e?.message);
  }
  if (!playlist) {
    return videoId
      ? null
      : {
          error:
            "Couldn't load that YouTube playlist. It may be private, or a mix (only regular playlists work).",
        };
  }
  if (!videoId) {
    return { videos: playlist.items, title: playlist.title };
  }
  const index = playlist.items.findIndex(
    (v) => youTubeVideoId(v.url) === videoId,
  );
  if (index === -1) {
    // A video from further down a long list: play it, then the list
    const url = canonicalYouTubeUrl(input);
    return {
      videos: [
        {
          url,
          name: url,
          channel: "",
          duration: 0,
          type: "youtube",
        },
        ...playlist.items,
      ],
      title: playlist.title,
    };
  }
  return { videos: playlist.items.slice(index), title: playlist.title };
}

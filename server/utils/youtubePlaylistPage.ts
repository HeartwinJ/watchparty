// Reads a YouTube playlist page (https://www.youtube.com/playlist?list=ID) without an API key: the page embeds its
// first 100 videos in `var ytInitialData = {...};`. Pure, so it's tested with a fixture; fetching is in youtube.ts.

export interface PlaylistPage {
  title: string;
  items: PlaylistVideo[];
}

const INITIAL_DATA = /var ytInitialData\s*=\s*(\{.*?\});\s*<\/script>/s;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

type Json = Record<string, any>;

/** "1:02:03" / "3:55" → seconds, 0 when it isn't a duration */
export const parseClockDuration = (text: unknown): number => {
  if (typeof text !== "string" || !/^\d+(:\d{1,2}){1,2}$/.test(text.trim())) {
    return 0;
  }
  return text
    .trim()
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0);
};

const video = (
  id: unknown,
  name: unknown,
  channel: unknown,
  duration: number,
): PlaylistVideo | null =>
  typeof id === "string" && VIDEO_ID.test(id)
    ? {
        url: `https://www.youtube.com/watch?v=${id}`,
        name: typeof name === "string" && name ? name : "YouTube video",
        img: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
        channel: typeof channel === "string" ? channel : "",
        duration,
        type: "youtube",
      }
    : null;

/** The current layout: lockupViewModel cards */
const fromLockup = (l: Json): PlaylistVideo | null => {
  if (l.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO") {
    return null;
  }
  const meta = l.metadata?.lockupMetadataViewModel;
  const channel =
    meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0]
      ?.metadataParts?.[0]?.text?.content;
  let duration = 0;
  for (const overlay of l.contentImage?.thumbnailViewModel?.overlays ?? []) {
    for (const badge of overlay?.thumbnailBottomOverlayViewModel?.badges ??
      []) {
      duration ||= parseClockDuration(badge?.thumbnailBadgeViewModel?.text);
    }
  }
  return video(l.contentId, meta?.title?.content, channel, duration);
};

/** The older layout: playlistVideoRenderer rows */
const fromRenderer = (r: Json): PlaylistVideo | null => {
  if (r.isPlayable === false) {
    return null;
  }
  const seconds = Number(r.lengthSeconds);
  return video(
    r.videoId,
    r.title?.runs?.[0]?.text ?? r.title?.simpleText,
    r.shortBylineText?.runs?.[0]?.text,
    Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
  );
};

/** The playlist's title and videos (in order, without duplicates), or null when the page has none */
export function parsePlaylistPage(html: string): PlaylistPage | null {
  const match = INITIAL_DATA.exec(html);
  if (!match) {
    return null;
  }
  let data: Json;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const items: PlaylistVideo[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 40) {
      return;
    }
    const o = node as Json;
    const item = o.lockupViewModel
      ? fromLockup(o.lockupViewModel)
      : o.playlistVideoRenderer
        ? fromRenderer(o.playlistVideoRenderer)
        : null;
    if (item) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        items.push(item);
      }
      return;
    }
    for (const value of Object.values(o)) {
      walk(value, depth + 1);
    }
  };
  // Only the page's main list: the sidebar and header can hold other videos
  walk(data.contents, 0);
  if (!items.length) {
    return null;
  }
  const title = data.metadata?.playlistMetadataRenderer?.title;
  return { title: typeof title === "string" ? title : "", items };
}

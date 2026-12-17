/**
 * Watch later: each account's list of titles to watch some day, separate from a room's queue (which plays on its
 * own). Pure: command parsing and validation. The list lives in SQLite (utils/watchlistStore.ts);
 * server/room/watchlist.ts wires it to sockets, the queue and Pick together, utils/watchlistRoutes.ts to Home.
 *
 * Items are catalog titles (Cinemeta/Kitsu: type + addon id, no URL at all) or pasted links. A link's URL is kept on
 * the server (`StoredWatchlistItem.url`) and never sent in REC:watchlist or an API; AIOStreams playback URLs (they carry a
 * debrid credential) are refused outright.
 */
import { canonicalYouTubeUrl, youTubeVideoId } from "./utils/youtubeUrl.ts";

export const WATCHLIST_LIMITS = {
  /** Most items on one account's list */
  max: 100,
  /** CMD:watchlist per person per 10 s */
  commandsPer10s: 30,
  titleMax: 200,
  urlMax: 4000,
  posterMax: 1000,
} as const;

export const WATCHLIST_TYPES = ["movie", "series", "anime"] as const;
type WatchlistType = (typeof WATCHLIST_TYPES)[number];

/** What the server keeps: the item, plus a link's URL (server-only) */
export interface StoredWatchlistItem extends WatchlistItem {
  url?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
/** An item id from an untrusted client */
export const isWatchlistId = (raw: unknown): raw is string =>
  typeof raw === "string" && ID_RE.test(raw);
/** Base addon ids only: "tt0111161", "kitsu:11" */
const CATALOG_ID_RE = /^(tt\d{1,12}|kitsu:\d{1,12})$/;
// Control and bidi-override characters
const UNSAFE_CHARS = /[\p{Cc}‪-‮⁦-⁩]/gu;

/** A readable title: trimmed, no control/bidi characters, ≤ titleMax; null when nothing is left */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const t = raw
    .replace(UNSAFE_CHARS, "")
    .trim()
    .slice(0, WATCHLIST_LIMITS.titleMax)
    .trim();
  return t || null;
}

/** An https image URL, or null */
export function cleanPoster(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    raw.length > WATCHLIST_LIMITS.posterMax ||
    !/^https:\/\/\S+$/.test(raw)
  ) {
    return null;
  }
  try {
    new URL(raw);
    return raw;
  } catch {
    return null;
  }
}

function cleanYear(raw: unknown): number | null {
  return typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1870 &&
    raw <= 2200
    ? raw
    : null;
}

const isType = (raw: unknown): raw is WatchlistType =>
  WATCHLIST_TYPES.includes(raw as WatchlistType);

/**
 * An AIOStreams (or other addon) playback link: `/api/v1/…/playback/…`, or a link carrying the source picker's
 * `#wp-name=` display name (only stream picks get one). Those hold a reusable debrid credential: never stored here.
 */
export function isAddonPlaybackUrl(url: string): boolean {
  return (
    /\/api\/v\d+\/[^?#]*playback\//i.test(url) || /#(.*&)?wp-name=/.test(url)
  );
}

/** A link that can go on the list: http(s), not too long, not an addon playback URL. YouTube links are canonical. */
export function parseLinkUrl(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.length > WATCHLIST_LIMITS.urlMax
  ) {
    return null;
  }
  const url = raw.trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
  } catch {
    return null;
  }
  if (isAddonPlaybackUrl(url)) {
    return null;
  }
  return canonicalYouTubeUrl(url);
}

/** A catalog title from an untrusted client, or null */
export function parseTitleInput(raw: unknown): WatchlistTitleInput | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const title = cleanTitle(r.title);
  if (
    !isType(r.type) ||
    typeof r.catalogId !== "string" ||
    !CATALOG_ID_RE.test(r.catalogId) ||
    !title
  ) {
    return null;
  }
  return {
    // Kitsu titles are always anime (the picker and the addons look them up that way)
    type: r.catalogId.startsWith("kitsu:") ? "anime" : r.type,
    catalogId: r.catalogId,
    title,
    year: cleanYear(r.year),
    poster: cleanPoster(r.poster),
  };
}

/** CMD:watchlist from an untrusted client, or null */
export function parseWatchlistCommand(raw: unknown): WatchlistCommand | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && ID_RE.test(r.id) ? r.id : null;
  switch (r.action) {
    case "add": {
      const item = parseTitleInput(r.item);
      return item ? { action: "add", item } : null;
    }
    case "addLink": {
      const url = parseLinkUrl(r.url);
      if (!url) {
        return null;
      }
      const name = cleanTitle(r.name);
      return name
        ? { action: "addLink", url, name }
        : { action: "addLink", url };
    }
    case "move":
      return id &&
        typeof r.toIndex === "number" &&
        Number.isInteger(r.toIndex) &&
        r.toIndex >= 0 &&
        r.toIndex < WATCHLIST_LIMITS.max
        ? { action: "move", id, toIndex: r.toIndex }
        : null;
    case "list":
      return { action: "list" };
    case "remove":
    case "play":
    case "queue":
    case "open":
      return id ? { action: r.action, id } : null;
    default:
      return null;
  }
}

/** Whether a link plays in the YouTube player */
export function linkKind(url: string): "youtube" | "link" {
  return youTubeVideoId(url) ? "youtube" : "link";
}

/** A YouTube video's thumbnail (no API key needed), or null for other links */
export function youTubeThumbnail(url: string): string | null {
  const id = youTubeVideoId(url);
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null;
}

/** One item of a room's old saved JSON list (the migration to accounts), or null when it's damaged */
export function normalizeStored(raw: unknown): StoredWatchlistItem | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const title = cleanTitle(r.title);
  if (
    typeof r.id !== "string" ||
    !ID_RE.test(r.id) ||
    !title ||
    typeof r.addedAt !== "number" ||
    !Number.isFinite(r.addedAt)
  ) {
    return null;
  }
  const base = {
    id: r.id,
    title,
    year: cleanYear(r.year),
    poster: cleanPoster(r.poster),
    addedAt: r.addedAt,
  };
  if (r.kind === "title") {
    if (
      !isType(r.type) ||
      typeof r.catalogId !== "string" ||
      !CATALOG_ID_RE.test(r.catalogId)
    ) {
      return null;
    }
    return { ...base, kind: "title", type: r.type, catalogId: r.catalogId };
  }
  const url = parseLinkUrl(r.url);
  if ((r.kind !== "youtube" && r.kind !== "link") || !url) {
    return null;
  }
  return { ...base, kind: linkKind(url), type: null, catalogId: null, url };
}

/** A room's old saved JSON list (the migration to accounts): valid items, unique ids, ≤ max */
export function normalizeWatchlist(raw: unknown): StoredWatchlistItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: StoredWatchlistItem[] = [];
  const ids = new Set<string>();
  for (const r of raw) {
    const item = normalizeStored(r);
    if (!item || ids.has(item.id)) {
      continue;
    }
    ids.add(item.id);
    out.push(item);
    if (out.length >= WATCHLIST_LIMITS.max) {
      break;
    }
  }
  return out;
}

/** What the account gets (REC:watchlist, GET /watchlist): never a URL */
export function publicItem(item: StoredWatchlistItem): WatchlistItem {
  const { url: _url, ...rest } = item;
  return rest;
}

export type AddResult = "added" | "duplicate" | "full";

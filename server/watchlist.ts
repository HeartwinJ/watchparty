/**
 * The room's Watch later list: titles the room wants to watch some day, separate from the queue (which plays on its
 * own). Pure: command parsing, validation of stored data and the list operations. server/room/watchlist.ts wires it
 * to sockets, chat, the queue and Pick together.
 *
 * Items are catalog titles (Cinemeta/Kitsu: type + addon id, no URL at all) or pasted links. A link's URL is kept on
 * the server (`StoredWatchlistItem.url`) and never sent in REC:watchlist; AIOStreams playback URLs (they carry a
 * debrid credential) are refused outright.
 */
import { randomBytes } from "node:crypto";
import { canonicalYouTubeUrl, youTubeVideoId } from "./utils/youtubeUrl.ts";

export const WATCHLIST_LIMITS = {
  /** Most items on one room's list */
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

const newId = () => randomBytes(6).toString("base64url");

function cleanActor(raw: unknown): PlaybackActor | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id || r.id.length > 64) {
    return null;
  }
  const name = cleanTitle(r.name);
  return name ? { id: r.id, name: name.slice(0, 64) } : { id: r.id };
}

/** One stored item from the room's saved JSON, or null when it's damaged */
function normalizeStored(raw: unknown): StoredWatchlistItem | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const title = cleanTitle(r.title);
  const addedBy = cleanActor(r.addedBy);
  if (
    typeof r.id !== "string" ||
    !ID_RE.test(r.id) ||
    !title ||
    !addedBy ||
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
    addedBy,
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

/** The list from a room's saved JSON (rooms from before the list have none): valid items, unique, ≤ max */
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

/** What everyone gets (REC:watchlist): never a URL */
export function publicItem(item: StoredWatchlistItem): WatchlistItem {
  const { url: _url, ...rest } = item;
  return rest;
}

export type AddResult = "added" | "duplicate" | "full";

/** A room's Watch later list. Serialized with the room (`items`, URLs included: server-side only). */
export class Watchlist {
  items: StoredWatchlistItem[];

  constructor(items: StoredWatchlistItem[] = []) {
    this.items = items;
  }

  /** REC:watchlist */
  snapshot(): WatchlistItem[] {
    return this.items.map(publicItem);
  }

  get(id: string): StoredWatchlistItem | undefined {
    return this.items.find((i) => i.id === id);
  }

  private push(item: StoredWatchlistItem): AddResult {
    if (this.items.length >= WATCHLIST_LIMITS.max) {
      return "full";
    }
    this.items.push(item);
    return "added";
  }

  /** A catalog title (once per addon id) */
  addTitle(
    input: WatchlistTitleInput,
    by: PlaybackActor,
    now: number,
  ): { result: AddResult; item: StoredWatchlistItem | null } {
    if (this.items.some((i) => i.catalogId === input.catalogId)) {
      return { result: "duplicate", item: null };
    }
    const item: StoredWatchlistItem = {
      id: newId(),
      kind: "title",
      type: input.type,
      catalogId: input.catalogId,
      title: input.title,
      year: input.year ?? null,
      poster: input.poster ?? null,
      addedBy: by,
      addedAt: now,
    };
    const result = this.push(item);
    return { result, item: result === "added" ? item : null };
  }

  /** Whether a link is on the list already */
  hasUrl(url: string): boolean {
    return this.items.some((i) => i.url === url);
  }

  /** A link (once per URL); `title` and `poster` were already worked out by the caller */
  addLink(
    url: string,
    title: string,
    poster: string | null,
    by: PlaybackActor,
    now: number,
  ): { result: AddResult; item: StoredWatchlistItem | null } {
    if (this.hasUrl(url)) {
      return { result: "duplicate", item: null };
    }
    const item: StoredWatchlistItem = {
      id: newId(),
      kind: linkKind(url),
      type: null,
      catalogId: null,
      title,
      year: null,
      poster,
      addedBy: by,
      addedAt: now,
      url,
    };
    const result = this.push(item);
    return { result, item: result === "added" ? item : null };
  }

  remove(id: string): StoredWatchlistItem | null {
    const index = this.items.findIndex((i) => i.id === id);
    if (index === -1) {
      return null;
    }
    return this.items.splice(index, 1)[0];
  }

  /** Moves an item to `toIndex` (clamped to the list); false when it isn't there or doesn't move */
  move(id: string, toIndex: number): boolean {
    const index = this.items.findIndex((i) => i.id === id);
    const to = Math.min(toIndex, this.items.length - 1);
    if (index === -1 || index === to) {
      return false;
    }
    const [item] = this.items.splice(index, 1);
    this.items.splice(to, 0, item);
    return true;
  }
}

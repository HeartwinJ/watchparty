// SponsorBlock for YouTube videos (roomSettings.sponsorBlock = the categories to skip).
// The server fetches the community segments (https://sponsor.ajay.app, keyless) with the privacy-preserving hash-prefix
// API, so the video id never leaves the server in clear and browsers never contact SponsorBlock. Viewers' players
// report when they reach a segment (CMD:sponsorSkip); the first report skips the whole room past it, like a seek.
import { createHash } from "node:crypto";
import { TtlCache } from "./addons/cache.ts";
import { AddonError, fetchJson, type FetchFn } from "./addons/http.ts";

export const SPONSORBLOCK_URL = "https://sponsor.ajay.app";

/** The SPONSORBLOCK_URL setting: null when it's off (off/false/no/0/none), the public server when blank */
export function sponsorBlockUrl(raw: unknown): string | null {
  const value = String(raw ?? "").trim();
  if (/^(off|false|no|0|none|disabled?)$/i.test(value)) {
    return null;
  }
  return value.replace(/\/+$/, "") || SPONSORBLOCK_URL;
}

/** SponsorBlock's categories with the "skip" action, in the order the settings show them */
export const SPONSOR_CATEGORIES = [
  "sponsor",
  "selfpromo",
  "interaction",
  "intro",
  "outro",
  "preview",
  "hook",
  "filler",
  "music_offtopic",
] as const satisfies readonly SponsorCategory[];

/** What a new room skips: paid promotions, self-promotion and "like and subscribe" reminders */
export const DEFAULT_SPONSOR_CATEGORIES: readonly SponsorCategory[] =
  Object.freeze(["sponsor", "selfpromo", "interaction"]);

/** Segments shorter than this (seconds) aren't worth a seek */
const MIN_SEGMENT_SEC = 1;
/** At most this many segments per video */
const MAX_SEGMENTS = 50;
/** A second report of the same segment within this time is the other viewers reaching it too (ms) */
export const SPONSOR_SKIP_COOLDOWN_MS = 5000;
const CACHE_TTL_MS = 30 * 60 * 1000;

const isCategory = (v: unknown): v is SponsorCategory =>
  (SPONSOR_CATEGORIES as readonly unknown[]).includes(v);

/** The setting: known categories only, without duplicates, in the settings' order. Undefined if not an array. */
export function normalizeSponsorCategories(
  raw: unknown,
): SponsorCategory[] | undefined {
  if (!Array.isArray(raw) || raw.length > 50) {
    return undefined;
  }
  return SPONSOR_CATEGORIES.filter((c) => raw.includes(c));
}

/** The 4-character sha256 prefix the hash-prefix API takes (it answers for every video sharing it) */
export function sponsorHashPrefix(videoId: string): string {
  return createHash("sha256").update(videoId).digest("hex").slice(0, 4);
}

/** Parses an /api/skipSegments/<prefix> answer: the skip segments of `videoId`, validated and sorted by start. */
export function parseSponsorSegments(
  raw: unknown,
  videoId: string,
): SponsorSegment[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entry = raw.find(
    (v) => v && typeof v === "object" && v.videoID === videoId,
  ) as { segments?: unknown } | undefined;
  if (!entry || !Array.isArray(entry.segments)) {
    return [];
  }
  const out: SponsorSegment[] = [];
  const seen = new Set<string>();
  for (const s of entry.segments as unknown[]) {
    if (!s || typeof s !== "object") {
      continue;
    }
    const seg = s as Record<string, unknown>;
    const range = seg.segment;
    if (
      seg.actionType !== "skip" ||
      !isCategory(seg.category) ||
      typeof seg.UUID !== "string" ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(seg.UUID) ||
      seen.has(seg.UUID) ||
      !Array.isArray(range) ||
      range.length !== 2
    ) {
      continue;
    }
    const [start, end] = range;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end - start < MIN_SEGMENT_SEC
    ) {
      continue;
    }
    seen.add(seg.UUID);
    out.push({
      uuid: seg.UUID,
      category: seg.category,
      start: Math.round(start * 1000) / 1000,
      end: Math.round(end * 1000) / 1000,
    });
  }
  return out.sort((a, b) => a.start - b.start).slice(0, MAX_SEGMENTS);
}

export interface SponsorBlockService {
  /** The skip segments of a YouTube video id (all categories); [] when there are none. Throws on upstream errors. */
  segments(videoId: string): Promise<SponsorSegment[]>;
}

/** Fetches and caches segments (30 min per video; failures aren't cached). */
export function createSponsorBlock(opts: {
  baseUrl: string;
  fetchFn: FetchFn;
  now?: () => number;
}): SponsorBlockService {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const cache = new TtlCache<SponsorSegment[]>({
    maxEntries: 500,
    now: opts.now,
  });
  const categories = encodeURIComponent(JSON.stringify(SPONSOR_CATEGORIES));
  return {
    segments(videoId) {
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
        return Promise.resolve([]);
      }
      return cache.wrap(videoId, CACHE_TTL_MS, async () => {
        const url = `${base}/api/skipSegments/${sponsorHashPrefix(videoId)}?categories=${categories}&actionType=skip`;
        try {
          const json = await fetchJson(opts.fetchFn, url, {
            label: "sponsorblock",
            timeoutMs: 8000,
            maxBytes: 2 * 1024 * 1024,
          });
          return parseSponsorSegments(json, videoId);
        } catch (e) {
          // 404 = no segments for any video with this prefix
          if (e instanceof AddonError && e.upstreamStatus === 404) {
            return [];
          }
          throw e;
        }
      });
    },
  };
}

/** CMD:sponsorSkip: `{uuid}` (a player reached the segment) or `{action: "undo", uuid}` (watch it after all) */
export function parseSponsorSkipCommand(
  raw: unknown,
): { action: "skip" | "undo"; uuid: string } | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const data = raw as Record<string, unknown>;
  const action = data.action ?? "skip";
  if (
    (action !== "skip" && action !== "undo") ||
    typeof data.uuid !== "string" ||
    data.uuid.length > 100
  ) {
    return undefined;
  }
  return { action, uuid: data.uuid };
}

/**
 * The current video's segments and what happened to them: which were skipped a moment ago (so the other viewers'
 * reports don't skip twice) and which someone chose to watch (never skipped again for this video). In memory only.
 */
export class SponsorSkipTracker {
  private video: string | null = null;
  private segments: SponsorSegment[] = [];
  private unskipped = new Set<string>();
  private recent = new Map<string, number>();

  /** A host change: forget everything and wait for `video`'s segments */
  reset(video: string | null) {
    this.video = video;
    this.segments = [];
    this.unskipped.clear();
    this.recent.clear();
  }

  /** Segments arrived for `video`. False when the room has moved on to another video. */
  load(video: string | null, segments: SponsorSegment[]): boolean {
    if (video !== this.video) {
      return false;
    }
    this.segments = segments;
    return true;
  }

  get loaded(): boolean {
    return this.segments.length > 0;
  }

  /** REC:sponsorSegments: null when the video has no segments (or they haven't arrived) */
  snapshot(): SponsorSegmentsInfo | null {
    if (!this.video || !this.segments.length) {
      return null;
    }
    return {
      video: this.video,
      segments: this.segments,
      unskipped: [...this.unskipped],
    };
  }

  /** A report that a player reached `uuid`: the segment to skip, or null (unknown, off, chosen to watch, just done) */
  skip(
    uuid: string,
    categories: readonly SponsorCategory[],
    now = Date.now(),
  ): SponsorSegment | null {
    const seg = this.segments.find((s) => s.uuid === uuid);
    if (
      !seg ||
      !categories.includes(seg.category) ||
      this.unskipped.has(uuid) ||
      now - (this.recent.get(uuid) ?? -Infinity) < SPONSOR_SKIP_COOLDOWN_MS
    ) {
      return null;
    }
    this.recent.set(uuid, now);
    return seg;
  }

  /** Someone wants to watch `uuid` after all: the segment (to seek back to its start), or null if unknown */
  undo(uuid: string): SponsorSegment | null {
    const seg = this.segments.find((s) => s.uuid === uuid);
    if (!seg) {
      return null;
    }
    this.unskipped.add(uuid);
    return seg;
  }
}

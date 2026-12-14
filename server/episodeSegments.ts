// Episode segments: real intro/recap/credits timestamps for catalog videos (the ones with VideoMeta), from community
// APIs. IMDb ids (shows, movies, anime from Cinemeta) ask IntroDB (https://introdb.app) first and TheIntroDB
// (https://theintrodb.org) when IntroDB has no intro and hasn't confirmed there is none; Kitsu anime asks AniSkip
// (https://aniskip.com) with the MyAnimeList id Kitsu maps it to. The server does the lookups (browsers never contact
// these services); viewers' players report reaching an intro (CMD:episodeSkip) like SponsorBlock, see
// server/room/episodeSegments.ts. Pure parsers + a cached service, modelled on sponsorBlock.ts.
import { TtlCache } from "./addons/cache.ts";
import { AddonError, fetchJson, type FetchFn } from "./addons/http.ts";
import { parseContentId } from "./addons/ids.ts";
import { SegmentSkipTracker } from "./segmentSkip.ts";

export const INTRODB_URL = "https://api.introdb.app";
export const THEINTRODB_URL = "https://api.theintrodb.org/v4";
export const ANISKIP_URL = "https://api.aniskip.com";
/** Kitsu's API, for the Kitsu → MyAnimeList id mapping AniSkip needs */
export const KITSU_API_URL = "https://kitsu.app/api/edge";

export const EPISODE_SEGMENT_KINDS = ["intro", "recap", "credits"] as const;

/** A provider URL setting: null when it's off (off/false/no/0/none), `fallback` (the public server) when blank */
export function segmentsProviderUrl(
  raw: unknown,
  fallback: string,
): string | null {
  const value = String(raw ?? "").trim();
  if (/^(off|false|no|0|none|disabled?)$/i.test(value)) {
    return null;
  }
  return value.replace(/\/+$/, "") || fallback;
}

/** Segments shorter than this (seconds) aren't worth a seek */
const MIN_SEGMENT_SEC = 1;
/** Timestamps past this (seconds, 6 h) are garbage */
const MAX_TIME_SEC = 6 * 60 * 60;
/** At most this many segments per kind, and in all */
const MAX_PER_KIND = 3;
const MAX_SEGMENTS = 9;
const CACHE_TTL_MS = 30 * 60 * 1000;
const MAPPING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 512 * 1024;

/**
 * A segment as a provider describes it: `end` null = it runs to the end of the video (credits), resolved once the
 * duration is known (resolveEpisodeSegments). Several raw segments may share an `id`: candidates for the same segment
 * timed on different releases (AniSkip), each with the `length` (seconds) of the release it was timed on, best first;
 * resolveEpisodeSegments keeps one.
 */
export interface RawEpisodeSegment {
  id: string;
  kind: EpisodeSegmentKind;
  start: number;
  end: number | null;
  length?: number;
}

/** What a lookup found: the segments, and whether the source confirmed there's no intro (IntroDB's `no_intro`) */
export interface EpisodeSegmentsLookup {
  segments: RawEpisodeSegment[];
  noIntro: boolean;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
const isTime = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= MAX_TIME_SEC;

/** One validated raw segment (seconds), or undefined. `start` null = from the beginning. */
function rawSegment(
  id: string,
  kind: EpisodeSegmentKind,
  start: unknown,
  end: unknown,
): RawEpisodeSegment | undefined {
  const s = start === null ? 0 : start;
  if (!isTime(s) || (end !== null && !isTime(end))) {
    return undefined;
  }
  if (end !== null && end - s < MIN_SEGMENT_SEC) {
    return undefined;
  }
  return { id, kind, start: round(s), end: end === null ? null : round(end) };
}

/** Ids stay stable per provider and kind: "introdb:intro", then "introdb:intro:2" for a second one */
function withIds(
  provider: string,
  list: Omit<RawEpisodeSegment, "id">[],
): RawEpisodeSegment[] {
  const counts = new Map<string, number>();
  const out: RawEpisodeSegment[] = [];
  for (const s of list) {
    const n = (counts.get(s.kind) ?? 0) + 1;
    if (n > MAX_PER_KIND) {
      continue;
    }
    counts.set(s.kind, n);
    out.push({
      ...s,
      id: n === 1 ? `${provider}:${s.kind}` : `${provider}:${s.kind}:${n}`,
    });
  }
  return out;
}

const ms = (v: unknown) =>
  v === null ? null : typeof v === "number" ? v / 1000 : undefined;

/**
 * IntroDB's /segments answer: `intro`, `recap` and `outro` (→ credits), each null or {start_sec, end_sec, start_ms,
 * end_ms, …}; `no_intro` confirms there's none. post_credits is ignored.
 */
export function parseIntroDb(raw: unknown): EpisodeSegmentsLookup & {
  noRecap: boolean;
  noCredits: boolean;
} {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const list: Omit<RawEpisodeSegment, "id">[] = [];
  const fields: [string, EpisodeSegmentKind][] = [
    ["intro", "intro"],
    ["recap", "recap"],
    ["outro", "credits"],
  ];
  for (const [field, kind] of fields) {
    const v = data[field];
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      continue;
    }
    const seg = v as Record<string, unknown>;
    const start =
      typeof seg.start_sec === "number" ? seg.start_sec : ms(seg.start_ms);
    const end = typeof seg.end_sec === "number" ? seg.end_sec : ms(seg.end_ms);
    const s =
      start !== undefined && end !== undefined
        ? rawSegment("", kind, start, end)
        : undefined;
    if (s) {
      list.push(s);
    }
  }
  const segments = withIds("introdb", list);
  const has = (k: EpisodeSegmentKind) => segments.some((s) => s.kind === k);
  return {
    segments,
    noIntro: data.no_intro === true && !has("intro"),
    noRecap: data.no_recap === true && !has("recap"),
    noCredits: data.no_outro === true && !has("credits"),
  };
}

/**
 * TheIntroDB's /media answer: `intro`, `recap`, `credits` (and `preview`, ignored) arrays of {start_ms, end_ms};
 * start_ms null = from the beginning, end_ms null = to the end.
 */
export function parseTheIntroDb(raw: unknown): RawEpisodeSegment[] {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const list: Omit<RawEpisodeSegment, "id">[] = [];
  for (const kind of EPISODE_SEGMENT_KINDS) {
    const arr = data[kind];
    if (!Array.isArray(arr)) {
      continue;
    }
    for (const v of arr.slice(0, 10)) {
      if (!v || typeof v !== "object") {
        continue;
      }
      const seg = v as Record<string, unknown>;
      const start = ms(seg.start_ms);
      const end = ms(seg.end_ms);
      if (start === undefined || end === undefined) {
        continue;
      }
      const s = rawSegment("", kind, start, end);
      if (s) {
        list.push(s);
      }
    }
  }
  return withIds("theintrodb", list);
}

const ANISKIP_KINDS: Record<string, EpisodeSegmentKind> = {
  op: "intro",
  "mixed-op": "intro",
  ed: "credits",
  "mixed-ed": "credits",
  recap: "recap",
};

/** Candidates kept per kind from one AniSkip answer */
const MAX_ANISKIP_CANDIDATES = 10;

/**
 * AniSkip's /v2/skip-times answer: {found, results: [{interval: {startTime, endTime}, skipType, episodeLength}]}.
 * Asked without an episode length, it answers every submission, timed on different releases (and "mixed" ones that
 * overlap the episode): they become candidates for one segment per kind ("aniskip:intro"), plain ones before mixed
 * ones, otherwise in AniSkip's order; resolveEpisodeSegments picks the one whose release length matches the video.
 */
export function parseAniSkip(raw: unknown): RawEpisodeSegment[] {
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  if (data.found !== true || !Array.isArray(data.results)) {
    return [];
  }
  const list: (RawEpisodeSegment & { mixed: boolean })[] = [];
  for (const v of data.results.slice(0, 20)) {
    if (!v || typeof v !== "object") {
      continue;
    }
    const r = v as Record<string, unknown>;
    const kind =
      typeof r.skipType === "string" && Object.hasOwn(ANISKIP_KINDS, r.skipType)
        ? ANISKIP_KINDS[r.skipType]
        : undefined;
    const interval = r.interval as Record<string, unknown> | null | undefined;
    if (!kind || !interval || typeof interval !== "object") {
      continue;
    }
    const s = rawSegment("", kind, interval.startTime, interval.endTime);
    const length = isTime(r.episodeLength) ? r.episodeLength : undefined;
    if (s && s.end !== null && !(length && creditsTooEarly(s, length))) {
      list.push({
        ...s,
        id: `aniskip:${kind}`,
        ...(length ? { length } : {}),
        mixed: (r.skipType as string).startsWith("mixed-"),
      });
    }
  }
  // Stable: AniSkip's order within plain and within mixed
  list.sort((a, b) => Number(a.mixed) - Number(b.mixed));
  const out: RawEpisodeSegment[] = [];
  for (const c of list) {
    const seg: RawEpisodeSegment = {
      id: c.id,
      kind: c.kind,
      start: c.start,
      end: c.end,
      ...(c.length ? { length: c.length } : {}),
    };
    if (
      out.filter((o) => o.kind === seg.kind).length < MAX_ANISKIP_CANDIDATES
    ) {
      out.push(seg);
    }
  }
  return out;
}

/** Credits that start in the first half of the video are mislabelled (AniSkip has such "mixed-ed" submissions) */
function creditsTooEarly(
  s: { kind: EpisodeSegmentKind; start: number },
  length: number,
) {
  return s.kind === "credits" && s.start < length / 2;
}

/**
 * One raw segment per id: the only one, or among candidates the one whose release length is closest to `duration`
 * (the first when the duration or the lengths are unknown).
 */
function pickCandidates(
  raw: readonly RawEpisodeSegment[],
  duration: number | null,
): RawEpisodeSegment[] {
  const byId = new Map<string, RawEpisodeSegment>();
  for (const s of raw) {
    const best = byId.get(s.id);
    if (!best) {
      byId.set(s.id, s);
      continue;
    }
    if (duration === null || s.length === undefined) {
      continue;
    }
    const off = (c: RawEpisodeSegment) =>
      c.length === undefined ? Infinity : Math.abs(c.length - duration);
    if (off(s) < off(best)) {
      byId.set(s.id, s);
    }
  }
  return [...byId.values()];
}

/** Kitsu's /anime/<id>/mappings answer: the MyAnimeList anime id, or null when there's no mapping */
export function parseKitsuMalId(raw: unknown): number | null {
  const data = (raw as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) {
    return null;
  }
  for (const m of data) {
    const attrs = (m as { attributes?: Record<string, unknown> } | null)
      ?.attributes;
    if (
      attrs?.externalSite === "myanimelist/anime" &&
      typeof attrs.externalId === "string" &&
      /^\d{1,9}$/.test(attrs.externalId)
    ) {
      return Number(attrs.externalId);
    }
  }
  return null;
}

/**
 * The segments players see: open ends resolved with the duration (dropped while it's unknown), clamped to it,
 * validated, sorted by start and capped.
 */
export function resolveEpisodeSegments(
  raw: readonly RawEpisodeSegment[],
  duration: number | null,
): EpisodeSegment[] {
  const known =
    typeof duration === "number" && Number.isFinite(duration) && duration > 0;
  const out: EpisodeSegment[] = [];
  for (const s of pickCandidates(
    raw.filter((r) => !(known && creditsTooEarly(r, duration))),
    known ? duration : null,
  )) {
    let end = s.end ?? (known ? duration : null);
    if (end === null) {
      continue;
    }
    if (known) {
      end = Math.min(end, duration);
    }
    if (end - s.start < MIN_SEGMENT_SEC) {
      continue;
    }
    out.push({ id: s.id, kind: s.kind, start: s.start, end: round(end) });
  }
  return out.sort((a, b) => a.start - b.start).slice(0, MAX_SEGMENTS);
}

/** Where to look a video up, from its addon id (VideoMeta.id); null when no provider covers it */
export type SegmentsRoute =
  | {
      provider: "imdb";
      imdbId: string;
      /** null for a movie */
      season: number | null;
      episode: number | null;
    }
  | { provider: "kitsu"; kitsuId: number; episode: number };

export function segmentsRoute(id: unknown): SegmentsRoute | null {
  if (typeof id !== "string") {
    return null;
  }
  const parsed = parseContentId(id);
  if (!parsed) {
    return null;
  }
  if (parsed.kind === "imdb") {
    if (!/^tt\d{7,8}$/.test(parsed.base)) {
      return null;
    }
    return {
      provider: "imdb",
      imdbId: parsed.base,
      season: parsed.season,
      episode: parsed.episode,
    };
  }
  const kitsuId = Number(parsed.base.slice("kitsu:".length));
  if (!Number.isSafeInteger(kitsuId) || kitsuId < 1) {
    return null;
  }
  // A Kitsu id without an episode is a movie (or a one-off): AniSkip files those as episode 1
  return { provider: "kitsu", kitsuId, episode: parsed.episode ?? 1 };
}

export interface ProviderOpts {
  baseUrl: string;
  fetchFn: FetchFn;
}

export interface EpisodeSegmentsService {
  /**
   * The segments of a catalog video, by its addon id ("tt0903747:1:2", "tt0111161", "kitsu:11:5"); null when no
   * configured provider covers it. Cached 30 min; throws when every provider asked failed (not cached).
   */
  lookup(id: string): Promise<EpisodeSegmentsLookup | null>;
}

/** Fetches, merges and caches segments. A null provider is turned off. */
export function createEpisodeSegments(opts: {
  introDb: ProviderOpts | null;
  theIntroDb: ProviderOpts | null;
  aniSkip: ProviderOpts | null;
  /** Kitsu's API for the MyAnimeList mapping (default KITSU_API_URL through the AniSkip fetch) */
  kitsu?: ProviderOpts;
  now?: () => number;
}): EpisodeSegmentsService {
  const cache = new TtlCache<EpisodeSegmentsLookup | null>({
    maxEntries: 500,
    now: opts.now,
  });
  const malIds = new TtlCache<number | null>({
    maxEntries: 2000,
    now: opts.now,
  });
  const base = (p: ProviderOpts) => p.baseUrl.replace(/\/+$/, "");
  const get = (p: ProviderOpts, path: string, label: string, accept?: string) =>
    fetchJson(p.fetchFn, base(p) + path, {
      label,
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
      accept,
    });
  /** 404 means "nothing for this video" (TheIntroDB, AniSkip) */
  const orNotFound = async (p: Promise<unknown>): Promise<unknown> => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof AddonError && e.upstreamStatus === 404) {
        return null;
      }
      throw e;
    }
  };

  async function fromImdb(
    route: Extract<SegmentsRoute, { provider: "imdb" }>,
  ): Promise<EpisodeSegmentsLookup | null> {
    const { imdbId, season, episode } = route;
    const movie = season === null;
    const introDbOk =
      opts.introDb && (movie || (season >= 1 && (episode ?? 0) >= 1));
    if (!introDbOk && !opts.theIntroDb) {
      return null;
    }
    let first: ReturnType<typeof parseIntroDb> | null = null;
    if (introDbOk) {
      const q = movie
        ? `imdb_id=${imdbId}&is_movie=true`
        : `imdb_id=${imdbId}&season=${season}&episode=${episode}`;
      try {
        first = parseIntroDb(
          await get(opts.introDb!, `/segments?${q}`, "introdb"),
        );
      } catch (e) {
        console.warn("IntroDB lookup failed:", String((e as Error)?.message));
      }
    }
    const segments = first?.segments ?? [];
    const has = (k: EpisodeSegmentKind) => segments.some((s) => s.kind === k);
    if (!opts.theIntroDb || has("intro") || first?.noIntro) {
      if (!first) {
        throw new AddonError("episode segments", "network");
      }
      return { segments, noIntro: first.noIntro };
    }
    let second: RawEpisodeSegment[] | null = null;
    try {
      const q = new URLSearchParams({ imdb_id: imdbId });
      if (!movie) {
        q.set("season", String(season));
        q.set("episode", String(episode ?? 1));
      }
      second = parseTheIntroDb(
        await orNotFound(get(opts.theIntroDb, `/media?${q}`, "theintrodb")),
      );
    } catch (e) {
      console.warn("TheIntroDB lookup failed:", String((e as Error)?.message));
    }
    if (!first && !second) {
      throw new AddonError("episode segments", "network");
    }
    // IntroDB's segments win; TheIntroDB fills the kinds IntroDB has nothing on (and hasn't ruled out)
    const ruledOut = (k: EpisodeSegmentKind) =>
      k === "recap"
        ? first?.noRecap
        : k === "credits"
          ? first?.noCredits
          : false;
    const extra = (second ?? []).filter(
      (s) => !has(s.kind) && !ruledOut(s.kind),
    );
    return { segments: [...segments, ...extra], noIntro: false };
  }

  async function fromKitsu(
    route: Extract<SegmentsRoute, { provider: "kitsu" }>,
  ): Promise<EpisodeSegmentsLookup | null> {
    const aniSkip = opts.aniSkip;
    if (!aniSkip) {
      return null;
    }
    const kitsu = opts.kitsu ?? {
      baseUrl: KITSU_API_URL,
      fetchFn: aniSkip.fetchFn,
    };
    const malId = await malIds.wrap(
      String(route.kitsuId),
      MAPPING_TTL_MS,
      async () =>
        parseKitsuMalId(
          await orNotFound(
            get(
              kitsu,
              `/anime/${route.kitsuId}/mappings?filter%5BexternalSite%5D=myanimelist%2Fanime`,
              "kitsu",
              // Kitsu's JSON:API refuses a plain application/json Accept (406)
              "application/vnd.api+json",
            ),
          ),
        ),
    );
    if (malId === null) {
      return { segments: [], noIntro: false };
    }
    const types = ["op", "ed", "mixed-op", "mixed-ed", "recap"]
      .map((t) => `types%5B%5D=${t}`)
      .join("&");
    const json = await orNotFound(
      get(
        aniSkip,
        `/v2/skip-times/${malId}/${route.episode}?${types}&episodeLength=0`,
        "aniskip",
      ),
    );
    return { segments: parseAniSkip(json), noIntro: false };
  }

  return {
    lookup(id) {
      const route = segmentsRoute(id);
      if (!route) {
        return Promise.resolve(null);
      }
      return cache.wrap(id, CACHE_TTL_MS, () =>
        route.provider === "imdb" ? fromImdb(route) : fromKitsu(route),
      );
    },
  };
}

/** CMD:episodeSkip: `{id}` (a player reached an intro), `{id, manual: true}` (the Skip button), `{id, action: "undo"}` */
export function parseEpisodeSkipCommand(
  raw: unknown,
): { action: "skip" | "undo"; id: string; manual: boolean } | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const data = raw as Record<string, unknown>;
  const action = data.action ?? "skip";
  if (
    (action !== "skip" && action !== "undo") ||
    typeof data.id !== "string" ||
    data.id.length > 100
  ) {
    return undefined;
  }
  return { action, id: data.id, manual: data.manual === true };
}

/**
 * The current video's episode segments (segmentSkip.ts), plus what the lookup said (the raw segments, whose open ends
 * are resolved once the duration is known, and whether there's confirmed to be no intro). In memory only.
 */
export class EpisodeSegmentTracker extends SegmentSkipTracker<EpisodeSegment> {
  private raw: RawEpisodeSegment[] = [];
  private duration: number | null = null;
  private requested: string | null = null;
  /** The lookup arrived for the current video */
  arrived = false;
  noIntro = false;

  constructor() {
    super((s) => s.id);
  }

  override reset(video: string | null) {
    super.reset(video);
    this.raw = [];
    this.duration = null;
    this.requested = null;
    this.arrived = false;
    this.noIntro = false;
  }

  /** Marks a lookup of `key` (the addon id) for `video` as started: false when it already was (or did arrive) */
  request(video: string | null, key: string): boolean {
    if (video !== this.video || this.requested === key) {
      return false;
    }
    this.requested = key;
    return true;
  }

  /** The lookup failed: a later call may try again */
  failed(key: string) {
    if (this.requested === key) {
      this.requested = null;
    }
  }

  /** The lookup for `video` arrived. False when the room has moved on to another video. */
  arrive(video: string | null, lookup: EpisodeSegmentsLookup): boolean {
    if (video !== this.video) {
      return false;
    }
    this.raw = lookup.segments;
    this.noIntro = lookup.noIntro;
    this.arrived = true;
    return this.load(video, resolveEpisodeSegments(this.raw, this.duration));
  }

  get hasIntro(): boolean {
    return this.segments.some((s) => s.kind === "intro");
  }

  /**
   * A CMD:duration for `video`: true when it changed the segments (an open end got resolved or moved, or another
   * candidate fits the video's length better)
   */
  setDuration(video: string | null, raw: unknown): boolean {
    if (
      video !== this.video ||
      typeof raw !== "number" ||
      !Number.isFinite(raw) ||
      raw <= 0 ||
      (this.duration !== null && Math.abs(this.duration - raw) < 1)
    ) {
      return false;
    }
    this.duration = raw;
    // Open ends get resolved; candidates (AniSkip) get picked by release length
    if (!this.raw.some((s) => s.end === null || s.length !== undefined)) {
      return false;
    }
    const before = JSON.stringify(this.segments);
    this.load(video, resolveEpisodeSegments(this.raw, this.duration));
    return JSON.stringify(this.segments) !== before;
  }
}

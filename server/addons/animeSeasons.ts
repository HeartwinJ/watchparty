/**
 * An anime's seasons. Kitsu lists every season (and part, and special) as a show of its own, linked by "sequel" and
 * "prequel", so this follows those links from any of them. Films are followed too (Demon Slayer's second season comes
 * after one) but not listed: they have no episodes.
 */
import { KITSU_API_URL } from "../episodeSegments.ts";
import type { TtlCache } from "./cache.ts";
import { fetchJson, type FetchFn } from "./http.ts";

export interface AnimeSeason {
  /** "kitsu:7442" */
  id: string;
  name: string;
  year: number | null;
  poster: string | null;
}

/** Every season of the show `id` ("kitsu:7442") belongs to, oldest first; empty when it has only the one */
export type AnimeSeasons = (id: string) => Promise<AnimeSeason[]>;

const TTL_MS = 24 * 60 * 60 * 1000;
/** When a later lookup failed: what was found, but try again soon */
const PARTIAL_TTL_MS = 5 * 60 * 1000;
/** Shows followed at most (long franchises), so one request can't turn into hundreds */
const MAX_SHOWS = 30;
const ACCEPT = "application/vnd.api+json";
const FIELDS = "fields%5Banime%5D=canonicalTitle,subtype,startDate,posterImage";

interface Show {
  name: string;
  subtype: string;
  /** "2013-04-07", null when not announced */
  start: string | null;
  poster: string | null;
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};

function toShow(raw: unknown): Show | null {
  const a = obj(obj(raw).attributes);
  if (typeof a.canonicalTitle !== "string" || !a.canonicalTitle.trim()) {
    return null;
  }
  const poster = obj(a.posterImage).medium;
  return {
    name: a.canonicalTitle.trim().slice(0, 300),
    subtype: String(a.subtype ?? "").toLowerCase(),
    start:
      typeof a.startDate === "string" && /^\d{4}-\d\d-\d\d/.test(a.startDate)
        ? a.startDate.slice(0, 10)
        : null,
    poster:
      typeof poster === "string" && /^https?:\/\//i.test(poster)
        ? poster
        : null,
  };
}

/** The anime linked from one show: Kitsu id → details */
export function parseLinkedShows(raw: unknown): Map<string, Show> {
  const { data, included } = obj(raw);
  const linked = new Set(
    (Array.isArray(data) ? data : []).flatMap((r) => {
      const role = obj(obj(r).attributes).role;
      const to = obj(obj(obj(obj(r).relationships).destination).data);
      return (role === "sequel" || role === "prequel") && to.type === "anime"
        ? [String(to.id)]
        : [];
    }),
  );
  const shows = new Map<string, Show>();
  for (const item of Array.isArray(included) ? included : []) {
    const { type, id } = obj(item);
    const show = toShow(item);
    if (
      type === "anime" &&
      typeof id === "string" &&
      /^\d{1,10}$/.test(id) &&
      linked.has(id) &&
      show
    ) {
      shows.set(id, show);
    }
  }
  return shows;
}

export function createAnimeSeasons(opts: {
  fetchFn: FetchFn;
  cache: TtlCache<unknown>;
  timeoutMs?: number;
  apiUrl?: string;
  now?: () => number;
}): AnimeSeasons {
  const now = opts.now ?? Date.now;
  const get = (path: string) =>
    fetchJson(opts.fetchFn, `${opts.apiUrl ?? KITSU_API_URL}${path}`, {
      label: "kitsu seasons",
      timeoutMs: opts.timeoutMs ?? 10_000,
      accept: ACCEPT,
    });
  const linkedTo = async (id: string) =>
    parseLinkedShows(
      await get(
        `/anime/${id}/media-relationships?filter%5Brole%5D=sequel,prequel&include=destination&page%5Blimit%5D=20&${FIELDS}`,
      ),
    );

  async function walk(start: string) {
    const shows = new Map<string, Show>();
    const visited = new Set([start]);
    let complete = true;
    // The first lookup decides whether there's an answer at all; a later one failing only ends that branch
    let found = [await linkedTo(start)];
    for (;;) {
      const next: string[] = [];
      for (const [id, show] of found.flatMap((f) => [...f])) {
        shows.set(id, show);
        if (!visited.has(id) && visited.size < MAX_SHOWS) {
          visited.add(id);
          next.push(id);
        }
      }
      if (!next.length) {
        break;
      }
      const results = await Promise.allSettled(next.map(linkedTo));
      complete &&= results.every((r) => r.status === "fulfilled");
      found = results.flatMap((r) =>
        r.status === "fulfilled" ? [r.value] : [],
      );
    }
    if (shows.size && !shows.has(start)) {
      // Nothing links back to where we started
      const own = toShow(obj(await get(`/anime/${start}?${FIELDS}`)).data);
      if (own) {
        shows.set(start, own);
      }
    }
    const today = new Date(now()).toISOString().slice(0, 10);
    const seasons = [...shows]
      .filter(
        ([id, s]) =>
          id === start ||
          (s.subtype !== "movie" && s.start !== null && s.start <= today),
      )
      .sort(([, a], [, b]) =>
        (a.start ?? "9999").localeCompare(b.start ?? "9999"),
      )
      .map(([id, s]): AnimeSeason => ({
        id: `kitsu:${id}`,
        name: s.name,
        year: s.start ? Number(s.start.slice(0, 4)) : null,
        poster: s.poster,
      }));
    return { seasons: seasons.length > 1 ? seasons : [], complete };
  }

  return async (id) => {
    const match = /^kitsu:(\d{1,10})$/.exec(id);
    if (!match) {
      return [];
    }
    const key = (showId: string) => `seasons:${showId}`;
    const hit = opts.cache.get(key(id));
    if (hit !== undefined) {
      return hit as AnimeSeason[];
    }
    // The walk's own key only shares it between people asking at the same time
    const { seasons, complete } = (await opts.cache.wrap(
      `seasons-walk:${id}`,
      1000,
      () => walk(match[1]),
    )) as Awaited<ReturnType<typeof walk>>;
    // The answer is the same from every season
    for (const showId of new Set([id, ...seasons.map((s) => s.id)])) {
      opts.cache.set(key(showId), seasons, complete ? TTL_MS : PARTIAL_TTL_MS);
    }
    return seasons;
  };
}

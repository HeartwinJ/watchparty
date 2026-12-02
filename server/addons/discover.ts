/**
 * Popular titles per genre for Pick together (server/pickTogether.ts): Cinemeta's "Popular" catalogs (movies,
 * series) and Anime Kitsu's "Most Popular" catalog. Keyless public addons, cached, never anything personal.
 */
import type { TtlCache } from "./cache.ts";
import { CINEMETA_URL, KITSU_URL } from "./catalog.ts";
import { AddonError, fetchJson, type FetchFn } from "./http.ts";

export type DiscoverType = "movie" | "series" | "anime";

/** The genre chips Pick together offers (Cinemeta's names; Kitsu uses the same ones where it has them) */
export const PICK_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "Horror",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
] as const;

/** Genres Kitsu's catalogs can filter by (anime is all animation, so "Animation" just means any anime) */
const KITSU_GENRES = new Set<string>(
  PICK_GENRES.filter((g) => g !== "Animation"),
);

/** Catalog lists change slowly: a few hours of caching keeps a session to a handful of upstream requests */
export const DISCOVER_TTL_MS = 6 * 60 * 60 * 1000;
const DESCRIPTION_MAX = 400;
const GENRES_MAX = 6;

export interface DiscoverItem {
  /** Addon id: "tt0111161" or "kitsu:11" */
  id: string;
  type: DiscoverType;
  name: string;
  year: number | null;
  poster: string | null;
  description: string | null;
  genres: string[];
  /** IMDb-style rating 0–10, null when unknown */
  rating: number | null;
  /** "120 min", as the addon writes it */
  runtime: string | null;
  /** Kitsu lists anime films too; Cinemeta's lists are one type each */
  movie: boolean;
}

const str = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function toItem(raw: unknown, type: DiscoverType): DiscoverItem | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const name = str(r.name);
  const validId =
    id &&
    (type === "anime" ? /^kitsu:\d{1,10}$/.test(id) : /^tt\d{1,10}$/.test(id));
  if (!validId || !name) {
    return null;
  }
  const genreList = Array.isArray(r.genres)
    ? r.genres
    : Array.isArray(r.genre)
      ? r.genre
      : [];
  const genres = [
    ...new Set(
      (genreList as unknown[])
        .map((g) => str(g, 40))
        .filter((g): g is string => g !== null),
    ),
  ].slice(0, GENRES_MAX);
  const rating = Number(r.imdbRating);
  const year = String(r.releaseInfo ?? r.year ?? "").match(/\d{4}/);
  const poster = str(r.poster, 1000);
  return {
    id,
    type,
    name,
    year: year ? Number(year[0]) : null,
    poster: poster && /^https?:\/\//i.test(poster) ? poster : null,
    description: str(r.description, DESCRIPTION_MAX),
    genres,
    rating:
      r.imdbRating !== "" && Number.isFinite(rating) && rating > 0
        ? Math.min(10, Math.round(rating * 10) / 10)
        : null,
    runtime: str(r.runtime, 40),
    movie: type === "movie" || (type === "anime" && r.type === "movie"),
  };
}

export function createDiscover(opts: {
  fetchFn: FetchFn;
  cache: TtlCache<unknown>;
  timeoutMs?: number;
  cinemetaUrl?: string;
  kitsuUrl?: string;
}) {
  const timeoutMs = opts.timeoutMs ?? 10000;
  const cinemeta = opts.cinemetaUrl ?? CINEMETA_URL;
  const kitsu = opts.kitsuUrl ?? KITSU_URL;

  /** Whether `list(type, genre)` can filter by that genre (otherwise it's the unfiltered list) */
  function supportsGenre(type: DiscoverType, genre: string) {
    return type === "anime"
      ? KITSU_GENRES.has(genre)
      : (PICK_GENRES as readonly string[]).includes(genre);
  }

  /** Popular titles of one type, optionally of one genre (an unsupported genre gives the unfiltered list) */
  async function list(
    type: DiscoverType,
    genre: string | null = null,
  ): Promise<DiscoverItem[]> {
    const g = genre && supportsGenre(type, genre) ? genre : null;
    const extra = g ? `/genre=${encodeURIComponent(g)}` : "";
    const url =
      type === "anime"
        ? `${kitsu}/catalog/anime/kitsu-anime-popular${extra}.json`
        : `${cinemeta}/catalog/${type}/top${extra}.json`;
    const label = type === "anime" ? "kitsu catalog" : "cinemeta catalog";
    return opts.cache.wrap(
      `discover:${type}:${g ?? ""}`,
      DISCOVER_TTL_MS,
      async () => {
        const body = await fetchJson(opts.fetchFn, url, { label, timeoutMs });
        const metas = (body as { metas?: unknown } | null)?.metas;
        if (!Array.isArray(metas)) {
          throw new AddonError(label, "invalid_response");
        }
        const seen = new Set<string>();
        const items: DiscoverItem[] = [];
        for (const m of metas) {
          const item = toItem(m, type);
          if (item && !seen.has(item.id)) {
            seen.add(item.id);
            items.push(item);
          }
        }
        return items;
      },
    ) as Promise<DiscoverItem[]>;
  }

  return { list, supportsGenre };
}

export type Discover = ReturnType<typeof createDiscover>;

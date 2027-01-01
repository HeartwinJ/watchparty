/**
 * Home's Explore (signed-in accounts): a hero carousel of five taste picks and rows of titles from the public
 * catalogs (addons/discover.ts), personalised by the account's taste (taste.ts: its swipes and the history of the
 * rooms it hosts). Titles it finished or marked "seen it" are left out; the hero also leaves out what it saved.
 *
 * GET /explore → ExploreResponse {hero, rows, personalized}: the first rows come with their first page of items,
 * the rest with `items: null` (the client loads them as they scroll into view).
 * GET /explore/row/:id?skip= → ExploreRowPage {items, next}: a page of one row (`skip` = the `next` of the page
 * before, 0 for the first).
 * Row ids: `taste:<Genre>`, `popular:movie|series`, `trending:anime`, `rated`, `airing:anime` and `genre:<Genre>`.
 * A failing catalog drops only its rows.
 * GET /explore/like/:kind/:id?genres=&year= → ExploreRowPage: the detail modal's "More like this" (similarTitles).
 */
import express, { type RequestHandler } from "express";
import type { DatabaseSync } from "node:sqlite";
import type { Account } from "./utils/users.ts";
import {
  PAGE_SIZE,
  PICK_GENRES,
  SKIP_MAX,
  type Discover,
  type DiscoverCatalog,
  type DiscoverItem,
  type DiscoverType,
} from "./addons/discover.ts";
import { jitter } from "./pickTogether.ts";
import { buildTasteProfile, listTasteSwipes } from "./taste.ts";

/** Items per row page */
export const ROW_LIMIT = 24;
/** Upstream pages a row walks through at most */
const ROW_MAX_PAGES = 6;
/** Rows sent with their items in GET /explore (after the taste rows) */
const EAGER_ROWS = 3;
/** Taste rows ("Because you like Sci-Fi") at most, and the weight a genre needs for one */
const TASTE_ROWS = 2;
const TASTE_ROW_MIN = 0.25;
export const HERO_SIZE = 5;
/** "More like this": titles shown, of the target's genres how many lists are read, and pages of each */
export const LIKE_LIMIT = 12;
const LIKE_GENRES = 3;
const LIKE_PAGES = 2;
/** A taste profile is rebuilt at most this often per account */
const TASTE_TTL_MS = 5 * 60 * 1000;
const TASTE_CACHE_MAX = 200;
/** A history title's genres that take longer than this are left out of the profile */
const GENRE_LOOKUP_MS = 3000;

const GENRES = PICK_GENRES as readonly string[];

export interface RowSource {
  type: DiscoverType;
  catalog: DiscoverCatalog;
  genre: string | null;
}

export interface RowDef {
  id: string;
  title: string;
  kind: ExploreRow["kind"];
  sources: RowSource[];
}

/** What Explore knows about an account's taste */
export interface ExploreTaste {
  /** Lower-case genre → −1…1 */
  genres: Record<string, number>;
  /** Finished movies and "seen it": never shown */
  exclude: Set<string>;
  /** Saved for later: left out of the hero */
  saved: Set<string>;
}

const both = (catalog: DiscoverCatalog, genre: string | null): RowSource[] => [
  { type: "movie", catalog, genre },
  { type: "series", catalog, genre },
];

/** A row from its id, or null for anything we don't offer */
export function rowDef(id: string): RowDef | null {
  const [head, a, b, ...rest] = id.split(":");
  if (rest.length) {
    return null;
  }
  const genre = (g: string | undefined) =>
    g !== undefined && GENRES.includes(g) ? g : null;
  switch (head) {
    case "taste": {
      const g = genre(a);
      return g && b === undefined
        ? {
            id,
            title: `Because you like ${g}`,
            kind: "mixed",
            sources: both("popular", g),
          }
        : null;
    }
    case "popular":
      return (a === "movie" || a === "series") && b === undefined
        ? {
            id,
            title: a === "movie" ? "Popular movies" : "Popular series",
            kind: a,
            sources: [{ type: a, catalog: "popular", genre: null }],
          }
        : null;
    case "trending":
    case "airing":
      return a === "anime" && b === undefined
        ? {
            id,
            title:
              head === "trending" ? "Trending anime" : "Airing now · Anime",
            kind: "anime",
            sources: [{ type: "anime", catalog: head, genre: null }],
          }
        : null;
    case "rated":
      return a === undefined
        ? {
            id,
            title: "Top rated",
            kind: "mixed",
            sources: both("rated", null),
          }
        : null;
    case "genre": {
      const g = genre(a);
      return g && b === undefined
        ? { id, title: g, kind: "mixed", sources: both("popular", g) }
        : null;
    }
    default:
      return null;
  }
}

/** Lower-case genres of an item; anime counts as animation (like Pick together) */
function itemGenres(item: Pick<DiscoverItem, "type" | "genres">): string[] {
  const g = item.genres.map((x) => x.toLowerCase());
  return item.type === "anime" && !g.includes("animation")
    ? [...g, "animation"]
    : g;
}

/** −1…1: how well an item matches the taste (0 without taste or genres) */
export function tasteMatch(
  genres: Record<string, number>,
  item: DiscoverItem,
): number {
  const g = itemGenres(item);
  if (!g.length) {
    return 0;
  }
  return g.reduce((s, x) => s + (genres[x] ?? 0), 0) / g.length;
}

/** The account's strongest genres (our genre names), strongest first */
export function topGenres(
  genres: Record<string, number>,
  max = TASTE_ROWS,
  min = TASTE_ROW_MIN,
): string[] {
  return GENRES.map((g, i) => ({ g, w: genres[g.toLowerCase()] ?? 0, i }))
    .filter((x) => x.w >= min)
    .sort((x, y) => y.w - x.w || x.i - y.i)
    .slice(0, max)
    .map((x) => x.g);
}

/**
 * The rows, in order: taste rows, popular movies/series, trending anime, top rated, airing anime, then a row per
 * remaining genre, the account's favourite genres first (the order of PICK_GENRES without taste).
 */
export function exploreRowDefs(genres: Record<string, number>): RowDef[] {
  const top = topGenres(genres);
  const ids = [
    ...top.map((g) => `taste:${g}`),
    "popular:movie",
    "popular:series",
    "trending:anime",
    "rated",
    "airing:anime",
    ...GENRES.map((g, i) => ({ g, w: genres[g.toLowerCase()] ?? 0, i }))
      .filter((x) => !top.includes(x.g))
      .sort((x, y) => y.w - x.w || x.i - y.i)
      .map((x) => `genre:${x.g}`),
  ];
  return ids.map((id) => rowDef(id)!);
}

/** What the client gets for a catalog item */
export function toExploreItem(item: DiscoverItem): ExploreItem {
  return {
    id: item.id,
    kind: item.type,
    type: item.movie ? "movie" : "series",
    name: item.name,
    year: item.year,
    poster: item.poster,
    rating: item.rating,
    genres: item.genres,
  };
}

function toHeroItem(item: DiscoverItem): ExploreHeroItem {
  return {
    ...toExploreItem(item),
    description: item.description,
    runtime: item.runtime,
    background: item.background,
    logo: item.logo,
  };
}

/** Interleaves lists: a1, b1, a2, b2, … */
export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const l of lists) {
      if (i < l.length) {
        out.push(l[i]);
      }
    }
  }
  return out;
}

/**
 * One page of a row: its sources' lists interleaved page by page (the upstream pages are cached), without excluded
 * titles or repeats, from position `skip` of that sequence. `next` is where the following page starts, null at the
 * end. Throws when every source fails on the first page.
 */
export async function rowPage(
  discover: Discover,
  def: RowDef,
  skip: number,
  exclude: Set<string>,
  limit = ROW_LIMIT,
): Promise<{ items: DiscoverItem[]; next: number | null }> {
  const items: DiscoverItem[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (let page = 0; page < ROW_MAX_PAGES; page++) {
    const results = await Promise.allSettled(
      def.sources.map((s) => {
        const upstreamSkip = page * PAGE_SIZE[s.type];
        return upstreamSkip > SKIP_MAX
          ? Promise.resolve([])
          : discover.list(s.type, s.genre, {
              catalog: s.catalog,
              skip: upstreamSkip,
            });
      }),
    );
    if (results.every((r) => r.status === "rejected")) {
      if (page === 0) {
        throw (results[0] as PromiseRejectedResult).reason;
      }
      break;
    }
    const merged = interleave(
      results.map((r) => (r.status === "fulfilled" ? r.value : [])),
    );
    if (!merged.length) {
      break;
    }
    for (const item of merged) {
      if (seen.has(item.id)) {
        continue;
      }
      seen.add(item.id);
      const at = index++;
      if (at < skip || exclude.has(item.id)) {
        continue;
      }
      if (items.length >= limit) {
        return { items, next: at };
      }
      items.push(item);
    }
  }
  return { items, next: null };
}

/**
 * Five hero picks from a pool of catalog items: the best taste matches (popular, well rated, with background art)
 * that aren't excluded or saved, at most three of one kind while there are others, shuffled a little per account and day.
 */
export function pickHero(
  pool: DiscoverItem[][],
  taste: ExploreTaste,
  seed: string,
  size = HERO_SIZE,
): DiscoverItem[] {
  const scored = new Map<string, { item: DiscoverItem; score: number }>();
  for (const list of pool) {
    list.forEach((item, i) => {
      if (taste.exclude.has(item.id) || taste.saved.has(item.id)) {
        return;
      }
      let score = tasteMatch(taste.genres, item) * 3;
      score += (1 - i / Math.max(1, list.length)) * 2;
      if (item.rating !== null) {
        score += Math.max(-1.5, Math.min(1.5, (item.rating - 6.5) * 0.4));
      }
      score += item.background ? 1 : -3;
      score += jitter(seed, item.id) * 1.5;
      const prev = scored.get(item.id);
      if (!prev || prev.score < score) {
        scored.set(item.id, { item, score });
      }
    });
  }
  const ranked = [...scored.values()].sort((a, b) => b.score - a.score);
  const perKind: Record<string, number> = {};
  const out: DiscoverItem[] = [];
  const rest: DiscoverItem[] = [];
  for (const { item } of ranked) {
    if (out.length >= size) {
      break;
    }
    if ((perKind[item.type] ?? 0) >= 3) {
      rest.push(item);
      continue;
    }
    perKind[item.type] = (perKind[item.type] ?? 0) + 1;
    out.push(item);
  }
  // Not enough of the other kinds: fill up with the best of the rest
  return [...out, ...rest].slice(0, size);
}

/** The title "More like this" is for */
export interface LikeTarget {
  id: string;
  kind: DiscoverType;
  genres: string[];
  year: number | null;
}

/** The lists "More like this" draws from: the popular titles of up to three of the target's genres (or of its kind) */
export function likeSources(target: LikeTarget): RowSource[] {
  const genres = GENRES.filter((g) =>
    target.genres.some((x) => x.toLowerCase() === g.toLowerCase()),
  ).slice(0, LIKE_GENRES);
  return (genres.length ? genres : [null]).map((genre) => ({
    type: target.kind,
    catalog: "popular" as const,
    genre,
  }));
}

/**
 * "More like this": the titles from the pool that share the most genres with the target (Jaccard overlap of all its
 * genres, not just the ones with lists), then the closest in year, well rated and popular, shuffled a little per
 * target so neighbouring titles don't all show the same dozen. Never the target itself or an excluded title.
 */
export function similarTitles(
  pool: DiscoverItem[][],
  target: LikeTarget,
  exclude: Set<string>,
  limit = LIKE_LIMIT,
): DiscoverItem[] {
  const want = new Set(
    itemGenres({ type: target.kind, genres: target.genres }),
  );
  const scored = new Map<string, { item: DiscoverItem; score: number }>();
  for (const list of pool) {
    list.forEach((item, i) => {
      if (item.id === target.id || exclude.has(item.id)) {
        return;
      }
      const have = itemGenres(item);
      const shared = have.filter((g) => want.has(g)).length;
      const union = new Set([...want, ...have]).size;
      let score = union ? (shared / union) * 6 : 0;
      if (target.year !== null && item.year !== null) {
        score += Math.max(0, 1 - Math.abs(target.year - item.year) / 15) * 1.5;
      }
      if (item.rating !== null) {
        score += Math.max(-1, Math.min(1, (item.rating - 6.5) * 0.3));
      }
      score += 1 - i / Math.max(1, list.length);
      score += jitter(target.id, item.id) * 2;
      const prev = scored.get(item.id);
      if (!prev || prev.score < score) {
        scored.set(item.id, { item, score });
      }
    });
  }
  return [...scored.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.item);
}

/** Day number in UTC: the hero's shuffle changes daily */
const day = (now: number) => Math.floor(now / 86_400_000);

export type ExploreRouterOptions = {
  db: DatabaseSync;
  requireAccount: RequestHandler;
  discover: Discover;
  /** A title's genres for the taste profile (the catalog's meta, cached) */
  genresOf: (type: PickContentType, id: string) => Promise<string[]>;
  /** Base ids on the account's Watch later list (left out of the hero; read on every request) */
  savedIds?: (userId: string) => Iterable<string>;
  now?: () => number;
  /** For tests: the genre lookup timeout and the taste cache's size */
  genreTimeoutMs?: number;
  tasteCacheMax?: number;
};

export function createExploreRouter(opts: ExploreRouterOptions) {
  const { db, requireAccount, discover } = opts;
  const now = opts.now ?? Date.now;
  const router = express.Router();
  const tasteCache = new Map<string, { at: number; taste: ExploreTaste }>();

  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T) =>
    Promise.race([
      p,
      new Promise<T>((resolve) => {
        const t = setTimeout(() => resolve(fallback), ms);
        t.unref?.();
      }),
    ]);

  /** The taste profile (cached for a few minutes) plus what's saved right now */
  async function tasteFor(userId: string): Promise<ExploreTaste> {
    const taste = await profileFor(userId);
    return {
      ...taste,
      saved: new Set([...taste.saved, ...(opts.savedIds?.(userId) ?? [])]),
    };
  }

  async function profileFor(userId: string): Promise<ExploreTaste> {
    const hit = tasteCache.get(userId);
    if (hit && now() - hit.at < TASTE_TTL_MS) {
      return hit.taste;
    }
    const profile = await buildTasteProfile(db, userId, (type, id) =>
      withTimeout(
        opts.genresOf(type, id),
        opts.genreTimeoutMs ?? GENRE_LOOKUP_MS,
        [],
      ),
    );
    const saved = new Set([
      ...listTasteSwipes(db, userId)
        .filter((s) => s.vote === "later")
        .map((s) => s.itemId),
    ]);
    const taste = { genres: profile.genres, exclude: profile.exclude, saved };
    tasteCache.delete(userId);
    tasteCache.set(userId, { at: now(), taste });
    while (tasteCache.size > (opts.tasteCacheMax ?? TASTE_CACHE_MAX)) {
      tasteCache.delete(tasteCache.keys().next().value!);
    }
    return taste;
  }

  router.get("/explore", requireAccount, async (_req, res) => {
    const user: Account = res.locals.user;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const taste = await tasteFor(user.id);
      const defs = exploreRowDefs(taste.genres);
      const tasteRows = defs.filter((d) => d.id.startsWith("taste:")).length;
      const eager = tasteRows + EAGER_ROWS;
      // The hero's pool: the first pages of the taste and popular lists (the same
      // requests: asked for together, so that a catalog that hangs is waited for once)
      const poolSources: RowSource[] = [
        ...defs.slice(0, tasteRows).flatMap((d) => d.sources),
        { type: "movie", catalog: "popular", genre: null },
        { type: "series", catalog: "popular", genre: null },
        { type: "anime", catalog: "trending", genre: null },
      ];
      const [pages, pool] = await Promise.all([
        Promise.allSettled(
          defs
            .slice(0, eager)
            .map((d) => rowPage(discover, d, 0, taste.exclude)),
        ),
        Promise.allSettled(
          poolSources.map((s) =>
            discover.list(s.type, s.genre, { catalog: s.catalog }),
          ),
        ),
      ]);
      const rows: ExploreRow[] = [];
      defs.forEach((d, i) => {
        if (i >= eager) {
          rows.push({
            id: d.id,
            title: d.title,
            kind: d.kind,
            items: null,
            next: 0,
          });
          return;
        }
        const page = pages[i];
        // A failing catalog (or an empty list) drops only its rows
        if (page.status === "fulfilled" && page.value.items.length) {
          rows.push({
            id: d.id,
            title: d.title,
            kind: d.kind,
            items: page.value.items.map(toExploreItem),
            next: page.value.next,
          });
        }
      });
      const hero = pickHero(
        pool.flatMap((p) => (p.status === "fulfilled" ? [p.value] : [])),
        taste,
        `${user.id}|${day(now())}`,
      ).map(toHeroItem);
      const body: ExploreResponse = {
        hero,
        rows,
        personalized: Object.keys(taste.genres).length > 0,
      };
      res.json(body);
    } catch (e) {
      console.warn("[explore] failed:", e instanceof Error ? e.name : "error");
      res.status(500).json({ error: "internal_error" });
    }
  });

  router.get("/explore/row/:id", requireAccount, async (req, res) => {
    const user: Account = res.locals.user;
    res.setHeader("Cache-Control", "private, no-store");
    const def = rowDef(String(req.params.id));
    const rawSkip = req.query.skip ?? "0";
    const skip = typeof rawSkip === "string" ? Number(rawSkip) : NaN;
    if (!def || !Number.isInteger(skip) || skip < 0 || skip > 1000) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    try {
      const taste = await tasteFor(user.id);
      const page = await rowPage(discover, def, skip, taste.exclude);
      const body: ExploreRowPage = {
        items: page.items.map(toExploreItem),
        next: page.next,
      };
      res.json(body);
    } catch {
      res.status(502).json({ error: "upstream_error" });
    }
  });

  router.get("/explore/like/:kind/:id", requireAccount, async (req, res) => {
    const user: Account = res.locals.user;
    res.setHeader("Cache-Control", "private, no-store");
    const kind = String(req.params.kind);
    const id = String(req.params.id);
    const rawGenres = req.query.genres ?? "";
    const rawYear = req.query.year ?? "";
    const year = rawYear === "" ? null : Number(rawYear);
    if (
      (kind !== "movie" && kind !== "series" && kind !== "anime") ||
      !id ||
      id.length > 100 ||
      typeof rawGenres !== "string" ||
      rawGenres.length > 300 ||
      (year !== null && (!Number.isInteger(year) || year < 1800 || year > 3000))
    ) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const target: LikeTarget = {
      id,
      kind,
      genres: rawGenres
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean)
        .slice(0, 10),
      year,
    };
    try {
      const taste = await tasteFor(user.id);
      const lists = await Promise.allSettled(
        likeSources(target).flatMap((s) =>
          Array.from({ length: LIKE_PAGES }, (_, page) =>
            discover.list(s.type, s.genre, {
              catalog: s.catalog,
              skip: page * PAGE_SIZE[s.type],
            }),
          ),
        ),
      );
      const pool = lists.flatMap((l) =>
        l.status === "fulfilled" ? [l.value] : [],
      );
      if (!pool.length) {
        throw new Error("upstream");
      }
      const body: ExploreRowPage = {
        items: similarTitles(pool, target, taste.exclude).map(toExploreItem),
        next: null,
      };
      res.json(body);
    } catch {
      res.status(502).json({ error: "upstream_error" });
    }
  });

  return router;
}

/**
 * /addon/* routes: title search, metadata, AIOStreams streams, subtitles and
 * next episode. All behind requireAuth (app.ts passes requireMember).
 * Only /addon/streams needs AIOStreams; search, meta, subtitles and next episode
 * use the keyless public addons (Cinemeta, Kitsu, OpenSubtitles v3) and work
 * without AIOSTREAMS_MANIFEST_URL. /addon/status tells the client which is which.
 */
import express, { type RequestHandler, type Response } from "express";
import { createAioStreams } from "./aiostreams.ts";
import { createAnimeSeasons } from "./animeSeasons.ts";
import { TtlCache } from "./cache.ts";
import { createCatalog, NotFoundError } from "./catalog.ts";
import { createDiscover } from "./discover.ts";
import { AddonError, createRedactor, type FetchFn } from "./http.ts";
import { isContentId, isContentType, parseContentId } from "./ids.ts";
import {
  createEpisodeResolver,
  createNextEpisodeResolver,
  type EpisodeResolver,
  type NextEpisodeResolver,
} from "./nextEpisode.ts";
import { rankStreams } from "./streamParser.ts";
import { createStreamRegistry, streamKey } from "./streamRegistry.ts";
import { createSubtitles, parseLangList } from "./subtitles.ts";

export type AddonRouterOptions = {
  /** AIOSTREAMS_MANIFEST_URL. /addon/streams answers 503 while it's empty; the keyless routes still work. */
  manifestUrl: string;
  /** SUBTITLE_LANGS, e.g. "en,es" */
  subtitleLangs: string;
  requireAuth: RequestHandler;
  /** For the public addons (Cinemeta, Kitsu, OpenSubtitles); app.ts passes utils/ssrf.ts safeFetch */
  fetchFn: FetchFn;
  /** For the owner's AIOStreams host (may be on a private network, so no SSRF guard). */
  aioFetchFn?: FetchFn;
  timeoutMs?: number;
  aioTimeoutMs?: number;
  /** CINEMETA_URL / KITSU_URL (default: the public addons) */
  cinemetaUrl?: string;
  kitsuUrl?: string;
  log?: (msg: string) => void;
};

const MAX_QUERY_LENGTH = 100;
const BINGE_GROUP_MAX = 300;

export type AddonServiceOptions = Omit<AddonRouterOptions, "requireAuth">;

/**
 * The addon clients behind /addon/*, shared with the rooms (next episode). Build it once in app.ts and pass it
 * to createAddonRouter so both use the same caches.
 */
export function createAddonServices(opts: AddonServiceOptions) {
  const configured = Boolean(opts.manifestUrl.trim());
  const redact = createRedactor(opts.manifestUrl.trim());
  const log = (msg: string) => (opts.log ?? console.warn)(redact(msg));

  const metaCache = new TtlCache<unknown>({ maxEntries: 500 });
  // ~200 streams per entry, a few hundred KB each at most
  const streamCache = new TtlCache<unknown>({ maxEntries: 100 });
  const catalog = createCatalog({
    fetchFn: opts.fetchFn,
    cache: metaCache,
    timeoutMs: opts.timeoutMs,
    cinemetaUrl: opts.cinemetaUrl,
    kitsuUrl: opts.kitsuUrl,
  });
  // Pick together's popular titles per genre and Home's Explore rows (cached for hours)
  const discover = createDiscover({
    fetchFn: opts.fetchFn,
    cache: new TtlCache<unknown>({ maxEntries: 600 }),
    timeoutMs: opts.timeoutMs,
    cinemetaUrl: opts.cinemetaUrl,
    kitsuUrl: opts.kitsuUrl,
  });
  const subtitles = createSubtitles({
    fetchFn: opts.fetchFn,
    cache: metaCache,
    catalog,
    preferredLangs: parseLangList(opts.subtitleLangs || "en"),
    timeoutMs: opts.timeoutMs,
  });
  const animeSeasons = createAnimeSeasons({
    fetchFn: opts.fetchFn,
    cache: new TtlCache<unknown>({ maxEntries: 1000 }),
    timeoutMs: opts.timeoutMs,
  });
  // Playback URLs AIOStreams handed out (hashes only), see streamRegistry.ts
  const aioUrls = createStreamRegistry();
  const aio = configured
    ? createAioStreams({
        manifestUrl: opts.manifestUrl,
        fetchFn: opts.aioFetchFn ?? fetch,
        cache: streamCache,
        timeoutMs: opts.aioTimeoutMs,
        registry: aioUrls,
      })
    : null;
  /** The AIOStreams host's origin ("https://aio.example.com"), null when it isn't configured or can't be parsed */
  const aioOrigin = (() => {
    if (!configured) {
      return null;
    }
    try {
      return new URL(opts.manifestUrl.trim()).origin;
    } catch {
      return null;
    }
  })();
  /**
   * Whether `url` (fragment ignored) is an AIOStreams stream: one that AIOStreams handed out in the last 7 days. Any
   * other URL on the AIOStreams host doesn't count (a room host could otherwise fetch any page of it through us).
   * False without AIOStreams.
   */
  const isAioStream = (url: string): boolean => {
    if (!aio) {
      return false;
    }
    const key = streamKey(url);
    if (!key) {
      return false;
    }
    return aioUrls.has(key);
  };
  /** Null when AIOStreams isn't configured (the room then never offers a next episode) */
  const nextEpisode: NextEpisodeResolver | null = aio
    ? createNextEpisodeResolver({ catalog, aio, log })
    : null;
  /** The room's episode list: a stream for any episode of the current show (null without AIOStreams) */
  const episode: EpisodeResolver | null = aio
    ? createEpisodeResolver({ catalog, animeSeasons, aio, log })
    : null;
  return {
    configured,
    log,
    catalog,
    animeSeasons,
    discover,
    subtitles,
    aio,
    nextEpisode,
    episode,
    aioOrigin,
    isAioStream,
  };
}

export type AddonServices = ReturnType<typeof createAddonServices>;

export function createAddonRouter(
  opts: AddonRouterOptions,
  services: AddonServices = createAddonServices(opts),
) {
  const router = express.Router();
  const { configured, log, catalog, animeSeasons, subtitles, aio } = services;

  router.use("/addon", opts.requireAuth);

  /** For routes that need AIOStreams (streams) */
  const requireAio: RequestHandler = (_req, res, next) => {
    if (!configured || !aio) {
      res.status(503).json({ error: "aiostreams_not_configured" });
      return;
    }
    next();
  };

  // What works on this server: the picker hides Movies & Shows without streams
  router.get("/addon/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ streams: configured });
  });

  const fail = (res: Response, route: string, e: unknown) => {
    // Not for the browser to keep: it should work again as soon as the add-on server does
    res.setHeader("Cache-Control", "no-store");
    if (e instanceof NotFoundError) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (e instanceof AddonError) {
      log(`[addon] ${route} failed: ${e.message}`);
      res.status(502).json({
        error: e.kind === "timeout" ? "upstream_timeout" : "upstream_error",
      });
      return;
    }
    // Unexpected bug: log only the error name so nothing upstream-supplied leaks
    log(`[addon] ${route} failed: ${(e as Error)?.name ?? "error"}`);
    res.status(500).json({ error: "internal_error" });
  };

  const validParams: RequestHandler = (req, res, next) => {
    if (!isContentType(req.params.type) || !isContentId(req.params.id)) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    next();
  };

  router.get("/addon/search", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (!q || q.length > MAX_QUERY_LENGTH) {
      res.status(400).json({ error: "invalid_query" });
      return;
    }
    try {
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(await catalog.search(q));
    } catch (e) {
      fail(res, "search", e);
    }
  });

  router.get("/addon/meta/:type/:id", validParams, async (req, res) => {
    const { type, id } = req.params as {
      type: "movie" | "series" | "anime";
      id: string;
    };
    try {
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(await catalog.meta(type, parseContentId(id)!.base));
    } catch (e) {
      fail(res, "meta", e);
    }
  });

  // An anime's seasons, each a show of its own at Kitsu (empty for anything else)
  router.get("/addon/seasons/:type/:id", validParams, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(
        await animeSeasons(parseContentId(req.params.id as string)!.base),
      );
    } catch (e) {
      fail(res, "seasons", e);
    }
  });

  router.get(
    "/addon/streams/:type/:id",
    requireAio,
    validParams,
    async (req, res) => {
      const { type, id } = req.params as {
        type: "movie" | "series" | "anime";
        id: string;
      };
      const bingeGroup =
        typeof req.query.bingeGroup === "string"
          ? req.query.bingeGroup.slice(0, BINGE_GROUP_MAX)
          : undefined;
      try {
        const raw = await aio!.rawStreams(type, id);
        // Playback URLs are per-stream links, but still don't let proxies cache them
        res.setHeader("Cache-Control", "no-store");
        res.json(rankStreams(raw, { bingeGroup }));
      } catch (e) {
        fail(res, "streams", e);
      }
    },
  );

  router.get("/addon/subtitles/:type/:id", validParams, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(await subtitles.list(req.params.id as string));
    } catch (e) {
      fail(res, "subtitles", e);
    }
  });

  router.get("/addon/next/:type/:id", validParams, async (req, res) => {
    const { type, id } = req.params as {
      type: "movie" | "series" | "anime";
      id: string;
    };
    try {
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json({ next: await catalog.nextEpisode(type, id) });
    } catch (e) {
      fail(res, "next", e);
    }
  });

  return router;
}

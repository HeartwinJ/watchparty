/**
 * Next episode: finds the episode after the room's current one and picks a stream for it, so the room
 * can play it without anyone opening the picker. Used by the room (server/room/nextEpisode.ts), not by an HTTP route.
 * The episode list (server/room/episodes.ts) picks a stream for any episode of the show the same way.
 *
 * The stream URL that comes back is an AIOStreams playback URL. It goes straight into the room's media (with a
 * readable name in the fragment, like the picker does) and is never logged.
 */
import type { AnimeSeasons } from "./animeSeasons.ts";
import { NotFoundError, type Catalog, type Episode } from "./catalog.ts";
import { parseContentId, type ContentType } from "./ids.ts";
import { rankStreams, type StreamDTO, type Tier } from "./streamParser.ts";

export type NextEpisodeResult =
  /** No next episode (finale, not aired yet, unknown id) */
  | { kind: "none" }
  /** There is (or may be) a next episode, but no playable stream for it, or a lookup failed */
  | { kind: "failed"; meta: VideoMeta | null; thumbnail: string | null }
  | { kind: "found"; meta: VideoMeta; thumbnail: string | null; url: string };

export type NextEpisodeResolver = (
  current: VideoMeta,
) => Promise<NextEpisodeResult>;

export type EpisodeResult =
  | { kind: "found"; meta: VideoMeta; name: string; url: string }
  | {
      kind: "failed";
      reason: "not_found" | "not_aired" | "no_stream" | "unavailable";
    };

/** Finds episode `id` of the show `current` is from, and a stream for it */
export type EpisodeResolver = (
  current: VideoMeta,
  id: string,
) => Promise<EpisodeResult>;

/** Tiers we'll pick automatically, best first ("unlikely" streams are only played when someone picks them) */
const AUTO_TIERS: readonly Tier[] = [
  "direct",
  "convert-light",
  "convert-heavy",
];

/**
 * The stream to play for the next episode: the same `bingeGroup` (release/quality) as the current one first, then
 * the best tier (direct > convert-light > convert-heavy, never "unlikely"), then the highest score.
 */
export function chooseNextStream(
  streams: StreamDTO[],
  bingeGroup: string | null,
): StreamDTO | null {
  const candidates = streams.filter((s) => AUTO_TIERS.includes(s.tier));
  const best = (list: StreamDTO[]) =>
    list.reduce<StreamDTO | null>((acc, s) => {
      if (!acc) {
        return s;
      }
      const byTier = AUTO_TIERS.indexOf(s.tier) - AUTO_TIERS.indexOf(acc.tier);
      // Ties keep the earlier one (AIOStreams' own order)
      return byTier < 0 || (byTier === 0 && s.score > acc.score) ? s : acc;
    }, null);
  if (bingeGroup) {
    const same = best(candidates.filter((s) => s.bingeGroup === bingeGroup));
    if (same) {
      return same;
    }
  }
  return best(candidates);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "S01E03", or "E05" without a season (same as the client's episodeCode) */
export function episodeCode(season: number | null, episode: number | null) {
  if (episode === null) {
    return "";
  }
  return season === null
    ? `E${pad2(episode)}`
    : `S${pad2(season)}E${pad2(episode)}`;
}

/**
 * Same format as the client's `withDisplayName` (src/components/App/logic/media.ts): the readable name rides in the
 * URL fragment so the top bar, chat and queue show it instead of the credential-bearing playback URL.
 */
export function withDisplayName(url: string, name: string): string {
  const encoded = "wp-name=" + encodeURIComponent(name);
  return url.includes("#") ? `${url}&${encoded}` : `${url}#${encoded}`;
}

/** The VideoMeta of `episode`, carrying over the show's fields from the current one */
export function nextVideoMeta(
  current: VideoMeta,
  episode: Episode,
  bingeGroup: string | null,
): VideoMeta {
  return {
    source: "aiostreams",
    type: current.type,
    id: episode.id,
    imdbId: current.imdbId,
    season: episode.season,
    episode: episode.episode,
    title: current.title,
    episodeTitle: episode.title ? episode.title.slice(0, 300) : null,
    poster: current.poster,
    bingeGroup: bingeGroup ? bingeGroup.slice(0, 300) : null,
  };
}

/** Whether the room's video is an episode we can look past */
export function isEpisodeMeta(meta: VideoMeta | null): meta is VideoMeta {
  return Boolean(
    meta &&
    (meta.type === "series" || meta.type === "anime") &&
    meta.episode !== null,
  );
}

type StreamSource = {
  aio: { rawStreams: (type: ContentType, id: string) => Promise<unknown[]> };
  /** Gets fixed-string messages only (AddonError), already redacted by the caller */
  log?: (msg: string) => void;
};

/** The stream to play for `episode` of the current show (null: none is playable, or the lookup failed) */
async function streamFor(
  opts: StreamSource,
  current: VideoMeta,
  episode: Episode,
): Promise<{ meta: VideoMeta; name: string; url: string } | null> {
  let stream: StreamDTO | null;
  try {
    const raw = await opts.aio.rawStreams(current.type, episode.id);
    // No limit: the right bingeGroup may rank below the first 60
    const { streams } = rankStreams(raw, {
      bingeGroup: current.bingeGroup ?? undefined,
      limit: Infinity,
    });
    stream = chooseNextStream(streams, current.bingeGroup);
  } catch (e) {
    (opts.log ?? console.warn)(
      `[next-episode] streams failed: ${errorText(e)}`,
    );
    return null;
  }
  if (!stream) {
    return null;
  }
  const meta = nextVideoMeta(current, episode, stream.bingeGroup);
  const name = `${current.title} · ${episodeCode(meta.season, meta.episode)}`;
  return { meta, name, url: withDisplayName(stream.url, name) };
}

export function createNextEpisodeResolver(
  opts: StreamSource & { catalog: Pick<Catalog, "nextEpisode"> },
): NextEpisodeResolver {
  const log = opts.log ?? console.warn;
  return async (current) => {
    if (!isEpisodeMeta(current)) {
      return { kind: "none" };
    }
    let episode: Episode | null;
    try {
      episode = await opts.catalog.nextEpisode(current.type, current.id);
    } catch (e) {
      if (e instanceof NotFoundError) {
        return { kind: "none" };
      }
      log(`[next-episode] lookup failed: ${errorText(e)}`);
      return { kind: "failed", meta: null, thumbnail: null };
    }
    if (!episode) {
      return { kind: "none" };
    }
    const thumbnail = episode.thumbnail;
    const found = await streamFor(opts, current, episode);
    if (!found) {
      return {
        kind: "failed",
        meta: nextVideoMeta(current, episode, null),
        thumbnail,
      };
    }
    return { kind: "found", meta: found.meta, thumbnail, url: found.url };
  };
}

/** For the episode list: like the next episode, but for the one someone chose */
export function createEpisodeResolver(
  opts: StreamSource & {
    catalog: Pick<Catalog, "meta">;
    /** An anime's other seasons are shows of their own at Kitsu */
    animeSeasons: AnimeSeasons;
  },
): EpisodeResolver {
  const log = opts.log ?? console.warn;
  return async (current, id) => {
    const show = isEpisodeMeta(current) ? parseContentId(current.id) : null;
    const wanted = parseContentId(id)?.base;
    if (!show || !wanted) {
      return { kind: "failed", reason: "not_found" };
    }
    let from = current;
    let episode: Episode | undefined;
    try {
      // Only episodes of the show that's playing, or of its other seasons
      if (
        wanted !== show.base &&
        !(await opts.animeSeasons(show.base)).some((s) => s.id === wanted)
      ) {
        return { kind: "failed", reason: "not_found" };
      }
      const meta = await opts.catalog.meta(current.type, wanted);
      episode = meta.seasons
        .flatMap((s) => s.episodes)
        .find((e) => e.id === id);
      if (wanted !== show.base) {
        from = {
          ...current,
          title: meta.name.slice(0, 300),
          poster: meta.poster,
          imdbId: meta.imdbId,
        };
      }
    } catch (e) {
      if (e instanceof NotFoundError) {
        return { kind: "failed", reason: "not_found" };
      }
      log(`[episodes] lookup failed: ${errorText(e)}`);
      return { kind: "failed", reason: "unavailable" };
    }
    if (!episode) {
      return { kind: "failed", reason: "not_found" };
    }
    if (episode.released && Date.parse(episode.released) > Date.now()) {
      return { kind: "failed", reason: "not_aired" };
    }
    const found = await streamFor(opts, from, episode);
    return found
      ? { kind: "found", ...found }
      : { kind: "failed", reason: "no_stream" };
  };
}

// AddonError messages are fixed strings; anything else only logs its name so nothing upstream-supplied leaks
const errorText = (e: unknown) =>
  (e as Error)?.name === "AddonError" || (e as Error)?.name === "NotFoundError"
    ? (e as Error).message
    : ((e as Error)?.name ?? "error");

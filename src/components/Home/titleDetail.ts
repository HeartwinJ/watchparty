import type { Episode, Meta } from "../../api/addons";

/** The detail modal's series logic (pure): where the account is in a show and what Watch plays */

/** The base id of a series progress row: "meta:tt0903747" → "tt0903747" */
export const progressBaseId = (seriesId: string) =>
  seriesId.replace(/^meta:/, "");

/** The account's progress in this title, if any */
export function progressFor(
  all: SeriesProgressItem[],
  id: string,
): SeriesProgressItem | null {
  return all.find((p) => progressBaseId(p.seriesId) === id) ?? null;
}

/** Episodes in watching order: regular seasons first, specials (season 0) last */
export function orderedEpisodes(meta: Pick<Meta, "seasons">): Episode[] {
  const seasons = [...meta.seasons].sort(
    (a, b) =>
      (a.season === 0 ? 1 : 0) - (b.season === 0 ? 1 : 0) ||
      a.season - b.season,
  );
  return seasons.flatMap((s) =>
    [...s.episodes].sort((a, b) => a.episode - b.episode),
  );
}

/** Kitsu episodes have no real season: progress stores null for them */
const sameEpisode = (
  ep: Pick<Episode, "season" | "episode">,
  p: Pick<SeriesProgressItem, "season" | "episode">,
) => ep.episode === p.episode && (p.season === null || ep.season === p.season);

export type EpisodeState = "watched" | "current" | "unwatched";

/** Watched (before the account's episode, or it when finished), current (in progress) or not yet */
export function episodeState(
  episodes: Episode[],
  ep: Episode,
  progress: SeriesProgressItem | null,
): EpisodeState {
  if (!progress) {
    return "unwatched";
  }
  const at = episodes.findIndex((e) => sameEpisode(e, progress));
  if (at < 0) {
    return "unwatched";
  }
  const i = episodes.indexOf(ep);
  if (i < at) {
    return "watched";
  }
  if (i === at) {
    return progress.finished ? "watched" : "current";
  }
  return "unwatched";
}

/**
 * What Watch plays for a series: the episode the account is in, the one after it once that's finished, or the first
 * one; null when there are no episodes (or it finished the last one).
 */
export function nextEpisode(
  meta: Pick<Meta, "seasons">,
  progress: SeriesProgressItem | null,
): { episode: Episode; resume: boolean } | null {
  const episodes = orderedEpisodes(meta).filter((e) => e.season !== 0);
  if (!episodes.length) {
    return null;
  }
  if (!progress) {
    return { episode: episodes[0], resume: false };
  }
  const at = episodes.findIndex((e) => sameEpisode(e, progress));
  if (at < 0) {
    return { episode: episodes[0], resume: false };
  }
  if (!progress.finished) {
    return { episode: episodes[at], resume: true };
  }
  return at + 1 < episodes.length
    ? { episode: episodes[at + 1], resume: false }
    : null;
}

/** The season to show first: the one the next episode is in, else the first regular season */
export function initialSeason(
  meta: Pick<Meta, "seasons">,
  next: Episode | null,
): number | null {
  if (next) {
    return next.season;
  }
  const regular = meta.seasons.find((s) => s.season !== 0);
  return regular?.season ?? meta.seasons[0]?.season ?? null;
}

/** "S1 E4" */
export const shortEpisode = (ep: Pick<Episode, "season" | "episode">) =>
  `S${ep.season} E${ep.episode}`;

/** Genres Explore has rows for (server/addons/discover.ts PICK_GENRES): "More like this" uses the first match */
export const EXPLORE_GENRES = [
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
];

/** The row id of "More like this" for a title, or null when none of its genres has one */
export function moreLikeThisRow(
  kind: ExploreItem["kind"],
  genres: string[],
): string | null {
  const genre = genres.find((g) => EXPLORE_GENRES.includes(g));
  return genre ? `like:${kind}:${genre}` : null;
}

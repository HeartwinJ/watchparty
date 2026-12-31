import type { AnimeSeason, Episode, Meta } from "../../../api/addons";
import { episodeState, orderedEpisodes } from "../../Home/titleDetail";
import { baseContentId, episodeCode, isFuture } from "../picker/pickerLogic";
import type { RoomState } from "../roomState";

/** The episode list's logic (pure) */

type FailReason = Extract<EpisodePlayResult, { status: "failed" }>["reason"];

/** The show whose episodes can be listed: the current video's metadata when it's an episode, else null */
export function listedEpisode(
  state: Pick<RoomState, "videoMeta" | "ghost">,
): VideoMeta | null {
  const meta = state.videoMeta;
  // The rows act for everyone, so a ghost (view only) doesn't get the list
  return meta && !state.ghost && meta.type !== "movie" && meta.episode !== null
    ? meta
    : null;
}

/** The season the list opens on: the one with the current episode, else the first regular one */
export function seasonOf(
  meta: Pick<Meta, "seasons">,
  current: Pick<VideoMeta, "id">,
): number | null {
  const playing = meta.seasons.find((s) =>
    s.episodes.some((e) => e.id === current.id),
  );
  const first = meta.seasons.find((s) => s.season !== 0) ?? meta.seasons[0];
  return (playing ?? first)?.season ?? null;
}

export type RowStatus =
  "playing" | "unaired" | "watched" | "current" | "unwatched";

/** What each episode's row says. `progress` is the account's place in the show (null for guests). */
export function rowStatuses(
  meta: Pick<Meta, "seasons">,
  current: Pick<VideoMeta, "id">,
  progress: SeriesProgressItem | null,
  now = Date.now(),
): Map<string, RowStatus> {
  const episodes = orderedEpisodes(meta);
  return new Map(
    episodes.map((ep) => [
      ep.id,
      ep.id === current.id
        ? "playing"
        : isFuture(ep.released, now)
          ? "unaired"
          : episodeState(episodes, ep, progress),
    ]),
  );
}

/** What to call each season of an anime: its name without what they all start with ("Season 2", "The Final Season") */
export function seasonLabels(seasons: readonly AnimeSeason[]): string[] {
  const words = seasons.map((s) => s.name.split(/\s+/));
  // "Attack on Titan: The Final Season" and "Attack on Titan Season 2" share all of "Attack on Titan"
  const bare = (w: string | undefined) => w?.replace(/[:,\-–—]+$/, "");
  let shared = 0;
  while (
    words.length > 1 &&
    bare(words[0][shared]) !== undefined &&
    words.every((w) => bare(w[shared]) === bare(words[0][shared]))
  ) {
    shared++;
  }
  const labels = words.map((w, i) => {
    const rest = w
      .slice(shared)
      .join(" ")
      .replace(/^[\s:,\-–—]+/, "");
    if (/^\d{1,2}$/.test(rest)) {
      return `Season ${rest}`;
    }
    return rest || (i === 0 ? "Season 1" : seasons[i].name);
  });
  return labels.map((label, i) =>
    labels.indexOf(label) !== labels.lastIndexOf(label) && seasons[i].year
      ? `${label} (${seasons[i].year})`
      : label,
  );
}

/** The metadata the source picker needs to open on `ep`'s streams (`ep` may be from another season of an anime) */
export const metaForEpisode = (
  current: VideoMeta,
  ep: Episode,
  seasons: readonly AnimeSeason[] = [],
): VideoMeta => ({
  ...current,
  ...otherSeason(current, ep, seasons),
  id: ep.id,
  season: ep.season,
  episode: ep.episode,
  episodeTitle: ep.title,
});

function otherSeason(
  current: VideoMeta,
  ep: Episode,
  seasons: readonly AnimeSeason[],
): Partial<VideoMeta> {
  const showId = baseContentId(ep.id);
  const season = seasons.find((s) => s.id === showId);
  return season && showId !== baseContentId(current.id)
    ? { title: season.name, poster: season.poster, imdbId: null }
    : {};
}

/** Why an episode didn't start; null when there's nothing to say (someone else changed the video meanwhile) */
export function failureText(
  reason: FailReason,
  ep: Pick<Episode, "season" | "episode">,
): string | null {
  const code = episodeCode(ep.season, ep.episode);
  switch (reason) {
    case "changed":
    case "queue_full": // The server says so itself (errorMessage)
      return null;
    case "busy":
      return "That's a lot of episodes at once. Try again in a few seconds.";
    case "not_aired":
      return `${code} hasn't aired yet.`;
    case "no_stream":
      return `Couldn't find a stream for ${code} that plays here.`;
    default:
      return `Couldn't look up ${code}.`;
  }
}

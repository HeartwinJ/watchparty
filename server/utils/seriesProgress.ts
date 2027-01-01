/**
 * Series progress per account: where each signed-in person is in each show, across every room they watched it in
 * (Home's Continue watching, Pick together's next unwatched episode).
 *
 * One `series_progress` row per account + series (seriesId = history's groupKey, "meta:tt0903747"), written by the
 * room whenever its HistoryRecorder saves an AIOStreams episode, for every account visible in the room at that moment
 * (ghosts are never in the roster, anonymous guests have no account). The newest write wins: the row is the episode
 * the account watched last, at its position. Only AIOStreams picks have a series identity (videoMeta), so YouTube and
 * plain links never get one.
 *
 * Like history, the row keeps the episode's playback URL so the account can resume it in a new room; it's
 * server-only and never returned by an API (toProgressItem leaves it out). Only the account itself sees its rows;
 * they're deleted with the account.
 */
import type { DatabaseSync } from "node:sqlite";
import { isFinished } from "./history.ts";

/** Series kept per account (the least recently watched are dropped) */
export const SERIES_PROGRESS_MAX_PER_USER = 200;

/** A full row (server-only: has the URL) */
export interface SeriesProgressEntry {
  userId: string;
  seriesId: string;
  title: string;
  poster: string | null;
  meta: VideoMeta;
  url: string;
  season: number | null;
  episode: number;
  position: number;
  duration: number | null;
  finished: boolean;
  updatedAt: number;
}

interface ProgressRow {
  userId: string;
  seriesId: string;
  episodeId: string;
  title: string;
  poster: string | null;
  meta: string;
  url: string;
  season: number | null;
  episode: number;
  position: number;
  duration: number | null;
  finished: number;
  updatedAt: number;
}

/** "meta:tt0903747" or "meta:kitsu:11" (what describeHistoryItem's groupKey looks like for AIOStreams picks) */
const SERIES_ID = /^meta:(tt\d{1,12}|kitsu:\d{1,12})$/;

export const isSeriesId = (raw: unknown): raw is string =>
  typeof raw === "string" && SERIES_ID.test(raw);

/** Whether a video is a series/anime episode (the only things with series progress) */
export function isEpisode(
  meta: VideoMeta | null | undefined,
): meta is VideoMeta {
  return Boolean(
    meta &&
    (meta.type === "series" || meta.type === "anime") &&
    typeof meta.episode === "number",
  );
}

/** The series id of an episode's metadata ("tt0903747:2:4" → "meta:tt0903747"), or null for anything else */
export function seriesIdOf(meta: VideoMeta | null | undefined): string | null {
  if (!isEpisode(meta)) {
    return null;
  }
  const parts = meta.id.split(":");
  const base = meta.imdbId
    ? meta.imdbId
    : parts[0] === "kitsu"
      ? parts.slice(0, 2).join(":")
      : parts[0];
  const id = "meta:" + base;
  return isSeriesId(id) ? id : null;
}

/** Sort key of an episode: specials (season 0) before season 1, no season (anime) counts as season 1 */
const episodeOrder = (meta: Pick<VideoMeta, "season" | "episode">) => [
  meta.season === 0 ? -1 : (meta.season ?? 1),
  meta.episode ?? 0,
];

/**
 * The furthest episode in a list (latest season, then episode; ties go to the newest write). Used by Pick together to
 * combine the room's history with the progress of the accounts in the session.
 */
export function furthestEpisode<
  T extends { meta: VideoMeta | null; updatedAt: number },
>(list: T[]): T | undefined {
  let best: T | undefined;
  for (const item of list) {
    if (!isEpisode(item.meta)) {
      continue;
    }
    if (!best) {
      best = item;
      continue;
    }
    const [s1, e1] = episodeOrder(item.meta);
    const [s2, e2] = episodeOrder(best.meta!);
    if (
      s1 > s2 ||
      (s1 === s2 && e1 > e2) ||
      (s1 === s2 && e1 === e2 && item.updatedAt > best.updatedAt)
    ) {
      best = item;
    }
  }
  return best;
}

export interface ProgressWrite {
  meta: VideoMeta;
  url: string;
  title: string;
  poster: string | null;
  position: number;
  duration: number | null;
  finished: boolean;
}

/**
 * Records an episode for each account (the visible accounts in the room). The same episode keeps a known duration and
 * re-derives `finished` from it, like history; another episode replaces the row. Anything that isn't an episode is
 * ignored.
 */
export function recordSeriesProgress(
  db: DatabaseSync,
  userIds: readonly string[],
  write: ProgressWrite,
  now = Date.now(),
) {
  const seriesId = seriesIdOf(write.meta);
  if (!seriesId || !userIds.length) {
    return;
  }
  const meta = write.meta;
  const select = db.prepare(
    "SELECT episodeId, duration FROM series_progress WHERE userId = ? AND seriesId = ?",
  );
  const upsert = db.prepare(
    `INSERT INTO series_progress (userId, seriesId, episodeId, title, poster, meta, url, season, episode, position,
       duration, finished, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(userId, seriesId) DO UPDATE SET
       episodeId = excluded.episodeId, title = excluded.title,
       poster = COALESCE(excluded.poster, series_progress.poster), meta = excluded.meta, url = excluded.url,
       season = excluded.season, episode = excluded.episode, position = excluded.position,
       duration = excluded.duration, finished = excluded.finished, updatedAt = excluded.updatedAt`,
  );
  const prune = db.prepare(
    `DELETE FROM series_progress WHERE userId = ? AND seriesId NOT IN
       (SELECT seriesId FROM series_progress WHERE userId = ? ORDER BY updatedAt DESC LIMIT ?)`,
  );
  for (const userId of new Set(userIds)) {
    const row = select.get(userId, seriesId) as
      Pick<ProgressRow, "episodeId" | "duration"> | undefined;
    const sameEpisode = row?.episodeId === meta.id;
    const duration =
      write.duration ??
      (sameEpisode && row?.duration != null ? Number(row.duration) : null);
    upsert.run(
      userId,
      seriesId,
      meta.id,
      write.title,
      write.poster,
      JSON.stringify(meta),
      write.url,
      meta.season,
      meta.episode,
      write.position,
      duration,
      isFinished(write.position, duration, write.finished) ? 1 : 0,
      now,
    );
    prune.run(userId, userId, SERIES_PROGRESS_MAX_PER_USER);
  }
}

function toEntry(row: ProgressRow): SeriesProgressEntry | undefined {
  let meta: VideoMeta;
  try {
    meta = JSON.parse(row.meta) as VideoMeta;
  } catch {
    return undefined;
  }
  return {
    userId: row.userId,
    seriesId: row.seriesId,
    title: row.title,
    poster: row.poster,
    meta,
    url: row.url,
    season: row.season == null ? null : Number(row.season),
    episode: Number(row.episode),
    position: Number(row.position),
    duration: row.duration == null ? null : Number(row.duration),
    finished: Boolean(row.finished),
    updatedAt: Number(row.updatedAt),
  };
}

const defined = <T>(x: T | undefined): x is T => x !== undefined;

/** An account's series, most recently watched first (server-only: has URLs) */
export function listSeriesProgress(
  db: DatabaseSync,
  userId: string,
  limit = 50,
): SeriesProgressEntry[] {
  const rows = db
    .prepare(
      "SELECT * FROM series_progress WHERE userId = ? ORDER BY updatedAt DESC LIMIT ?",
    )
    .all(userId, limit) as unknown as ProgressRow[];
  return rows.map(toEntry).filter(defined);
}

export function getSeriesProgress(
  db: DatabaseSync,
  userId: string,
  seriesId: string,
): SeriesProgressEntry | undefined {
  const row = db
    .prepare("SELECT * FROM series_progress WHERE userId = ? AND seriesId = ?")
    .get(userId, seriesId) as ProgressRow | undefined;
  return row ? toEntry(row) : undefined;
}

/**
 * These accounts' progress in one series (Pick together: the accounts in the session). A Kitsu id is one season of a
 * show whose rows are usually stored under its IMDb id, so it's matched on the stored episode's own id: progress in
 * another season of the same show doesn't count.
 */
export function seriesProgressOf(
  db: DatabaseSync,
  userIds: readonly string[],
  seriesId: string,
): SeriesProgressEntry[] {
  const kitsu = /^meta:(kitsu:\d+)$/.exec(seriesId)?.[1];
  if (kitsu) {
    const prefix = kitsu + ":";
    const rows = db.prepare(
      "SELECT * FROM series_progress WHERE userId = ? AND substr(episodeId, 1, ?) = ?",
    );
    return [...new Set(userIds)]
      .flatMap(
        (userId) =>
          rows.all(userId, prefix.length, prefix) as unknown as ProgressRow[],
      )
      .map(toEntry)
      .filter(defined);
  }
  return [...new Set(userIds)]
    .map((userId) => getSeriesProgress(db, userId, seriesId))
    .filter(defined);
}

export function deleteSeriesProgress(
  db: DatabaseSync,
  userId: string,
  seriesId: string,
): boolean {
  return (
    Number(
      db
        .prepare(
          "DELETE FROM series_progress WHERE userId = ? AND seriesId = ?",
        )
        .run(userId, seriesId).changes,
    ) > 0
  );
}

/** Deleting an account deletes its progress */
export function deleteUserSeriesProgress(db: DatabaseSync, userId: string) {
  db.prepare("DELETE FROM series_progress WHERE userId = ?").run(userId);
}

/** What GET /history/series returns for an entry: no URL, no metadata blob */
export function toProgressItem(
  entry: SeriesProgressEntry,
  next: SeriesProgressItem["next"],
): SeriesProgressItem {
  return {
    seriesId: entry.seriesId,
    title: entry.title,
    poster: entry.poster,
    season: entry.season,
    episode: entry.episode,
    episodeTitle: entry.meta.episodeTitle ?? null,
    position: entry.position,
    duration: entry.duration,
    finished: entry.finished,
    updatedAt: entry.updatedAt,
    next,
  };
}

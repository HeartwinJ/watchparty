/**
 * Taste for Pick together (signed-in accounts only; anonymous guests start neutral and nothing is stored for them):
 * a light genre profile from the account's own watch history (the history of rooms they host) and their past swipes
 * (`taste_swipes`). It only reorders that person's own deck and is never sent to anyone.
 */
import type { DatabaseSync } from "node:sqlite";
import type { TasteProfile } from "./pickTogether.ts";

/** Swipes kept per account (the oldest go first) */
export const TASTE_SWIPES_MAX = 500;
/** History items looked at for the profile (newest first) */
const HISTORY_ITEMS = 40;

export interface TasteSwipe {
  /** Base addon id: "tt0111161", "kitsu:11" */
  itemId: string;
  type: PickContentType;
  vote: PickVote;
  genres: string[];
}

/** Records (or replaces) an account's swipe on a title and keeps the newest TASTE_SWIPES_MAX */
export function recordTasteSwipe(
  db: DatabaseSync,
  userId: string,
  swipe: TasteSwipe,
  now = Date.now(),
) {
  db.prepare(
    `INSERT INTO taste_swipes (userId, itemId, type, vote, genres, at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(userId, itemId) DO UPDATE SET type = excluded.type, vote = excluded.vote,
       genres = excluded.genres, at = excluded.at`,
  ).run(
    userId,
    swipe.itemId,
    swipe.type,
    swipe.vote,
    JSON.stringify(swipe.genres.slice(0, 10)),
    now,
  );
  db.prepare(
    `DELETE FROM taste_swipes WHERE userId = ? AND itemId NOT IN
       (SELECT itemId FROM taste_swipes WHERE userId = ? ORDER BY at DESC, rowid DESC LIMIT ?)`,
  ).run(userId, userId, TASTE_SWIPES_MAX);
}

export function listTasteSwipes(db: DatabaseSync, userId: string) {
  const rows = db
    .prepare(
      "SELECT itemId, type, vote, genres FROM taste_swipes WHERE userId = ? ORDER BY at DESC, rowid DESC",
    )
    .all(userId) as {
    itemId: string;
    type: string;
    vote: string;
    genres: string;
  }[];
  return rows.map((r): TasteSwipe => ({
    itemId: r.itemId,
    type: r.type as PickContentType,
    vote: r.vote as PickVote,
    genres: parseGenres(r.genres),
  }));
}

/** With the account (DELETE /admin/users/:id) */
export function deleteTasteSwipes(db: DatabaseSync, userId: string) {
  db.prepare("DELETE FROM taste_swipes WHERE userId = ?").run(userId);
}

function parseGenres(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v)
      ? v.filter((g): g is string => typeof g === "string")
      : [];
  } catch {
    return [];
  }
}

export interface WatchedTitle {
  type: PickContentType;
  /** Base addon id */
  id: string;
  /** A movie they finished (series episodes don't make the show "seen") */
  finishedMovie: boolean;
  /** 1 for a finished item, 0.5 for a started one */
  weight: number;
}

/** What the account watched in the rooms it hosts, newest first, from the history's metadata */
export function watchedTitles(db: DatabaseSync, userId: string) {
  const rows = db
    .prepare(
      `SELECT h.meta, h.finished FROM history h JOIN rooms r ON r.roomId = h.roomId
       WHERE r.hostUserId = ? AND h.meta IS NOT NULL ORDER BY h.updatedAt DESC, h.id DESC LIMIT ?`,
    )
    .all(userId, HISTORY_ITEMS) as { meta: string; finished: number }[];
  const seen = new Map<string, WatchedTitle>();
  for (const row of rows) {
    let meta: VideoMeta;
    try {
      meta = JSON.parse(row.meta) as VideoMeta;
    } catch {
      continue;
    }
    const id = baseId(meta);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.set(id, {
      type: meta.type,
      id,
      finishedMovie: Boolean(row.finished) && meta.episode == null,
      weight: row.finished ? 1 : 0.5,
    });
  }
  return [...seen.values()];
}

function baseId(meta: VideoMeta | null | undefined): string | null {
  if (!meta || typeof meta.id !== "string") {
    return null;
  }
  const parts = meta.id.split(":");
  const id = parts[0] === "kitsu" ? parts.slice(0, 2).join(":") : parts[0];
  return /^(tt\d+|kitsu:\d+)$/.test(id) ? id : null;
}

/**
 * Genre weights −1…1 from weighted signals (history: +1 finished / +0.5 started; swipes: yes +1, no −0.7, seen
 * +0.5, Watch later +0.5), normalized by the strongest one.
 */
export function tasteFromSignals(
  signals: { genres: string[]; weight: number }[],
): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const s of signals) {
    for (const g of s.genres) {
      const key = g.toLowerCase();
      sums[key] = (sums[key] ?? 0) + s.weight;
    }
  }
  const max = Math.max(0, ...Object.values(sums).map(Math.abs));
  if (!max) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(sums).map(([g, v]) => [
      g,
      Math.round((v / max) * 100) / 100,
    ]),
  );
}

const SWIPE_WEIGHT: Record<PickVote, number> = {
  yes: 1,
  no: -0.7,
  seen: 0.5,
  // Interest, but not watched: it stays in their decks
  later: 0.5,
};

/**
 * The account's profile: history genres come from the catalog (`genresOf`, cached; a failed lookup only drops that
 * title), swipes carry their genres. Finished movies and "seen it" titles are left out of their deck.
 */
export async function buildTasteProfile(
  db: DatabaseSync,
  userId: string,
  genresOf: (type: PickContentType, id: string) => Promise<string[]>,
): Promise<TasteProfile> {
  const watched = watchedTitles(db, userId);
  const swipes = listTasteSwipes(db, userId);
  const historyGenres = await Promise.allSettled(
    watched.map((w) => genresOf(w.type, w.id)),
  );
  const signals = [
    ...watched.map((w, i) => {
      const r = historyGenres[i];
      return {
        genres: r.status === "fulfilled" ? r.value : [],
        weight: w.weight,
      };
    }),
    ...swipes.map((s) => ({
      genres: s.genres,
      weight: SWIPE_WEIGHT[s.vote] ?? 0,
    })),
  ];
  return {
    genres: tasteFromSignals(signals),
    exclude: new Set([
      ...watched.filter((w) => w.finishedMovie).map((w) => w.id),
      ...swipes.filter((s) => s.vote === "seen").map((s) => s.itemId),
    ]),
  };
}

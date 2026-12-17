/**
 * Each account's Watch later list in SQLite (`watchlist`, migration 11): one row per item, ordered by `position`, at
 * most WATCHLIST_LIMITS.max per account, deleted with the account. A link's `url` is server-only: it's never returned
 * by an API or sent over a socket (publicItem drops it). Validation lives in ../watchlist.ts.
 */
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  linkKind,
  normalizeWatchlist,
  WATCHLIST_LIMITS,
  type AddResult,
  type StoredWatchlistItem,
} from "../watchlist.ts";

interface Row {
  id: string;
  userId: string;
  position: number;
  kind: string;
  type: string | null;
  catalogId: string | null;
  title: string;
  year: number | null;
  poster: string | null;
  url: string | null;
  addedAt: number;
}

const newId = () => randomBytes(6).toString("base64url");

function fromRow(r: Row): StoredWatchlistItem {
  const item: StoredWatchlistItem = {
    id: r.id,
    kind: r.kind as StoredWatchlistItem["kind"],
    type: (r.type as StoredWatchlistItem["type"]) ?? null,
    catalogId: r.catalogId ?? null,
    title: r.title,
    year: r.year === null ? null : Number(r.year),
    poster: r.poster ?? null,
    addedAt: Number(r.addedAt),
  };
  if (r.url) {
    item.url = r.url;
  }
  return item;
}

/** The account's list, in order (server-only: links have their URL) */
export function listWatchlist(
  db: DatabaseSync,
  userId: string,
): StoredWatchlistItem[] {
  return (
    db
      .prepare(
        "SELECT * FROM watchlist WHERE userId = ? ORDER BY position, rowid",
      )
      .all(userId) as unknown as Row[]
  ).map(fromRow);
}

/** One of the account's items (another account's is undefined) */
export function getWatchlistItem(
  db: DatabaseSync,
  userId: string,
  id: string,
): StoredWatchlistItem | undefined {
  const row = db
    .prepare("SELECT * FROM watchlist WHERE userId = ? AND id = ?")
    .get(userId, id) as unknown as Row | undefined;
  return row ? fromRow(row) : undefined;
}

function insert(
  db: DatabaseSync,
  userId: string,
  item: StoredWatchlistItem,
): AddResult {
  const { n, last } = db
    .prepare(
      "SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS last FROM watchlist WHERE userId = ?",
    )
    .get(userId) as { n: number; last: number };
  if (Number(n) >= WATCHLIST_LIMITS.max) {
    return "full";
  }
  db.prepare(
    `INSERT INTO watchlist (id, userId, position, kind, type, catalogId, title, year, poster, url, addedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    item.id,
    userId,
    Number(last) + 1,
    item.kind,
    item.type,
    item.catalogId,
    item.title,
    item.year,
    item.poster,
    item.url ?? null,
    item.addedAt,
  );
  return "added";
}

/** A catalog title (once per addon id), at the end of the list */
export function addWatchlistTitle(
  db: DatabaseSync,
  userId: string,
  input: WatchlistTitleInput,
  now = Date.now(),
): { result: AddResult; item: StoredWatchlistItem | null } {
  const dup = db
    .prepare("SELECT 1 FROM watchlist WHERE userId = ? AND catalogId = ?")
    .get(userId, input.catalogId);
  if (dup) {
    return { result: "duplicate", item: null };
  }
  const item: StoredWatchlistItem = {
    id: newId(),
    kind: "title",
    type: input.type,
    catalogId: input.catalogId,
    title: input.title,
    year: input.year ?? null,
    poster: input.poster ?? null,
    addedAt: now,
  };
  const result = insert(db, userId, item);
  return { result, item: result === "added" ? item : null };
}

/** Whether a link is on the account's list already */
export function hasWatchlistUrl(
  db: DatabaseSync,
  userId: string,
  url: string,
): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM watchlist WHERE userId = ? AND url = ?")
      .get(userId, url),
  );
}

/** A link (once per URL), at the end of the list; `title` and `poster` were already worked out by the caller */
export function addWatchlistLink(
  db: DatabaseSync,
  userId: string,
  link: { url: string; title: string; poster: string | null },
  now = Date.now(),
): { result: AddResult; item: StoredWatchlistItem | null } {
  if (hasWatchlistUrl(db, userId, link.url)) {
    return { result: "duplicate", item: null };
  }
  const item: StoredWatchlistItem = {
    id: newId(),
    kind: linkKind(link.url),
    type: null,
    catalogId: null,
    title: link.title,
    year: null,
    poster: link.poster,
    addedAt: now,
    url: link.url,
  };
  const result = insert(db, userId, item);
  return { result, item: result === "added" ? item : null };
}

/** Takes an item off the account's list; returns it, or null when it wasn't there */
export function removeWatchlistItem(
  db: DatabaseSync,
  userId: string,
  id: string,
): StoredWatchlistItem | null {
  const item = getWatchlistItem(db, userId, id);
  if (!item) {
    return null;
  }
  db.prepare("DELETE FROM watchlist WHERE userId = ? AND id = ?").run(
    userId,
    id,
  );
  return item;
}

/** Moves an item to `toIndex` (clamped to the list); false when it isn't there or doesn't move */
export function moveWatchlistItem(
  db: DatabaseSync,
  userId: string,
  id: string,
  toIndex: number,
): boolean {
  const ids = (
    db
      .prepare(
        "SELECT id FROM watchlist WHERE userId = ? ORDER BY position, rowid",
      )
      .all(userId) as { id: string }[]
  ).map((r) => r.id);
  const index = ids.indexOf(id);
  const to = Math.max(0, Math.min(toIndex, ids.length - 1));
  if (index === -1 || index === to) {
    return false;
  }
  ids.splice(index, 1);
  ids.splice(to, 0, id);
  const update = db.prepare(
    "UPDATE watchlist SET position = ? WHERE userId = ? AND id = ?",
  );
  db.exec("BEGIN");
  try {
    ids.forEach((itemId, i) => update.run(i, userId, itemId));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return true;
}

/** Deleting an account deletes its list */
export function deleteUserWatchlist(db: DatabaseSync, userId: string) {
  db.prepare("DELETE FROM watchlist WHERE userId = ?").run(userId);
}

/**
 * Migration 11 (runs once, inside the migration's transaction): moves every room's old Watch later list (`watchlist`
 * in the room JSON) to its host account's list and drops it from the room JSON. Per account the items are merged
 * oldest-added first, a title or link that's on several rooms' lists is kept once (the oldest), and only the first
 * WATCHLIST_LIMITS.max are kept (on top of anything the account already has). Damaged items and rooms are skipped.
 */
export function migrateRoomWatchlists(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT roomId, data, hostUserId FROM rooms WHERE data LIKE '%"watchlist"%'`,
    )
    .all() as { roomId: string; data: string | null; hostUserId: string }[];
  const byUser = new Map<string, StoredWatchlistItem[]>();
  const updateRoom = db.prepare("UPDATE rooms SET data = ? WHERE roomId = ?");
  for (const row of rows) {
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(row.data ?? "");
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || !("watchlist" in obj)) {
      continue;
    }
    const items = normalizeWatchlist(obj.watchlist);
    if (items.length && row.hostUserId) {
      const list = byUser.get(row.hostUserId) ?? [];
      list.push(...items);
      byUser.set(row.hostUserId, list);
    }
    delete obj.watchlist;
    updateRoom.run(JSON.stringify(obj), row.roomId);
  }
  for (const [userId, items] of byUser) {
    // Stable: items with the same time keep their room's order
    items.sort((a, b) => a.addedAt - b.addedAt);
    const seen = new Set<string>();
    for (const item of items) {
      const key = item.catalogId ? "t:" + item.catalogId : "u:" + item.url;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const added =
        item.kind === "title"
          ? addWatchlistTitle(
              db,
              userId,
              {
                type: item.type!,
                catalogId: item.catalogId!,
                title: item.title,
                year: item.year,
                poster: item.poster,
              },
              item.addedAt,
            ).result
          : addWatchlistLink(
              db,
              userId,
              { url: item.url!, title: item.title, poster: item.poster },
              item.addedAt,
            ).result;
      if (added === "full") {
        break;
      }
    }
  }
}

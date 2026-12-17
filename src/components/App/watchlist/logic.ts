// Watch later (each account's saved titles, server/watchlist.ts): pure helpers for the Queue panel, the source picker,
// Pick together and Home.
import type { TitleRef } from "../../../api/addons";

/** The saved item for a catalog title (base addon id), if it's on the list */
export function savedItemFor(
  items: WatchlistItem[],
  catalogId: string | null | undefined,
): WatchlistItem | undefined {
  return catalogId
    ? items.find((i) => i.kind === "title" && i.catalogId === catalogId)
    : undefined;
}

/** A search result / title view as a title to save */
export function titleInputFromRef(title: TitleRef): WatchlistTitleInput {
  return {
    type: title.kind,
    catalogId: title.id,
    title: title.name,
    year: title.year,
    poster: title.poster,
  };
}

/** A saved title as the picker's TitleRef (to open its title view) */
export function titleRefFromItem(item: WatchlistItem): TitleRef | null {
  if (item.kind !== "title" || !item.catalogId || !item.type) {
    return null;
  }
  return {
    id: item.catalogId,
    type: item.type === "movie" ? "movie" : "series",
    kind: item.type,
    name: item.title,
    year: item.year,
    poster: item.poster,
  };
}

/** A Pick together card that's a catalog title (also when it came from the Watch later list), as a title to save */
export function titleInputFromCard(card: PickCard): WatchlistTitleInput | null {
  if (!isCatalogCard(card)) {
    return null;
  }
  return {
    type: card.type!,
    catalogId: card.id,
    title: card.name,
    year: card.year,
    poster: card.poster,
  };
}

/** Mirrors isCatalogTitle in server/pickTogether.ts: a catalog title (has an addon id), not a room item or a link */
export function isCatalogCard(card: PickCard): boolean {
  return (
    card.type !== null &&
    (card.source === "catalog" ||
      (card.source === "watchlist" && !card.id.startsWith("watch:")))
  );
}

const KIND_LABEL: Record<WatchlistItem["kind"], string> = {
  title: "",
  youtube: "YouTube",
  link: "Link",
};
const TYPE_LABEL = { movie: "Movie", series: "Series", anime: "Anime" };

/** "Movie · 1994", "YouTube" */
export function itemFacts(item: WatchlistItem): string {
  return [
    item.type ? TYPE_LABEL[item.type] : KIND_LABEL[item.kind],
    item.year ? String(item.year) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Home → room: a saved title Home opened in a room, for the room page to open the source picker on once it's loaded
 * (sessionStorage, one shot: the item id only, never a URL). Stale after OPEN_HINT_MAX_AGE_MS.
 */
export interface OpenHint {
  roomId: string;
  id: string;
  at: number;
}

const OPEN_HINT_KEY = "wp-watchlater-open";
export const OPEN_HINT_MAX_AGE_MS = 2 * 60 * 1000;

/** Remembers that the room page should open this saved title */
export function setOpenHint(roomId: string, id: string, now = Date.now()) {
  try {
    const hint: OpenHint = { roomId, id, at: now };
    window.sessionStorage.setItem(OPEN_HINT_KEY, JSON.stringify(hint));
  } catch {
    // Private mode / storage off: the room just opens without the picker
  }
}

/** The pending hint for this room (a stale or damaged one is dropped), or null */
export function readOpenHint(
  roomId: string,
  now = Date.now(),
): OpenHint | null {
  try {
    const raw = window.sessionStorage.getItem(OPEN_HINT_KEY);
    if (!raw) {
      return null;
    }
    const hint = JSON.parse(raw) as Partial<OpenHint>;
    if (
      typeof hint?.id !== "string" ||
      typeof hint.roomId !== "string" ||
      typeof hint.at !== "number" ||
      now - hint.at > OPEN_HINT_MAX_AGE_MS ||
      now < hint.at - 60_000
    ) {
      clearOpenHint();
      return null;
    }
    return hint.roomId === roomId ? (hint as OpenHint) : null;
  } catch {
    return null;
  }
}

export function clearOpenHint() {
  try {
    window.sessionStorage.removeItem(OPEN_HINT_KEY);
  } catch {
    // Nothing to clear
  }
}

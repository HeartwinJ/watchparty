// Watch later (the room's saved titles, server/watchlist.ts): pure helpers for the Queue panel, the source picker and
// Pick together.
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

/** "Movie · 1994 · Alex", "YouTube · You" */
export function itemFacts(
  item: WatchlistItem,
  nameOf: (actor: PlaybackActor) => string,
): string {
  return [
    item.type ? TYPE_LABEL[item.type] : KIND_LABEL[item.kind],
    item.year ? String(item.year) : "",
    nameOf(item.addedBy),
  ]
    .filter(Boolean)
    .join(" · ");
}

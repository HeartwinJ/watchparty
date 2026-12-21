import { apiFetch } from "../utils/api";
import type { ContentType, TitleRef } from "./addons";

/**
 * Home's Explore (server/explore.ts): GET /explore (the hero picks and the rows, the first ones with items) and
 * GET /explore/row/:id?skip= (one page of a row). Accounts only.
 */
export async function fetchExplore(
  signal?: AbortSignal,
): Promise<ExploreResponse> {
  const response = await apiFetch("/explore", { signal });
  if (!response.ok) {
    throw new Error(`explore ${response.status}`);
  }
  const data = (await response.json()) as Partial<ExploreResponse> | null;
  return {
    hero: Array.isArray(data?.hero) ? data.hero : [],
    rows: Array.isArray(data?.rows) ? data.rows : [],
    personalized: data?.personalized === true,
  };
}

export async function fetchExploreRow(
  id: string,
  skip = 0,
  signal?: AbortSignal,
): Promise<ExploreRowPage> {
  const response = await apiFetch(
    `/explore/row/${encodeURIComponent(id)}?skip=${skip}`,
    { signal },
  );
  if (!response.ok) {
    throw new Error(`explore row ${response.status}`);
  }
  const data = (await response.json()) as Partial<ExploreRowPage> | null;
  return {
    items: Array.isArray(data?.items) ? data.items : [],
    next: typeof data?.next === "number" ? data.next : null,
  };
}

/** "More like this" for a title: similar titles by genre overlap, year and popularity (GET /explore/like) */
export async function fetchMoreLikeThis(
  target: {
    kind: ExploreItem["kind"];
    id: string;
    genres: string[];
    year: number | null;
  },
  signal?: AbortSignal,
): Promise<ExploreItem[]> {
  const params = new URLSearchParams({ genres: target.genres.join(",") });
  if (target.year !== null) {
    params.set("year", String(target.year));
  }
  const response = await apiFetch(
    `/explore/like/${target.kind}/${encodeURIComponent(target.id)}?${params}`,
    { signal },
  );
  if (!response.ok) {
    throw new Error(`explore like ${response.status}`);
  }
  const data = (await response.json()) as Partial<ExploreRowPage> | null;
  return Array.isArray(data?.items) ? data.items : [];
}

/** An Explore item as the source picker's title reference */
export function toTitleRef(item: ExploreItem): TitleRef {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    year: item.year,
    poster: item.poster,
    kind: item.kind as ContentType,
  };
}

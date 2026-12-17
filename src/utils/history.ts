import { navigate } from "../router";
import { apiFetch } from "./api";
import { openInit, throwIfRoomLimit, throwIfRoomRefused } from "./rooms";

/**
 * Server-side watch history: GET /history, DELETE /history/:id,
 * POST /history/:id/resume. Items never carry the video URL (AIOStreams URLs hold a debrid credential); resuming
 * asks the server to start a room on the stored URL.
 */
export interface HistoryItem {
  id: number;
  roomId: string;
  kind: "aiostreams" | "youtube" | "url";
  title: string;
  /** "S02E04 · Episode title", "E05" or null */
  subtitle: string | null;
  poster: string | null;
  /** Seconds */
  position: number;
  /** Seconds, null when unknown */
  duration: number | null;
  /** ms since epoch */
  updatedAt: number;
  finished: boolean;
  /** Same title (a series' episodes share one) */
  group: string;
}

export async function fetchHistory(
  limit = 50,
  signal?: AbortSignal,
): Promise<HistoryItem[]> {
  const response = await apiFetch(`/history?limit=${limit}`, { signal });
  if (!response.ok) {
    throw new Error(`history ${response.status}`);
  }
  const data: unknown = await response.json();
  return Array.isArray(data) ? (data as HistoryItem[]) : [];
}

export async function deleteHistoryItem(id: number): Promise<void> {
  const response = await apiFetch(`/history/${id}`, { method: "DELETE" });
  if (!response.ok && response.status !== 404) {
    throw new Error(`history delete ${response.status}`);
  }
}

/**
 * Starts the item at its saved position in a new room (paused), or in `roomId` (one of the caller's rooms), and goes
 * there (RoomLimitError when full, RoomChoiceError when the room can't be used)
 */
export async function resumeHistoryItem(
  id: number,
  chosenRoom?: string,
): Promise<string> {
  const response = await apiFetch(
    `/history/${id}/resume`,
    openInit(chosenRoom),
  );
  await throwIfRoomLimit(response);
  await throwIfRoomRefused(response);
  if (!response.ok) {
    throw new Error(`history resume ${response.status}`);
  }
  const { roomId } = (await response.json()) as { roomId: string };
  navigate("/watch/" + encodeURIComponent(roomId));
  return roomId;
}

/**
 * The "Continue watching" row: newest first, one card per title (the latest episode of a series), and only when
 * that latest entry isn't finished.
 */
export function continueWatching(
  items: HistoryItem[],
  max = 12,
): HistoryItem[] {
  const seen = new Set<string>();
  const result: HistoryItem[] = [];
  for (const item of [...items].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const group = item.group || String(item.id);
    if (seen.has(group)) {
      continue;
    }
    seen.add(group);
    if (!item.finished) {
      result.push(item);
    }
    if (result.length >= max) {
      break;
    }
  }
  return result;
}

/** 0–1, or null when the duration is unknown */
export function historyProgress(
  item: Pick<HistoryItem, "position" | "duration">,
): number | null {
  if (!item.duration || item.duration <= 0) {
    return null;
  }
  return Math.min(1, Math.max(0, item.position / item.duration));
}

/** "42 min left", "1 h 5 min left", "<1 min left"; or "At 12:34" when the duration is unknown */
export function formatTimeLeft(
  item: Pick<HistoryItem, "position" | "duration">,
): string {
  if (!item.duration || item.duration <= 0) {
    return "At " + formatClock(item.position);
  }
  const left = Math.max(0, item.duration - item.position);
  const min = Math.round(left / 60);
  if (min < 1) {
    return "<1 min left";
  }
  if (min < 60) {
    return `${min} min left`;
  }
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min left` : `${h} h left`;
}

function formatClock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// --- Series progress (GET /history/series): the account's place in each show, across every room ---

export async function fetchSeriesProgress(
  signal?: AbortSignal,
): Promise<SeriesProgressItem[]> {
  const response = await apiFetch("/history/series", { signal });
  if (!response.ok) {
    throw new Error(`series ${response.status}`);
  }
  const data: unknown = await response.json();
  return Array.isArray(data) ? (data as SeriesProgressItem[]) : [];
}

export async function deleteSeriesProgress(seriesId: string): Promise<void> {
  const response = await apiFetch(
    `/history/series/${encodeURIComponent(seriesId)}`,
    { method: "DELETE" },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`series delete ${response.status}`);
  }
}

/** Why a series couldn't start (the next episode needs AIOStreams and a stream for it) */
export class SeriesResumeError extends Error {
  constructor(reason: string) {
    super(
      reason === "aiostreams_not_configured"
        ? "The next episode needs Movies & Shows, which isn't set up here."
        : reason === "no_stream"
          ? "Couldn't find a stream for the next episode."
          : reason === "no_next_episode"
            ? "There's no next episode yet."
            : "Couldn't start it. Try again in a moment.",
    );
    this.name = "SeriesResumeError";
  }
}

/**
 * Starts the episode the account is in, or the next one when it's finished, in a new room (or `roomId`, one of the
 * caller's rooms) and goes there
 */
export async function resumeSeries(
  seriesId: string,
  chosenRoom?: string,
): Promise<string> {
  const response = await apiFetch(
    `/history/series/${encodeURIComponent(seriesId)}/resume`,
    openInit(chosenRoom),
  );
  await throwIfRoomLimit(response);
  await throwIfRoomRefused(response);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new SeriesResumeError(body?.error ?? "");
  }
  const { roomId } = (await response.json()) as { roomId: string };
  navigate("/watch/" + encodeURIComponent(roomId));
  return roomId;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "S02E04", or "E05" without a season */
export const episodeLabel = (season: number | null, episode: number) =>
  season === null ? `E${pad2(episode)}` : `S${pad2(season)}E${pad2(episode)}`;

/** One card of Home's Continue watching: a room's history entry, or the account's place in a series */
export interface ContinueCardModel {
  key: string;
  title: string;
  subtitle: string | null;
  poster: string | null;
  group: string;
  updatedAt: number;
  /** 0–1, null = no bar */
  progress: number | null;
  /** "12 min left", "Next episode" */
  left: string;
  source:
    | { kind: "history"; item: HistoryItem }
    | { kind: "series"; series: SeriesProgressItem };
}

/**
 * The Continue watching row: the account's series progress (one card per show, wherever each episode was watched:
 * the episode it's in, or the next one when that's finished and the catalog knows it) plus the unfinished history of
 * the rooms it hosts for everything else, newest first. A show with series progress never also shows a room entry.
 */
export function continueCards(
  items: HistoryItem[],
  series: SeriesProgressItem[],
  max = 12,
): ContinueCardModel[] {
  const covered = new Set(series.map((s) => s.seriesId));
  const cards: ContinueCardModel[] = [];
  for (const s of series) {
    if (!s.finished) {
      cards.push({
        key: "s:" + s.seriesId,
        title: s.title,
        subtitle:
          [episodeLabel(s.season, s.episode), s.episodeTitle]
            .filter(Boolean)
            .join(" · ") || null,
        poster: s.poster,
        group: s.seriesId,
        updatedAt: s.updatedAt,
        progress: historyProgress(s),
        left: formatTimeLeft(s),
        source: { kind: "series", series: s },
      });
    } else if (s.next) {
      cards.push({
        key: "s:" + s.seriesId,
        title: s.title,
        subtitle:
          [episodeLabel(s.next.season, s.next.episode), s.next.title]
            .filter(Boolean)
            .join(" · ") || null,
        poster: s.poster,
        group: s.seriesId,
        updatedAt: s.updatedAt,
        progress: null,
        left: "Next episode",
        source: { kind: "series", series: s },
      });
    }
  }
  for (const item of continueWatching(
    items.filter((i) => !covered.has(i.group)),
    max,
  )) {
    cards.push({
      key: "h:" + item.id,
      title: item.title,
      subtitle: item.subtitle,
      poster: item.poster,
      group: item.group,
      updatedAt: item.updatedAt,
      progress: historyProgress(item),
      left: formatTimeLeft(item),
      source: { kind: "history", item },
    });
  }
  return cards.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, max);
}

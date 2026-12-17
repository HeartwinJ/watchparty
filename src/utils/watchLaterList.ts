// Home's copy of the account's Watch later list (GET /watchlist), shared by the Watch later row and the hero's and
// the detail modal's toggle (POST /watchlist, DELETE /watchlist/:id). Accounts only: guests have no list.
import { useEffect, useSyncExternalStore } from "react";
import {
  addWatchlistTitle,
  deleteWatchlistItem,
  fetchWatchlist,
  WatchlistFullError,
} from "./watchlist";
import { toast } from "../components/App/ui/toast";

export type WatchLaterStatus = "idle" | "loading" | "ready" | "error";

interface State {
  status: WatchLaterStatus;
  items: WatchlistItem[];
}

/** A catalog title the toggle can save */
export interface SaveableTitle {
  /** The base addon id ("tt0111161", "kitsu:11") */
  id: string;
  kind: "movie" | "series" | "anime";
  name: string;
  year: number | null;
  poster: string | null;
}

let state: State = { status: "idle", items: [] };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Loads the list (once at a time); errors leave it empty with status "error" */
export function loadWatchLater(): Promise<void> {
  if (!loading) {
    set({ status: state.status === "ready" ? "ready" : "loading" });
    loading = fetchWatchlist()
      .then((items) => set({ status: "ready", items }))
      .catch((e) => {
        console.warn("[watchlist]", e);
        set({ status: state.status === "ready" ? "ready" : "error" });
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

/** Whether a catalog title (by base id) is on the list */
export function isSaved(items: WatchlistItem[], id: string): boolean {
  return items.some((i) => i.catalogId === id);
}

/** Takes an item off the list (optimistically; put back with a toast when that fails) */
export async function removeWatchLater(item: WatchlistItem): Promise<void> {
  const previous = state.items;
  set({ items: previous.filter((i) => i.id !== item.id) });
  try {
    await deleteWatchlistItem(item.id);
  } catch (e) {
    console.warn("[watchlist]", e);
    set({ items: previous });
    toast(`Couldn't remove ${item.title}.`, { tone: "danger" });
  }
}

/** Saves a catalog title, or takes it off when it's there already */
export async function toggleWatchLater(title: SaveableTitle): Promise<void> {
  const saved = state.items.find((i) => i.catalogId === title.id);
  if (saved) {
    await removeWatchLater(saved);
    return;
  }
  try {
    const item = await addWatchlistTitle({
      type: title.kind,
      catalogId: title.id,
      title: title.name,
      year: title.year,
      poster: title.poster,
    });
    if (!isSaved(state.items, title.id)) {
      set({ items: [...state.items, item] });
    }
    toast(`Saved ${title.name} for later.`, { id: "wp-watch-later" });
  } catch (e) {
    console.warn("[watchlist]", e);
    toast(
      e instanceof WatchlistFullError
        ? e.message
        : `Couldn't save ${title.name}. Try again in a moment.`,
      { tone: "danger", id: "wp-watch-later" },
    );
  }
}

/** For tests */
export function resetWatchLater() {
  loading = null;
  state = { status: "idle", items: [] };
  listeners.forEach((l) => l());
}

export interface WatchLater {
  /** false for guests: no row and no toggle */
  available: boolean;
  status: WatchLaterStatus;
  items: WatchlistItem[];
  has: (id: string) => boolean;
  toggle: (title: SaveableTitle) => void;
  remove: (item: WatchlistItem) => void;
}

const getState = () => state;

/** The list for Home; loads it the first time an account needs it */
export function useWatchLater(available: boolean): WatchLater {
  const s = useSyncExternalStore(subscribe, getState, getState);
  useEffect(() => {
    if (available && state.status === "idle") {
      void loadWatchLater();
    }
  }, [available]);
  return {
    available,
    status: s.status,
    items: available ? s.items : [],
    has: (id) => available && isSaved(s.items, id),
    toggle: (title) => void toggleWatchLater(title),
    remove: (item) => void removeWatchLater(item),
  };
}

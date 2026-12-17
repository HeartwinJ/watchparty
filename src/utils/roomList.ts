import { useCallback, useEffect, useSyncExternalStore } from "react";
import { fetchMyRooms } from "./myRooms";
import { readRecentRooms } from "./recentRooms";
import {
  homeRoomsFromMine,
  homeRoomsFromRecent,
  type HomeRoom,
} from "./homeRooms";

/**
 * The account's rooms, shared by Home (Your rooms, the live strip) and the Rooms switcher in both top bars, so one
 * fetch serves them all: GET /rooms/mine with accounts; in open mode this device's recent rooms, enriched from the
 * same route when it answers. Refreshed when a view mounts (at most every few seconds) and when the tab becomes
 * visible again.
 */
export type RoomListState =
  | {
      status: "idle" | "loading" | "error";
      rooms: HomeRoom[];
      mine: MyRooms | null;
    }
  | { status: "ready"; rooms: HomeRoom[]; mine: MyRooms | null };

const FRESH_MS = 5000;

let state: RoomListState = { status: "idle", rooms: [], mine: null };
let loadedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: RoomListState) {
  state = next;
  listeners.forEach((l) => l());
}

/** Loads the list again (a load already under way is shared) */
export function refreshRoomList(accounts: boolean): Promise<void> {
  if (inflight) {
    return inflight;
  }
  if (state.status === "idle" || state.status === "error") {
    set({ ...state, status: "loading" });
  }
  inflight = (async () => {
    try {
      if (accounts) {
        const mine = await fetchMyRooms();
        set({ status: "ready", rooms: homeRoomsFromMine(mine), mine });
      } else {
        // Open mode: the server list only adds what's on and who's there
        const mine = await fetchMyRooms().catch(() => null);
        set({
          status: "ready",
          rooms: homeRoomsFromRecent(readRecentRooms(), mine),
          mine,
        });
      }
      loadedAt = Date.now();
    } catch (e) {
      console.warn("[rooms]", e);
      // Keep a list that's already showing; only a first load turns into an error
      set(state.status === "ready" ? state : { ...state, status: "error" });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** After a delete: drop the room right away */
export function removeFromRoomList(roomId: string) {
  set({
    ...state,
    rooms: state.rooms.filter((r) => r.roomId !== roomId),
    mine: state.mine && {
      ...state.mine,
      hosted: state.mine.hosted.filter((r) => r.roomId !== roomId),
      hostedTotal: state.mine.hosted.some((r) => r.roomId === roomId)
        ? Math.max(0, state.mine.hostedTotal - 1)
        : state.mine.hostedTotal,
      joined: state.mine.joined.filter((r) => r.roomId !== roomId),
    },
  });
}

/** Home's background poll for notifications (useHomeNotifications) brings a newer list */
export function setMyRooms(mine: MyRooms, accounts: boolean) {
  loadedAt = Date.now();
  set({
    status: "ready",
    rooms: accounts
      ? homeRoomsFromMine(mine)
      : homeRoomsFromRecent(readRecentRooms(), mine),
    mine,
  });
}

/** Test helper */
export function resetRoomList() {
  state = { status: "idle", rooms: [], mine: null };
  loadedAt = 0;
  inflight = null;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The shared list; loads it when it's missing or older than a few seconds, and when the tab comes back */
export function useRoomList(accounts: boolean, enabled = true) {
  const current = useSyncExternalStore(subscribe, () => state);
  const refresh = useCallback(() => refreshRoomList(accounts), [accounts]);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (Date.now() - loadedAt > FRESH_MS) {
      void refresh();
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, refresh]);
  return { ...current, refresh };
}

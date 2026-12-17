import { useEffect, useMemo, useRef } from "react";
import { probeAddonsStatus } from "../../../api/addons";
import { useAuth } from "../../AuthGate/AuthGate";
import type { Room } from "../hooks/useRoom";
import { toast } from "../ui/toast";
import { useRoomUi, type PickerMode } from "../ui/RoomUi";
import { clearOpenHint, readOpenHint, titleRefFromItem } from "./logic";

/** Whether this person has a Watch later list here: accounts (open mode too), not guests and not ghosts */
export function useCanWatchLater(room: Room): boolean {
  return useAuth().role === "account" && !room.state.ghost;
}

/** How long to wait for the server to say where a saved series starts before opening its title view */
export const OPEN_TIMEOUT_MS = 8000;

/**
 * Watch later actions for a view inside the room (needs RoomUiProvider: opening a title uses the source picker).
 * The list itself is `room.state.watchlist` (this account's own); every change comes back as REC:watchlist.
 */
export function useWatchLater(room: Room) {
  const { cmd } = room;
  const ui = useRoomUi();
  const items = room.state.watchlist;
  const pending = useRef<{
    item: WatchlistItem;
    mode: PickerMode;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const latest = useRef({ ui });
  latest.current = { ui };

  /** Opens a saved title in the picker: its streams (the movie / the room's next episode), else its title view */
  const finishOpen = (item: WatchlistItem, meta: VideoMeta | null) => {
    const { ui } = latest.current;
    const p = pending.current;
    const mode = p?.mode ?? "play";
    if (p) {
      clearTimeout(p.timer);
      pending.current = null;
    }
    void probeAddonsStatus().then((streams) => {
      if (!streams) {
        toast(
          `This server can't look up streams for titles (AIOStreams isn't set up). Paste a link to ${item.title} instead.`,
          { tone: "warning" },
        );
        ui.openPicker({ mode });
        return;
      }
      if (meta) {
        ui.openPickerAt({ kind: "streams", videoMeta: meta }, { mode });
        return;
      }
      const title = titleRefFromItem(item);
      if (title) {
        ui.openPickerAt({ kind: "title", title }, { mode });
      }
    });
  };
  const finishRef = useRef(finishOpen);
  finishRef.current = finishOpen;

  const answer = room.state.watchlistOpen;
  useEffect(() => {
    const p = pending.current;
    if (answer && p && answer.id === p.item.id) {
      finishRef.current(p.item, answer.meta);
    }
  }, [answer]);
  useEffect(() => () => clearTimeout(pending.current?.timer), []);

  return useMemo(
    () => ({
      items,
      remove: (id: string) => cmd.watchlist({ action: "remove", id }),
      /** Asks for the list again (it may have changed on Home or in another room) */
      refresh: () => cmd.watchlist({ action: "list" }),
      move: (id: string, toIndex: number) =>
        cmd.watchlist({ action: "move", id, toIndex }),
      /**
       * Plays it (`mode: "play"`) or adds it to the queue (`"queue"`): links the server plays/queues itself (they
       * leave the list); titles open the source picker on their streams.
       */
      use: (item: WatchlistItem, mode: PickerMode) => {
        if (item.kind !== "title") {
          cmd.watchlist({
            action: mode === "queue" ? "queue" : "play",
            id: item.id,
          });
          return;
        }
        if (pending.current) {
          clearTimeout(pending.current.timer);
        }
        pending.current = {
          item,
          mode,
          timer: setTimeout(
            () => finishRef.current(item, null),
            OPEN_TIMEOUT_MS,
          ),
        };
        cmd.watchlist({ action: "open", id: item.id });
      },
    }),
    [items, cmd],
  );
}

export type WatchLaterApi = ReturnType<typeof useWatchLater>;

/**
 * Mounted once on the room page: refreshes the account's list when the tab gets focus again (it may have changed on
 * Home or in another room), and opens the saved title Home sent this room to (`setOpenHint`) once it's in the list.
 */
export function useWatchLaterSync(room: Room, roomId: string) {
  const can = useCanWatchLater(room);
  const later = useWatchLater(room);
  const { cmd } = room;
  const connected = room.state.socketConnected;
  useEffect(() => {
    if (!can) {
      return;
    }
    const onFocus = () => cmd.watchlist({ action: "list" });
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [can, cmd]);
  const items = later.items;
  useEffect(() => {
    if (!can || !connected) {
      return;
    }
    const hint = readOpenHint(roomId);
    const item = hint && items.find((i) => i.id === hint.id);
    if (item) {
      clearOpenHint();
      later.use(item, "play");
    }
  }, [can, connected, roomId, items, later]);
}

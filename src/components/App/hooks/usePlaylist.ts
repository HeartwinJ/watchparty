import { useMemo } from "react";
import type { RoomStore } from "../roomState";
import type { PlaylistAddItem, RoomCommands } from "../socketEvents";

/** Playlist actions. The playlist itself lives on the server and arrives via the "playlist" event. */
export function usePlaylist(opts: { store: RoomStore; cmd: RoomCommands }) {
  const { store, cmd } = opts;
  return useMemo(() => {
    // Commands say which item they mean, so they can't hit another one when the queue changed meanwhile
    const withUrl = (index: number, send: (url: string) => void) => {
      const item = store.get().playlist[index];
      if (item) {
        send(item.url);
      }
    };
    return {
      /** Plays an item now and removes it from the playlist (the server restores its metadata) */
      play: (index: number) =>
        withUrl(index, (url) => cmd.playlistPlay(index, url)),
      add: (url: string) => cmd.playlistAdd(url),
      /** Adds an item with a readable name (and AIOStreams metadata) */
      addItem: (item: PlaylistAddItem) => cmd.playlistAddItem(item),
      move: (index: number, toIndex: number) =>
        withUrl(index, (url) => cmd.playlistMove(index, toIndex, url)),
      remove: (index: number) =>
        withUrl(index, (url) => cmd.playlistDelete(index, url)),
    };
  }, [store, cmd]);
}

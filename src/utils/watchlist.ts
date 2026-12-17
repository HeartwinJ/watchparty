// Home's Watch later (the account's own list): GET /watchlist, DELETE /watchlist/:id, POST /watchlist/:id/open.
// Never sees a URL: saved links keep theirs on the server.
import { apiFetch } from "./api";
import { navigate } from "../router";
import { openInit, throwIfRoomLimit, throwIfRoomRefused } from "./rooms";
import { setOpenHint } from "../components/App/watchlist/logic";

export async function fetchWatchlist(
  signal?: AbortSignal,
): Promise<WatchlistItem[]> {
  const response = await apiFetch("/watchlist", { signal });
  if (!response.ok) {
    throw new Error(`watchlist ${response.status}`);
  }
  const data: unknown = await response.json();
  return Array.isArray(data) ? (data as WatchlistItem[]) : [];
}

export async function deleteWatchlistItem(id: string): Promise<void> {
  const response = await apiFetch(`/watchlist/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`watchlist delete ${response.status}`);
  }
}

/**
 * Opens a saved item in a new room hosted by the caller, or in `roomId` (one of the caller's rooms), and goes there
 * (RoomLimitError when full, RoomChoiceError when the room can't be used): a saved link plays there; a saved title
 * leaves a one-shot hint so the room page opens the source picker on it.
 */
export async function openWatchlistItem(
  id: string,
  chosenRoom?: string,
): Promise<string> {
  const response = await apiFetch(
    `/watchlist/${encodeURIComponent(id)}/open`,
    openInit(chosenRoom),
  );
  await throwIfRoomLimit(response);
  await throwIfRoomRefused(response);
  if (!response.ok) {
    throw new Error(`watchlist open ${response.status}`);
  }
  const { roomId, open } = (await response.json()) as WatchlistOpenRoom;
  if (open) {
    setOpenHint(roomId, id);
  }
  navigate("/watch/" + encodeURIComponent(roomId));
  return roomId;
}

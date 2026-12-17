// Home's Watch later (the account's own list): GET /watchlist, DELETE /watchlist/:id, POST /watchlist/:id/open.
// Never sees a URL: saved links keep theirs on the server.
import { apiFetch } from "./api";
import { navigate } from "../router";
import { throwIfRoomLimit } from "./rooms";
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
 * Opens a saved item in a new room hosted by the caller and goes there (RoomLimitError when full): a saved link
 * plays there; a saved title leaves a one-shot hint so the room page opens the source picker on it.
 */
export async function openWatchlistItem(id: string): Promise<string> {
  const response = await apiFetch(`/watchlist/${encodeURIComponent(id)}/open`, {
    method: "POST",
  });
  await throwIfRoomLimit(response);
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

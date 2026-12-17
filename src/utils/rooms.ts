import { navigate } from "../router";
import { apiFetch } from "./api";

/** 403 {error: "room_limit", limit}: this account already hosts as many rooms as it may */
export class RoomLimitError extends Error {
  limit: number;
  constructor(limit: number) {
    super(
      `You already host ${limit} ${limit === 1 ? "room" : "rooms"}, the most you can. Delete one under Your rooms on Home to start another.`,
    );
    this.name = "RoomLimitError";
    this.limit = limit;
  }
}

/** Throws RoomLimitError for a room-limit 403, else does nothing */
export async function throwIfRoomLimit(response: Response): Promise<void> {
  if (response.status !== 403) {
    return;
  }
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (body?.error === "room_limit") {
    throw new RoomLimitError(Number(body.limit) || 0);
  }
}

/** Home's "Open in" chose a room that can't be used: not the caller's (403 forbidden) or gone (404 room_not_found) */
export class RoomChoiceError extends Error {
  constructor(reason: "forbidden" | "room_not_found") {
    super(
      reason === "forbidden"
        ? "You can only open things in rooms you host."
        : "That room doesn't exist anymore.",
    );
    this.name = "RoomChoiceError";
  }
}

/** Throws RoomChoiceError when the chosen room was refused, else does nothing */
export async function throwIfRoomRefused(response: Response): Promise<void> {
  if (response.status !== 403 && response.status !== 404) {
    return;
  }
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (body?.error === "forbidden" || body?.error === "room_not_found") {
    throw new RoomChoiceError(body.error);
  }
}

/** The request init for POST …/resume or …/open: `{roomId}` when Home chose one of the caller's rooms */
export function openInit(roomId?: string): RequestInit {
  return roomId
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId }),
      }
    : { method: "POST" };
}

/** DELETE /rooms/:roomId refused: only the room's host (or the platform owner) can delete it */
export class NotRoomHostError extends Error {
  constructor() {
    super("Only the room's host can delete it.");
    this.name = "NotRoomHostError";
  }
}

/**
 * POST /createRoom (optionally preloading a video, which starts paused) and go to the new room.
 * Throws RoomLimitError when the account hosts as many rooms as it may.
 * Returns the room id (without the leading slash).
 */
export async function createRoom(
  opts: {
    video?: string;
    openNewTab?: boolean;
    replace?: boolean;
    /** Called with the new room's id (no slash) right before going there */
    beforeNavigate?: (roomId: string) => void;
  } = {},
): Promise<string> {
  const response = await apiFetch("/createRoom", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ video: opts.video ?? "" }),
  });
  await throwIfRoomLimit(response);
  if (!response.ok) {
    throw new Error(`Couldn't create a room (${response.status})`);
  }
  const { name } = (await response.json()) as { name: string };
  const path = "/watch" + name;
  opts.beforeNavigate?.(name.replace(/^\//, ""));
  if (opts.openNewTab) {
    window.open(path);
  } else {
    navigate(path, { replace: opts.replace });
  }
  return name.replace(/^\//, "");
}

/**
 * The host (or the platform owner): DELETE /rooms/:roomId (Home's room lists; the room page uses the
 * CMD:deleteRoom socket command). Resolves true when the room is gone (deleted now, or it didn't exist anymore).
 * Throws NotRoomHostError when someone else hosts it.
 */
export async function deleteRoom(roomId: string): Promise<boolean> {
  const response = await apiFetch(
    `/rooms/${encodeURIComponent(roomId.replace(/^\//, ""))}`,
    { method: "DELETE" },
  );
  if (response.status === 403) {
    throw new NotRoomHostError();
  }
  return response.status === 204 || response.status === 404;
}

/** What to call a room: its title from room settings when set, otherwise the readable generated name. */
export function roomDisplayName(roomId: string, title?: string): string {
  return title?.trim() || prettyRoomName(roomId);
}

/** A readable name for a room id ("brave-otter-sings" -> "Brave otter sings"). */
export function prettyRoomName(roomId: string): string {
  const words = roomId
    .replace(/^\/+/, "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .join(" ");
  if (!words) {
    return "Room";
  }
  return words[0].toUpperCase() + words.slice(1);
}

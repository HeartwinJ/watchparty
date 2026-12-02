import { apiFetch } from "./api";

/**
 * GET /rooms/mine: the rooms a signed-in account hosts and the ones it recently joined, kept on the server so they
 * show up on every device (Home's "Your rooms" and "Recently joined"). Open mode keeps the per-device list in
 * utils/recentRooms.ts instead, since everyone there is the same account.
 */
export async function fetchMyRooms(signal?: AbortSignal): Promise<MyRooms> {
  const response = await apiFetch("/rooms/mine", { signal });
  if (!response.ok) {
    throw new Error(`rooms/mine ${response.status}`);
  }
  const data = (await response.json()) as Partial<MyRooms> | null;
  return {
    hosted: Array.isArray(data?.hosted) ? data.hosted : [],
    hostedTotal:
      typeof data?.hostedTotal === "number"
        ? data.hostedTotal
        : (data?.hosted?.length ?? 0),
    joined: Array.isArray(data?.joined) ? data.joined : [],
    limit: typeof data?.limit === "number" ? data.limit : null,
  };
}

/** "2 of 3 rooms", or "2 rooms" without a limit */
export function roomUsageLabel(count: number, limit: number | null): string {
  if (limit !== null) {
    return `${count} of ${limit} ${limit === 1 ? "room" : "rooms"}`;
  }
  return `${count} ${count === 1 ? "room" : "rooms"}`;
}

/** Id of Home's "Your rooms" section (the room-limit toast scrolls to it) */
export const YOUR_ROOMS_ID = "your-rooms";

/** Brings Home's "Your rooms" into view, when it's on the page */
export function showYourRooms() {
  const el = document.getElementById(YOUR_ROOMS_ID);
  el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

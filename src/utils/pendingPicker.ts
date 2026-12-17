import type { PickerTarget } from "../components/App/ui/RoomUi";

/**
 * Home's Watch buttons open a room and its source picker on a title: Home stores where the picker should open, the
 * room page takes it once when it mounts (sessionStorage: this tab only, and only for a couple of minutes).
 */
export const PENDING_PICKER_KEY = "wp-open-picker";
const MAX_AGE_MS = 2 * 60 * 1000;

type Pending = { roomId: string; target: PickerTarget; at: number };

export function setPendingPicker(
  roomId: string,
  target: PickerTarget,
  now = Date.now(),
) {
  try {
    const value: Pending = {
      roomId: roomId.replace(/^\//, ""),
      target,
      at: now,
    };
    window.sessionStorage.setItem(PENDING_PICKER_KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable: the room opens without the picker
  }
}

/** The picker target stored for this room (removed once read), or null */
export function takePendingPicker(
  roomId: string,
  now = Date.now(),
): PickerTarget | null {
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PENDING_PICKER_KEY);
    if (raw === null) {
      return null;
    }
    const pending = JSON.parse(raw) as Partial<Pending> | null;
    if (
      !pending ||
      pending.roomId !== roomId.replace(/^\//, "") ||
      typeof pending.at !== "number" ||
      now - pending.at > MAX_AGE_MS ||
      !pending.target ||
      typeof pending.target !== "object"
    ) {
      return null;
    }
    window.sessionStorage.removeItem(PENDING_PICKER_KEY);
    return pending.target;
  } catch {
    return null;
  }
}

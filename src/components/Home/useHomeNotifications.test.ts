// Home's background polling: only while hidden, allowed and a hosted room has notifications on; notifies 0 → people.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMyRooms = vi.fn();
vi.mock("../../utils/myRooms", () => ({
  fetchMyRooms: (...a: unknown[]) => fetchMyRooms(...a),
}));
const { useHomeNotifications } = await import("./useHomeNotifications");
const { HOME_POLL_MS, NOTIFY_PREF_KEY } =
  await import("../../utils/notifications");

let shown: { title: string; opts: NotificationOptions }[] = [];
class FakeNotification {
  static permission: NotificationPermission = "granted";
  onclick = null;
  constructor(title: string, opts: NotificationOptions) {
    shown.push({ title, opts });
  }
}
let visibility: DocumentVisibilityState = "visible";
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

const room = (over: Partial<AccountRoom>): AccountRoom => ({
  roomId: "calm-fox",
  title: "Movie night",
  lastUpdateTime: 1,
  createdAt: 1,
  peopleNow: 0,
  nowPlaying: null,
  passwordEnabled: true,
  schedule: null,
  notifications: true,
  lastPlayed: null,
  poster: null,
  art: null,
  people: [],
  hostName: null,
  ...over,
});
const list = (hosted: AccountRoom[]): MyRooms => ({
  hosted,
  hostedTotal: hosted.length,
  joined: [],
  limit: 3,
});

beforeEach(() => {
  vi.useFakeTimers();
  shown = [];
  visibility = "visible";
  FakeNotification.permission = "granted";
  vi.stubGlobal("Notification", FakeNotification);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  fetchMyRooms.mockReset();
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = async (ms = HOME_POLL_MS) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe("useHomeNotifications", () => {
  it("polls while hidden and notifies when someone joins", async () => {
    const onRooms = vi.fn();
    const { unmount } = renderHook(() =>
      useHomeNotifications(list([room({})]), onRooms),
    );
    await tick();
    expect(fetchMyRooms).not.toHaveBeenCalled();
    setVisibility("hidden");
    fetchMyRooms.mockResolvedValueOnce(list([room({ peopleNow: 1 })]));
    await tick();
    expect(fetchMyRooms).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([expect.objectContaining({ title: "Movie night" })]);
    expect(shown[0].opts.body).toBe("Someone joined your room");
    expect(onRooms).toHaveBeenCalledWith(list([room({ peopleNow: 1 })]));
    // Still there: no repeat
    fetchMyRooms.mockResolvedValueOnce(list([room({ peopleNow: 2 })]));
    await tick();
    expect(shown).toHaveLength(1);
    // Errors just wait for the next round
    fetchMyRooms.mockRejectedValueOnce(new Error("offline"));
    await tick();
    expect(fetchMyRooms).toHaveBeenCalledTimes(3);
    setVisibility("visible");
    await tick(3 * HOME_POLL_MS);
    expect(fetchMyRooms).toHaveBeenCalledTimes(3);
    unmount();
  });

  it("never polls without a room that has notifications on, permission or the device's consent", async () => {
    const off = renderHook(() =>
      useHomeNotifications(list([room({ notifications: false })]), vi.fn()),
    );
    setVisibility("hidden");
    await tick();
    off.unmount();
    const none = renderHook(() => useHomeNotifications(null, vi.fn()));
    await tick();
    none.unmount();
    FakeNotification.permission = "default";
    const noPermission = renderHook(() =>
      useHomeNotifications(list([room({})]), vi.fn()),
    );
    await tick();
    noPermission.unmount();
    FakeNotification.permission = "granted";
    window.localStorage.setItem(NOTIFY_PREF_KEY, "off");
    renderHook(() => useHomeNotifications(list([room({})]), vi.fn()));
    await tick();
    expect(fetchMyRooms).not.toHaveBeenCalled();
  });
});

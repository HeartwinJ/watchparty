// useRoomNotifications against a fake Notification and a controllable document.visibilityState: what notifies,
// when (hidden, opted in, room setting on, not a ghost), bursts, the unread badge and clearing on return.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./useStore";
import { createInitialRoomState, type RoomState } from "../roomState";
import {
  resetNotifyChoice,
  useNotifyChoice,
  useRoomNotifications,
} from "./useRoomNotifications";
import type { Room } from "./useRoom";
import { NOTIFY_PREF_KEY } from "../../../utils/notifications";
import { withDisplayName } from "../logic/media";

let shown: FakeNotification[] = [];
class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = "granted";
    return "granted" as NotificationPermission;
  });
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    public title: string,
    public opts: NotificationOptions,
  ) {
    shown.push(this);
  }
}

let visibility: DocumentVisibilityState = "visible";
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

const msg = (id: string, text: string, n: number): ChatMessage => ({
  id,
  msg: text,
  timestamp: new Date(1_000 + n).toISOString(),
});

function setup(patch: Partial<RoomState> = {}) {
  const hook = renderHook(() => {
    const [state, store] = useStore(() => ({
      ...createInitialRoomState(),
      roomSettings: {
        ...createInitialRoomState().roomSettings,
        notifications: true,
      },
      nameMap: { me: "Me", kim: "Kim", bo: "Bo" },
      ...patch,
    }));
    const room = { state, store, clientId: "me" } as unknown as Room;
    const notify = useRoomNotifications(room, "calm-fox", "Calm fox");
    return { store, notify };
  });
  const set = (p: Partial<RoomState>) =>
    act(() => hook.result.current.store.set(p));
  const get = () => hook.result.current.store.get();
  // The first roster primes the diff
  set({ participants: [{ id: "me" }] });
  return { hook, set, get };
}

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
  window.localStorage.setItem(NOTIFY_PREF_KEY, "on");
  resetNotifyChoice();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  resetNotifyChoice();
});

describe("useRoomNotifications", () => {
  it("does nothing while the tab is visible", () => {
    const { set, get, hook } = setup();
    expect(hook.result.current.notify.status).toBe("on");
    set({ chat: [...get().chat, msg("kim", "hi", 1)] });
    set({ participants: [{ id: "me" }, { id: "kim" }] });
    expect(shown).toEqual([]);
    expect(hook.result.current.notify.unread).toBe(0);
  });

  it("notifies chat from others while hidden, counts unread and clears on return", () => {
    const { set, get, hook } = setup();
    setVisibility("hidden");
    set({ chat: [...get().chat, msg("me", "mine", 0)] });
    set({ chat: [...get().chat, msg("kim", "hello", 1)] });
    expect(shown.map((n) => [n.title, n.opts.body, n.opts.tag])).toEqual([
      ["Kim · Calm fox", "hello", "wp:calm-fox:chat"],
    ]);
    expect(hook.result.current.notify.unread).toBe(1);
    // A burst inside the rate limit collapses into one later notification
    set({ chat: [...get().chat, msg("kim", "two", 2)] });
    set({ chat: [...get().chat, msg("bo", "three", 3)] });
    expect(shown).toHaveLength(1);
    expect(hook.result.current.notify.unread).toBe(3);
    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    expect(shown.map((n) => [n.title, n.opts.body])).toEqual([
      ["Kim · Calm fox", "hello"],
      ["2 new messages · Calm fox", "Bo: three"],
    ]);
    // System and personless lines don't count
    set({
      chat: [
        ...get().chat,
        { ...msg("kim", "x", 4), cmd: "seek" },
        { ...msg("", "{}", 5), cmd: "nowPlaying" },
      ],
    });
    expect(hook.result.current.notify.unread).toBe(3);
    setVisibility("visible");
    expect(hook.result.current.notify.unread).toBe(0);
    expect(shown[0].close).toHaveBeenCalled();
  });

  it("drops held-back chat when the tab comes back", () => {
    const { set, get } = setup();
    setVisibility("hidden");
    set({ chat: [...get().chat, msg("kim", "a", 1)] });
    set({ chat: [...get().chat, msg("kim", "b", 2)] });
    setVisibility("visible");
    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    expect(shown).toHaveLength(1);
  });

  it("still notifies the next time the tab is hidden after something was held back", () => {
    const { set, get } = setup();
    setVisibility("hidden");
    set({ chat: [...get().chat, msg("kim", "a", 1)] });
    set({ chat: [...get().chat, msg("kim", "b", 2)] });
    setVisibility("visible");
    setVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(shown).toHaveLength(1);
    set({ chat: [...get().chat, msg("kim", "c", 3)] });
    set({ participants: [{ id: "me" }, { id: "bo" }] });
    expect(shown.map((n) => n.opts.body)).toEqual(["a", "c", "Bo joined"]);
  });

  it("drops held-back chat when the host turns notifications off", () => {
    const { set, get } = setup();
    setVisibility("hidden");
    set({ chat: [...get().chat, msg("kim", "a", 1)] });
    set({ chat: [...get().chat, msg("kim", "b", 2)] });
    set({ roomSettings: { ...get().roomSettings, notifications: false } });
    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    expect(shown).toHaveLength(1);
  });

  it("ignores a chat reload", () => {
    const { set, get } = setup();
    setVisibility("hidden");
    set({
      chat: [msg("kim", "old", 1), msg("bo", "older", 2)],
      chatInitCount: get().chatInitCount + 1,
    });
    expect(shown).toEqual([]);
  });

  it("notifies joins, a new video, a ready check and a call", () => {
    const { set } = setup();
    setVisibility("hidden");
    set({ participants: [{ id: "me" }, { id: "kim" }] });
    expect(shown.at(-1)?.opts.body).toBe("Kim joined");
    const url = withDisplayName(
      "https://aio.example.com/api/v1/debrid/playback/SECRET",
      "Spring",
    );
    set({ roomMedia: url });
    act(() => {
      vi.advanceTimersByTime(1_600);
    });
    expect(shown.at(-1)?.opts.body).toBe("Now playing Spring");
    set({ readyCheck: { active: true, waitingFor: ["me"] } });
    expect(shown.at(-1)?.opts.body).toBe(
      "The room paused and is waiting for you",
    );
    set({
      call: {
        ...createInitialRoomState().call,
        members: [
          {
            clientId: "kim",
            session: "s-kim-1234",
            muted: false,
            camera: false,
            wantsVideo: true,
            joinedAt: 1,
            reconnecting: false,
          },
        ],
      },
    });
    expect(shown.at(-1)?.opts.body).toBe("Kim started a call");
    for (const n of shown) {
      expect(`${n.title} ${n.opts.body}`).not.toMatch(/https?:|SECRET/);
    }
  });

  it("skips a video that changed again before it settled", () => {
    const { set } = setup();
    setVisibility("hidden");
    set({ roomMedia: "https://example.com/a.mp4" });
    set({ roomMedia: "" });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(shown).toEqual([]);
  });

  it("says nothing about what was there before the first roster", () => {
    const r = renderHook(() => {
      const [state, store] = useStore(() => ({
        ...createInitialRoomState(),
        roomSettings: {
          ...createInitialRoomState().roomSettings,
          notifications: true,
        },
      }));
      const room = { state, store, clientId: "me" } as unknown as Room;
      useRoomNotifications(room, "calm-fox", "Calm fox");
      return store;
    });
    setVisibility("hidden");
    act(() =>
      r.result.current.set({
        roomMedia: "https://example.com/a.mp4",
        chat: [msg("kim", "old", 1)],
      }),
    );
    act(() =>
      r.result.current.set({ participants: [{ id: "me" }, { id: "kim" }] }),
    );
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(shown).toEqual([]);
  });

  it("is silent for ghosts, with the room setting off, or after turning it off", () => {
    const ghost = setup({ ghost: true });
    setVisibility("hidden");
    ghost.set({ chat: [msg("kim", "hi", 1)] });
    expect(ghost.hook.result.current.notify).toMatchObject({
      status: "off",
      unread: 0,
    });
    ghost.hook.unmount();

    visibility = "visible";
    const off = setup({
      roomSettings: createInitialRoomState().roomSettings,
    });
    setVisibility("hidden");
    off.set({ chat: [msg("kim", "hi", 1)] });
    expect(off.hook.result.current.notify.status).toBe("off");
    off.hook.unmount();

    window.localStorage.setItem(NOTIFY_PREF_KEY, "off");
    resetNotifyChoice();
    const declined = setup();
    declined.set({ chat: [msg("kim", "hi", 1)] });
    expect(declined.hook.result.current.notify).toMatchObject({
      status: "declined",
      unread: 0,
    });
    expect(shown).toEqual([]);
  });

  it("counts unread without permission, but doesn't notify", () => {
    window.localStorage.removeItem(NOTIFY_PREF_KEY);
    resetNotifyChoice();
    FakeNotification.permission = "default";
    const { set, hook } = setup();
    expect(hook.result.current.notify.status).toBe("ask");
    setVisibility("hidden");
    set({ chat: [msg("kim", "hi", 1)] });
    set({ participants: [{ id: "me" }, { id: "kim" }] });
    expect(hook.result.current.notify.unread).toBe(1);
    expect(shown).toEqual([]);
  });

  it("notifies the scheduled start only in the background", () => {
    const { hook } = setup();
    act(() => hook.result.current.notify.notifySchedule("It's time: Fri"));
    expect(shown).toEqual([]);
    setVisibility("hidden");
    act(() => hook.result.current.notify.notifySchedule("It's time: Fri"));
    expect(shown.map((n) => n.opts.body)).toEqual(["It's time: Fri"]);
  });
});

describe("useNotifyChoice", () => {
  it("asks the browser only on Turn on, and remembers Not now", async () => {
    window.localStorage.clear();
    resetNotifyChoice();
    FakeNotification.permission = "default";
    const { result } = renderHook(() => useNotifyChoice());
    expect(result.current).toMatchObject({ pref: null, permission: "default" });
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.turnOn();
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ pref: "on", permission: "granted" });
    act(() => result.current.turnOff());
    expect(result.current.pref).toBe("off");
    // Already granted: no second request
    await act(async () => {
      await result.current.turnOn();
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it("notices a permission changed in the browser's settings", () => {
    const { result } = renderHook(() => useNotifyChoice());
    expect(result.current.permission).toBe("granted");
    FakeNotification.permission = "denied";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.permission).toBe("denied");
  });

  it("survives a failing permission request", async () => {
    FakeNotification.permission = "default";
    FakeNotification.requestPermission.mockRejectedValueOnce(new Error("x"));
    resetNotifyChoice();
    const { result } = renderHook(() => useNotifyChoice());
    await act(async () => {
      await result.current.turnOn();
    });
    expect(result.current.pref).toBe("on");
  });
});

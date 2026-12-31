import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as logic from "../logic/introPreload";
import {
  createInitialRoomState,
  DEFAULT_ROOM_SETTINGS,
  type RoomState,
} from "../roomState";
import { useIntroPreload } from "./useIntroPreload";
import type { PlayerApi } from "./usePlayer";
import { useStore } from "./useStore";

const V = "https://example.com/ep.mp4";
const segments: EpisodeSegment[] = [
  { id: "i", kind: "intro", start: 40, end: 130 },
];

function setup(over: Partial<RoomState> = {}) {
  const video = {
    currentSrc: V,
    currentTime: 20,
    crossOrigin: "anonymous",
    buffered: { length: 1, start: () => 0, end: () => 60 },
  };
  const player = {
    html: () => ({ getVideoEl: () => video }),
  } as unknown as PlayerApi;
  const setSkips = vi.fn();
  const made: HTMLVideoElement[] = [];
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const el = create(tag);
    if (tag === "video") {
      made.push(el as HTMLVideoElement);
    }
    return el;
  }) as typeof document.createElement);
  const hook = renderHook(() => {
    const [state, store] = useStore(createInitialRoomState);
    useIntroPreload({ state, store, player, setSkips });
    return { state, store };
  });
  const set = (patch: Partial<RoomState>) =>
    act(() => hook.result.current.store.set(patch));
  set({
    roomMedia: V,
    loading: false,
    playback: { mode: "direct" },
    roomSettings: { ...DEFAULT_ROOM_SETTINGS, skipIntro: true },
    episodeSegments: { video: V, segments, unskipped: [] },
    ...over,
  });
  const tick = () => act(() => vi.advanceTimersByTime(1000));
  return { ...hook, video, setSkips, made, set, tick };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(logic, "sharesMediaCache").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useIntroPreload", () => {
  it("tells the converter which parts the room skips", () => {
    const t = setup();
    expect(t.setSkips).toHaveBeenLastCalledWith([{ start: 40, end: 130 }]);
    t.set({ episodeSegments: { video: V, segments, unskipped: ["i"] } });
    expect(t.setSkips).toHaveBeenLastCalledWith([]);
  });

  it("loads the part after the intro once, and frees it after the skip", () => {
    const t = setup();
    t.tick();
    t.tick();
    expect(t.made).toHaveLength(1);
    const el = t.made[0];
    expect(el.src).toBe(V);
    expect(el.currentTime).toBe(130);
    expect(el.crossOrigin).toBe("anonymous");
    expect(el.muted).toBe(true);
    expect(el.isConnected).toBe(false);
    t.video.currentTime = 131;
    t.tick();
    expect(el.getAttribute("src")).toBe(V);
    t.video.currentTime = 136;
    t.tick();
    expect(el.getAttribute("src")).toBeNull();
    expect(t.made).toHaveLength(1);
  });

  it("frees it when the video changes, the intro is watched after all, or on leaving", () => {
    const t = setup();
    t.tick();
    t.video.currentSrc = "https://example.com/other.mp4";
    t.tick();
    expect(t.made[0].getAttribute("src")).toBeNull();
    expect(t.made).toHaveLength(2);
    t.set({ episodeSegments: { video: V, segments, unskipped: ["i"] } });
    expect(t.made[1].getAttribute("src")).toBeNull();
    t.set({ episodeSegments: { video: V, segments, unskipped: [] } });
    t.tick();
    expect(t.made).toHaveLength(3);
    t.unmount();
    expect(t.made[2].getAttribute("src")).toBeNull();
  });

  it("does nothing far from the intro, while loading, for converted or local media, or with Skip intro off", () => {
    const t = setup();
    t.video.currentTime = 5;
    t.tick();
    t.video.currentTime = 20;
    t.video.buffered.end = () => 21;
    t.tick();
    t.video.buffered.end = () => 60;
    t.set({ loading: true });
    t.tick();
    t.set({ loading: false });
    t.video.currentSrc = "blob:x";
    t.tick();
    t.video.currentSrc = V;
    t.set({ playback: { mode: "convert", heavy: false, reason: "" } });
    t.tick();
    t.set({
      playback: { mode: "direct" },
      roomSettings: DEFAULT_ROOM_SETTINGS,
    });
    t.tick();
    expect(t.made).toHaveLength(0);
  });

  it("does nothing in browsers that would download it twice", () => {
    vi.mocked(logic.sharesMediaCache).mockReturnValue(false);
    const t = setup();
    t.tick();
    expect(t.made).toHaveLength(0);
  });
});

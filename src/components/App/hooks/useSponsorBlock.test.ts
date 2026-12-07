import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createInitialRoomState } from "../roomState";
import { useStore } from "./useStore";
import type { PlayerApi } from "./usePlayer";
import type { RoomCommands } from "../socketEvents";
import { useSponsorBlock } from "./useSponsorBlock";

const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const segments: SponsorSegment[] = [
  { uuid: "s1", category: "sponsor", start: 10, end: 40 },
  { uuid: "o1", category: "outro", start: 200, end: 230 },
];

function setup() {
  const media = { time: 0, paused: false };
  const player = {
    current: () => ({
      getCurrentTime: () => media.time,
      shouldPlay: () => media.paused,
    }),
  } as unknown as PlayerApi;
  const sponsorSkip = vi.fn();
  const cmd = { sponsorSkip } as unknown as RoomCommands;
  const hook = renderHook(() => {
    const [state, store] = useStore(createInitialRoomState);
    useSponsorBlock({ state, store, cmd, player });
    return { state, store };
  });
  act(() =>
    hook.result.current.store.set({
      roomMedia: YT,
      loading: false,
      sponsorSegments: { video: YT, segments, unskipped: [] },
    }),
  );
  return { ...hook, media, sponsorSkip };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSponsorBlock", () => {
  it("reports an enabled segment once while we're in it", () => {
    const { media, sponsorSkip } = setup();
    act(() => vi.advanceTimersByTime(500));
    expect(sponsorSkip).not.toHaveBeenCalled();
    media.time = 12;
    act(() => vi.advanceTimersByTime(1000));
    expect(sponsorSkip).toHaveBeenCalledTimes(1);
    expect(sponsorSkip).toHaveBeenCalledWith("s1");
    // Still in it after the cooldown (the room didn't skip yet): ask again
    act(() => vi.advanceTimersByTime(3000));
    expect(sponsorSkip).toHaveBeenCalledTimes(2);
    // The outro isn't on by default
    sponsorSkip.mockClear();
    media.time = 210;
    act(() => vi.advanceTimersByTime(1000));
    expect(sponsorSkip).not.toHaveBeenCalled();
  });

  it("stays quiet while paused, loading, for other videos, ghosts and segments someone chose to watch", () => {
    const { result, media, sponsorSkip } = setup();
    media.time = 12;
    media.paused = true;
    act(() => vi.advanceTimersByTime(500));
    media.paused = false;
    act(() => result.current.store.set({ roomPaused: true }));
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.store.set({ roomPaused: false, loading: true }));
    act(() => vi.advanceTimersByTime(500));
    act(() =>
      result.current.store.set({
        loading: false,
        sponsorSegments: { video: YT, segments, unskipped: ["s1"] },
      }),
    );
    act(() => vi.advanceTimersByTime(500));
    act(() =>
      result.current.store.set({
        sponsorSegments: { video: YT, segments, unskipped: [] },
        ghost: true,
      }),
    );
    act(() => vi.advanceTimersByTime(500));
    act(() =>
      result.current.store.set({
        ghost: false,
        roomMedia: "https://example.com/a.mp4",
      }),
    );
    act(() => vi.advanceTimersByTime(500));
    expect(sponsorSkip).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createInitialRoomState, DEFAULT_ROOM_SETTINGS } from "../roomState";
import { useStore } from "./useStore";
import type { PlayerApi } from "./usePlayer";
import type { RoomCommands } from "../socketEvents";
import { useEpisodeSegments } from "./useEpisodeSegments";

const V = "https://example.com/ep.mkv";
const segments: EpisodeSegment[] = [
  { id: "r", kind: "recap", start: 0, end: 40 },
  { id: "i", kind: "intro", start: 60, end: 120 },
];

function setup(skipIntro: boolean, ghost = false) {
  const media = { time: 0, paused: false };
  const player = {
    current: () => ({
      getCurrentTime: () => media.time,
      shouldPlay: () => media.paused,
    }),
  } as unknown as PlayerApi;
  const episodeSkip = vi.fn();
  const cmd = { episodeSkip } as unknown as RoomCommands;
  const hook = renderHook(() => {
    const [state, store] = useStore(createInitialRoomState);
    useEpisodeSegments({ state, store, cmd, player });
    return { state, store };
  });
  act(() =>
    hook.result.current.store.set({
      roomMedia: V,
      loading: false,
      ghost,
      roomSettings: { ...DEFAULT_ROOM_SETTINGS, skipIntro },
      episodeSegments: { video: V, segments, unskipped: [] },
    }),
  );
  return { ...hook, media, episodeSkip };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useEpisodeSegments", () => {
  it("reports an intro while Skip intro is on, never a recap", () => {
    const { media, episodeSkip } = setup(true);
    media.time = 10;
    act(() => vi.advanceTimersByTime(1000));
    expect(episodeSkip).not.toHaveBeenCalled();
    media.time = 61;
    act(() => vi.advanceTimersByTime(1000));
    expect(episodeSkip).toHaveBeenCalledTimes(1);
    expect(episodeSkip).toHaveBeenCalledWith("i");
  });

  it("doesn't report while paused, with the setting off, or for ghosts", () => {
    const paused = setup(true);
    paused.media.time = 61;
    paused.media.paused = true;
    act(() => vi.advanceTimersByTime(1000));
    expect(paused.episodeSkip).not.toHaveBeenCalled();
    cleanup();
    const off = setup(false);
    off.media.time = 61;
    act(() => vi.advanceTimersByTime(1000));
    expect(off.episodeSkip).not.toHaveBeenCalled();
    cleanup();
    const ghost = setup(true, true);
    ghost.media.time = 61;
    act(() => vi.advanceTimersByTime(1000));
    expect(ghost.episodeSkip).not.toHaveBeenCalled();
  });
});

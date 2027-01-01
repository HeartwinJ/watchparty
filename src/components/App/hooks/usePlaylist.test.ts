// The queue commands.
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStore } from "./useStore";
import { createInitialRoomState, type RoomState } from "../roomState";
import { usePlaylist } from "./usePlaylist";

function useRoomStore(init: Partial<RoomState> = {}) {
  return useStore(() => ({ ...createInitialRoomState(), ...init }));
}

describe("usePlaylist", () => {
  function setup(playlist: PlaylistVideo[]) {
    const cmd = {
      playlistPlay: vi.fn(),
      playlistDelete: vi.fn(),
      playlistAdd: vi.fn(),
      playlistAddItem: vi.fn(),
      playlistMove: vi.fn(),
    };
    const { result } = renderHook(() => {
      const [, store] = useRoomStore({ playlist });
      return usePlaylist({ store, cmd: cmd as any });
    });
    return { p: result.current, cmd };
  }
  const two = [
    { url: "https://x/a.mp4", name: "A" } as PlaylistVideo,
    { url: "https://x/b.mp4", name: "B" } as PlaylistVideo,
  ];

  it("plays an item now, saying which one it means", () => {
    const { p, cmd } = setup(two);
    p.play(1);
    // Out of range: nothing
    p.play(5);
    expect(cmd.playlistPlay.mock.calls).toEqual([[1, "https://x/b.mp4"]]);
    // The server takes it out of the queue
    expect(cmd.playlistDelete).not.toHaveBeenCalled();
  });

  it("adds, moves and removes", () => {
    const { p, cmd } = setup(two);
    p.add("https://x/a.mp4");
    p.addItem({ url: "https://x/b.mp4", name: "B" });
    p.move(1, 0);
    p.move(2, 0);
    p.remove(0);
    p.remove(2);
    expect(cmd.playlistAdd).toHaveBeenCalledWith("https://x/a.mp4");
    expect(cmd.playlistAddItem).toHaveBeenCalledWith({
      url: "https://x/b.mp4",
      name: "B",
    });
    expect(cmd.playlistMove.mock.calls).toEqual([[1, 0, "https://x/b.mp4"]]);
    expect(cmd.playlistDelete.mock.calls).toEqual([[0, "https://x/a.mp4"]]);
  });
});

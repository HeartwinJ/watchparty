import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { fakeRoom } from "../../../test/renderRoom";
import type { Room } from "../hooks/useRoom";
import { DEFAULT_ROOM_SETTINGS } from "../roomState";
import { EpisodeSkipButton, EpisodeSkipButtonView } from "./EpisodeSkipButton";
import { EpisodeSkipNotice, showEpisodeSkipNotice } from "./EpisodeSkipNotice";

afterEach(cleanup);

const V = "https://example.com/ep.mkv";
const segments: EpisodeSegment[] = [
  { id: "r", kind: "recap", start: 0, end: 40 },
  { id: "i", kind: "intro", start: 60, end: 120 },
  { id: "c", kind: "credits", start: 1300, end: 1400 },
];
const roomWith = (over: Record<string, unknown> = {}) =>
  fakeRoom({
    roomMedia: V,
    loading: false,
    episodeSegments: { video: V, segments, unskipped: [] },
    roomSettings: { ...DEFAULT_ROOM_SETTINGS, skipIntro: false },
    ...over,
  });
const renderButton = (room: ReturnType<typeof fakeRoom>, time: number) =>
  render(
    <MantineProvider env="test">
      <EpisodeSkipButton room={room as unknown as Room} currentTime={time} />
    </MantineProvider>,
  );

describe("EpisodeSkipButton", () => {
  it("shows Skip intro inside an intro the room doesn't skip, and skips for everyone", () => {
    const room = roomWith();
    renderButton(room, 70);
    fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
    expect(room.cmd.episodeSkipNow).toHaveBeenCalledWith("i");
  });

  it("shows Skip recap even while intros are skipped automatically", () => {
    renderButton(
      roomWith({
        roomSettings: { ...DEFAULT_ROOM_SETTINGS, skipIntro: true },
      }),
      10,
    );
    expect(screen.getByRole("button", { name: "Skip recap" })).toBeTruthy();
    cleanup();
    renderButton(
      roomWith({
        roomSettings: { ...DEFAULT_ROOM_SETTINGS, skipIntro: true },
      }),
      70,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hides outside segments, in credits, for ghosts and while loading", () => {
    renderButton(roomWith(), 200);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    renderButton(roomWith(), 1350);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    renderButton(roomWith({ ghost: true }), 70);
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    renderButton(roomWith({ loading: true }), 70);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps its clicks from reaching the player", () => {
    const outer = vi.fn();
    const onSkip = vi.fn();
    render(
      <div onPointerUp={outer} onPointerDown={outer} onDoubleClick={outer}>
        <EpisodeSkipButtonView kind="intro" onSkip={onSkip} />
      </div>,
    );
    const button = screen.getByRole("button");
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    fireEvent.doubleClick(button);
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("EpisodeSkipNotice", () => {
  it("shows the room's latest skip, undoes it and goes away on its own", () => {
    vi.useFakeTimers();
    const room = roomWith({
      episodeSkip: { ...segments[1], manual: false, at: Date.now() },
    });
    render(
      <MantineProvider env="test">
        <EpisodeSkipNotice room={room as unknown as Room} />
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Skipped intro (1:00)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(room.cmd.episodeUndo).toHaveBeenCalledWith("i");
    act(() => vi.advanceTimersByTime(9000));
    expect(screen.queryByRole("status")).toBeNull();
    vi.useRealTimers();
  });

  it("has no Undo for ghosts", () => {
    const room = roomWith({
      ghost: true,
      episodeSkip: { ...segments[0], manual: true, at: Date.now() },
    });
    render(
      <MantineProvider env="test">
        <EpisodeSkipNotice room={room as unknown as Room} />
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain("Skipped recap");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is up for a few seconds", () => {
    expect(showEpisodeSkipNotice(null, 0)).toBe(false);
    expect(showEpisodeSkipNotice({ at: 1000 }, 5000)).toBe(true);
    expect(showEpisodeSkipNotice({ at: 1000 }, 9500)).toBe(false);
  });
});

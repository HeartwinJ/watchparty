import {
  cleanup,
  fireEvent,
  render,
  screen,
  act,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { IntroSkipNoticeView } from "./IntroSkipNotice";
import { IntroSkipNotice } from "../introSkip/IntroSkipNotice";
import { renderWithPlayerRoom } from "../../../test/playerRoom";

afterEach(cleanup);

const MEDIA = "https://example.com/show-s01e02.mp4";

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("IntroSkipNoticeView", () => {
  it("says how much was skipped and offers to watch from the start", () => {
    const onWatchFromStart = vi.fn();
    render(
      <MantineProvider env="test">
        <IntroSkipNoticeView seconds={90} onWatchFromStart={onWatchFromStart} />
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Skipped intro (1:30)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Watch from start" }));
    expect(onWatchFromStart).toHaveBeenCalledTimes(1);
  });

  it("keeps its clicks from reaching the player", () => {
    const outer = vi.fn();
    render(
      <MantineProvider env="test">
        <div onPointerUp={outer} onDoubleClick={outer}>
          <IntroSkipNoticeView seconds={90} onWatchFromStart={() => {}} />
        </div>
      </MantineProvider>,
    );
    fireEvent.pointerUp(screen.getByRole("status"));
    fireEvent.doubleClick(screen.getByRole("status"));
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("IntroSkipNotice", () => {
  it("shows for 10 s after a skip, then goes away on its own", () => {
    renderWithPlayerRoom((room) => <IntroSkipNotice room={room} />, {
      state: { roomMedia: MEDIA, introSkip: { seconds: 90, at: Date.now() } },
    });
    expect(screen.getByRole("status").textContent).toContain("1:30");
    act(() => {
      vi.advanceTimersByTime(10_100);
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("Watch from start seeks the room to 0 and hides it", () => {
    const r = renderWithPlayerRoom((room) => <IntroSkipNotice room={room} />, {
      state: { roomMedia: MEDIA, introSkip: { seconds: 45, at: Date.now() } },
    });
    fireEvent.click(screen.getByRole("button", { name: "Watch from start" }));
    expect(r.player.roomSeek).toHaveBeenCalledWith(0);
    expect(screen.queryByRole("status")).toBeNull();
    // A new skip shows again
    r.setState({ introSkip: { seconds: 30, at: Date.now() + 1 } });
    expect(screen.getByRole("status").textContent).toContain("0:30");
  });

  it("never for live streams or without a skip", () => {
    const r = renderWithPlayerRoom((room) => <IntroSkipNotice room={room} />, {
      state: {
        roomMedia: MEDIA,
        isLiveStream: true,
        introSkip: { seconds: 45, at: Date.now() },
      },
    });
    expect(screen.queryByRole("status")).toBeNull();
    r.setState({ isLiveStream: false, introSkip: null });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

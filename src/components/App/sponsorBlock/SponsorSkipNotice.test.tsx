import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { fakeRoom } from "../../../test/renderRoom";
import type { Room } from "../hooks/useRoom";
import {
  SponsorSkipNotice,
  showSponsorSkipNotice,
  SponsorSkipNoticeView,
} from "./SponsorSkipNotice";

afterEach(cleanup);

const info: SponsorSkipInfo = {
  uuid: "s1",
  category: "sponsor",
  start: 10,
  end: 40,
};

describe("SponsorSkipNoticeView", () => {
  it("says what was skipped and offers to undo it", () => {
    const onUndo = vi.fn();
    render(
      <MantineProvider env="test">
        <SponsorSkipNoticeView info={info} onUndo={onUndo} />
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Skipped sponsor (0:30)",
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("keeps its clicks from reaching the player", () => {
    const outer = vi.fn();
    render(
      <MantineProvider env="test">
        <div onPointerUp={outer} onDoubleClick={outer}>
          <SponsorSkipNoticeView info={info} />
        </div>
      </MantineProvider>,
    );
    fireEvent.pointerUp(screen.getByRole("status"));
    fireEvent.doubleClick(screen.getByRole("status"));
    expect(outer).not.toHaveBeenCalled();
  });

  it("has no button without onUndo (ghosts)", () => {
    render(
      <MantineProvider env="test">
        <SponsorSkipNoticeView info={info} />
      </MantineProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is up for a few seconds", () => {
    expect(showSponsorSkipNotice(null, 0)).toBe(false);
    expect(showSponsorSkipNotice({ at: 1000 }, 5000)).toBe(true);
    expect(showSponsorSkipNotice({ at: 1000 }, 9500)).toBe(false);
  });
});

describe("SponsorSkipNotice", () => {
  it("shows the room's latest skip, undoes it and goes away on its own", () => {
    vi.useFakeTimers();
    const room = fakeRoom({ sponsorSkip: { ...info, at: Date.now() } });
    render(
      <MantineProvider env="test">
        <SponsorSkipNotice room={room as unknown as Room} />
      </MantineProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(room.cmd.sponsorUndo).toHaveBeenCalledWith("s1");
    act(() => vi.advanceTimersByTime(9000));
    expect(screen.queryByRole("status")).toBeNull();
    vi.useRealTimers();
  });

  it("is nothing without a skip, and has no Undo for ghosts", () => {
    const first = render(
      <MantineProvider env="test">
        <SponsorSkipNotice room={fakeRoom() as unknown as Room} />
      </MantineProvider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
    first.unmount();
    const ghost = fakeRoom({
      ghost: true,
      sponsorSkip: { ...info, at: Date.now() },
    });
    render(
      <MantineProvider env="test">
        <SponsorSkipNotice room={ghost as unknown as Room} />
      </MantineProvider>,
    );
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

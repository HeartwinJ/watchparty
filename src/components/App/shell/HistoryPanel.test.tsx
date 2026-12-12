// The History tab: asks for the list, shows progress / Watched, plays and queues for everyone, removal for room
// controls only, view only for ghosts.
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HistoryPanel } from "./HistoryPanel";
import { historyRowStatus, playLabel } from "./historyList";
import { fakeRoom, hostState, renderUi } from "../../../test/renderRoom";

afterEach(() => cleanup());

const NOW = Date.UTC(2026, 11, 12, 12);
const item = (over: Partial<RoomHistoryItem> = {}): RoomHistoryItem => ({
  id: 1,
  kind: "aiostreams",
  title: "Example Show",
  subtitle: "S02E04 · The Fourth",
  poster: "https://images.example.com/p.jpg",
  position: 600,
  duration: 1320,
  updatedAt: NOW - 2 * 3_600_000,
  finished: false,
  group: "meta:tt1",
  ...over,
});

const options = (title: string) =>
  fireEvent.click(screen.getByRole("button", { name: `Options for ${title}` }));
const menuItem = (name: string) =>
  screen.queryByRole("menuitem", { name }) as HTMLButtonElement | null;

describe("historyRowStatus", () => {
  it("says what's left and when, or Watched", () => {
    expect(historyRowStatus(item(), NOW)).toEqual({
      text: "12 min left · 2 h ago",
      progress: 600 / 1320,
    });
    expect(
      historyRowStatus(
        item({ finished: true, updatedAt: NOW - 86_400_000 }),
        NOW,
      ),
    ).toEqual({ text: "Watched · Yesterday", progress: null });
    expect(
      historyRowStatus(item({ duration: null, position: 75 }), NOW),
    ).toEqual({ text: "At 1:15 · 2 h ago", progress: null });
    expect(playLabel(item())).toBe("Resume");
    expect(playLabel(item({ finished: true }))).toBe("Play from the start");
  });
});

describe("HistoryPanel", () => {
  it("asks for the list and shows loading, then an empty state", () => {
    const room = fakeRoom({ history: null });
    const { rerender } = renderUi(<HistoryPanel room={room} />);
    expect(room.cmd.historyList).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading…")).toBeTruthy();
    room.state = { ...room.state, history: [] };
    rerender(<HistoryPanel room={room} />);
    expect(screen.getByText("Nothing watched yet")).toBeTruthy();
  });

  it("lists entries with progress and plays or queues them for everyone", () => {
    const room = fakeRoom({
      history: [
        item(),
        item({
          id: 2,
          kind: "youtube",
          title: "A clip",
          subtitle: null,
          poster: null,
          finished: true,
        }),
      ],
      ...hostState("guest"),
    });
    renderUi(<HistoryPanel room={room} />, { role: "guest" });
    expect(screen.getByText("S02E04 · The Fourth")).toBeTruthy();
    expect(screen.getByText(/Watched ·/)).toBeTruthy();
    expect(screen.getByText("YouTube")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Resume Example Show for everyone" }),
    );
    expect(room.cmd.historyPlay).toHaveBeenCalledWith(1);
    options("A clip");
    fireEvent.click(menuItem("Play from the start")!);
    expect(room.cmd.historyPlay).toHaveBeenLastCalledWith(2);
    options("A clip");
    fireEvent.click(menuItem("Add to queue")!);
    expect(room.cmd.historyQueue).toHaveBeenCalledWith(2);
    // Guests can't remove
    options("A clip");
    expect(menuItem("Remove from history")).toBeNull();
  });

  it("lets room controls remove an entry", () => {
    const room = fakeRoom({ history: [item()], ...hostState("owner") });
    renderUi(<HistoryPanel room={room} />);
    options("Example Show");
    fireEvent.click(menuItem("Remove from history")!);
    expect(room.cmd.historyRemove).toHaveBeenCalledWith(1);
  });

  it("is view only for ghosts", () => {
    const room = fakeRoom({
      history: [item()],
      ghost: true,
      ...hostState("owner"),
    });
    renderUi(<HistoryPanel room={room} />);
    expect(screen.getByText("Example Show")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(room.cmd.historyList).toHaveBeenCalled();
  });
});

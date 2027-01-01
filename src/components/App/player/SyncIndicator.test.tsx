// In sync, catching up, behind or ahead.
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SyncIndicator, describeSyncStatus } from "./SyncIndicator";
import { renderWithPlayerRoom } from "../../../test/playerRoom";

afterEach(cleanup);

describe("describeSyncStatus", () => {
  it("describes every status", () => {
    expect(describeSyncStatus({ kind: "in-sync" })).toMatchObject({
      label: "In sync",
      tone: "success",
    });
    expect(
      describeSyncStatus({ kind: "catching-up", behind: 1.25 }),
    ).toMatchObject({ label: "Catching up · 1.3 s behind", tone: "warning" });
    expect(
      describeSyncStatus({ kind: "catching-up", behind: -0.5 }),
    ).toMatchObject({ short: "0.5 s ahead" });
    expect(describeSyncStatus({ kind: "buffering" })).toMatchObject({
      busy: true,
    });
    expect(describeSyncStatus({ kind: "reconnecting" })).toMatchObject({
      tone: "danger",
    });
  });
});

describe("SyncIndicator", () => {
  const participants = [{ id: "me" }, { id: "bob" }, { id: "eve" }] as any;

  it("renders nothing without media", () => {
    renderWithPlayerRoom((room) => <SyncIndicator room={room} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lists everyone's drift against the leader and resyncs", () => {
    const r = renderWithPlayerRoom((room) => <SyncIndicator room={room} />, {
      state: {
        roomMedia: "https://example.com/a.mp4",
        participants,
        nameMap: { me: "Sam", bob: "Bob" },
        tsMap: { me: 100, bob: 100, eve: 96 },
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Playback sync: In sync" }),
    );
    expect(screen.getByText("Playback sync")).toBeTruthy();
    expect(screen.getByText("(you)")).toBeTruthy();
    // eve has no name
    expect(screen.getByText("Someone")).toBeTruthy();
    expect(screen.getByText("4.0 s behind")).toBeTruthy();
    fireEvent.click(screen.getByText("Resync me to the room"));
    expect(r.player.resync).toHaveBeenCalled();
  });

  it("live streams only say Watching for the others", () => {
    renderWithPlayerRoom((room) => <SyncIndicator room={room} />, {
      state: {
        roomMedia: "https://example.com/live.m3u8",
        isLiveStream: true,
        participants,
        tsMap: { me: 1, bob: 50 },
      },
    });
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getAllByText("Watching")).toHaveLength(2);
  });

  it("mini: the short label, a spinner while buffering and the nudge rate", () => {
    const { unmount } = renderWithPlayerRoom(
      (room) => <SyncIndicator room={room} variant="mini" />,
      {
        state: {
          roomMedia: "https://example.com/a.mp4",
          syncStatus: { kind: "catching-up", behind: 1.5 },
        },
        media: { rate: 1.05 },
      },
    );
    expect(screen.getByText("1.5 s behind")).toBeTruthy();
    expect(screen.getByText("1.05×")).toBeTruthy();
    unmount();
    renderWithPlayerRoom(
      (room) => <SyncIndicator room={room} variant="mini" />,
      {
        state: {
          roomMedia: "https://example.com/a.mp4",
          syncStatus: { kind: "buffering" },
        },
      },
    );
    expect(screen.getByText("Buffering…")).toBeTruthy();
    expect(screen.queryByText(/×$/)).toBeNull();
  });
});

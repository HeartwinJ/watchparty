import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getMeta = vi.fn();
vi.mock("../../api/addons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/addons")>()),
  getMeta: (...a: unknown[]) => getMeta(...a),
}));
const copyInviteLink = vi.fn(async (..._a: unknown[]) => true);
vi.mock("../App/shell/invite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../App/shell/invite")>()),
  copyInviteLink: (...a: unknown[]) => copyInviteLink(...a),
}));

const { RoomsRow } = await import("./RoomsRow");
type HomeRoom = import("../../utils/homeRooms").HomeRoom;

const room = (roomId: string, over: Partial<HomeRoom> = {}): HomeRoom => ({
  roomId,
  name: roomId,
  nowPlaying: null,
  lastPlayed: null,
  poster: null,
  art: null,
  peopleNow: 0,
  people: [],
  lastActive: Date.now(),
  schedule: null,
  hosted: true,
  hostName: null,
  passwordOff: false,
  ...over,
});

const props = {
  onRetry: vi.fn(),
  onDelete: vi.fn(),
  onCreate: vi.fn(),
};
const renderRow = (
  rooms: HomeRoom[],
  status: "idle" | "loading" | "error" | "ready" = "ready",
) =>
  render(
    <MantineProvider env="test">
      <RoomsRow
        rooms={rooms}
        status={status}
        usage={{ count: rooms.length, limit: 3 }}
        {...props}
      />
    </MantineProvider>,
  );

beforeEach(() => {
  getMeta.mockReset();
  vi.stubGlobal("IntersectionObserver", undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RoomsRow", () => {
  it("shows placeholders while loading and a retry when loading fails", () => {
    const { container } = renderRow([], "loading");
    expect(container.querySelectorAll("li[aria-hidden]")).toHaveLength(3);
    cleanup();
    renderRow([], "error");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(props.onRetry).toHaveBeenCalled();
  });

  it("cards: the title's art (falling back to the poster, then the initial), live, scheduled and someone else's", async () => {
    getMeta.mockResolvedValue({ background: "https://img.example.com/bg.jpg" });
    const { container } = renderRow([
      room("live", {
        name: "Movie night",
        peopleNow: 2,
        people: ["Ana", "Bo"],
        nowPlaying: "Heat",
        art: { type: "movie", id: "tt1" },
        poster: "https://img.example.com/p.jpg",
        passwordOff: true,
      }),
      room("soon", {
        schedule: { at: Date.now() + 3600_000, note: "Film club" },
        poster: "https://img.example.com/p2.jpg",
        hostName: "Dee",
        hosted: false,
      }),
      room("theirs", { hostName: "Dee", hosted: false }),
    ]);
    await act(async () => {});
    const imgs = [...container.querySelectorAll("img")].map((i) =>
      i.getAttribute("src"),
    );
    expect(imgs).toEqual([
      "https://img.example.com/bg.jpg",
      "https://img.example.com/p2.jpg",
    ]);
    fireEvent.error(container.querySelectorAll("img")[1]);
    expect(container.querySelectorAll("img")).toHaveLength(1);
    const labels = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("aria-label"));
    expect(labels[0]).toBe("Movie night, Heat, 2 watching");
    expect(labels[1]).toMatch(
      /^soon, Nothing played yet, Film club · .*Hosted by Dee$/,
    );
    expect(labels[2]).toMatch(
      /^theirs, Nothing played yet, Active just now, Hosted by Dee$/,
    );
    expect(screen.getByText("Live")).toBeTruthy();
    expect(screen.getByText("Active just now · Hosted by Dee")).toBeTruthy();
    expect(screen.getByText("3 of 3 rooms")).toBeTruthy();
  });

  it("the menu: open in a new tab, copy the link, delete (hosted only)", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    renderRow([room("calm-fox")]);
    fireEvent.click(
      screen.getByRole("button", { name: "Options for calm-fox" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Open in a new tab" }),
    );
    expect(open).toHaveBeenCalledWith("/watch/calm-fox", "_blank", "noopener");
    fireEvent.click(
      screen.getByRole("button", { name: "Options for calm-fox" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Copy room link" }),
    );
    expect(copyInviteLink).toHaveBeenCalledWith(
      `${window.location.origin}/watch/calm-fox`,
      "Room link copied.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Options for calm-fox" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete room" }),
    );
    expect(props.onDelete).toHaveBeenCalledWith(
      expect.objectContaining({ roomId: "calm-fox" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^New room/ }));
    expect(props.onCreate).toHaveBeenCalled();
    open.mockRestore();
  });
});

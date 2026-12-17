import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...a: unknown[]) => navigate(...a),
}));
let mine: () => Promise<MyRooms>;
vi.mock("../../utils/myRooms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/myRooms")>()),
  fetchMyRooms: () => mine(),
}));

const { RoomSwitcher } = await import("./RoomSwitcher");
const { AuthContext } = await import("../AuthGate/AuthGate");
const { resetRoomList } = await import("../../utils/roomList");

const account = (
  roomId: string,
  over: Partial<AccountRoom> = {},
): AccountRoom => ({
  roomId,
  title: "",
  lastUpdateTime: 1,
  createdAt: 1,
  peopleNow: 0,
  nowPlaying: null,
  passwordEnabled: true,
  notifications: false,
  schedule: null,
  lastPlayed: null,
  poster: null,
  art: null,
  people: [],
  hostName: null,
  ...over,
});

const renderSwitcher = (
  props: { currentRoomId?: string; compact?: boolean } = {},
  authRequired = true,
) =>
  act(async () => {
    render(
      <MantineProvider env="test">
        <AuthContext.Provider
          value={{
            authRequired,
            role: "account",
            user: { id: "u1", username: "sam", platformOwner: false },
            logout: async () => {},
            login: () => {},
            roomAccessLost: () => {},
          }}
        >
          <RoomSwitcher {...props} />
        </AuthContext.Provider>
      </MantineProvider>,
    );
  });

beforeEach(() => {
  resetRoomList();
  navigate.mockClear();
  window.localStorage.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RoomSwitcher", () => {
  it("lists the rooms, live first, marks the current one and goes to another", async () => {
    mine = async () => ({
      hosted: [
        account("brave-otter"),
        account("calm-fox", { title: "Movie night", peopleNow: 2 }),
      ],
      hostedTotal: 2,
      joined: [account("far-owl", { hostName: "Dee", nowPlaying: "Heat" })],
      limit: 3,
    });
    await renderSwitcher({ currentRoomId: "/brave-otter" });
    const button = screen.getByRole("button", {
      name: "Rooms, someone is watching",
    });
    fireEvent.click(button);
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringMatching(/^Movie night.*2$/),
      expect.stringMatching(/^Brave otter.*You're here$/),
      expect.stringMatching(/^Far owlDee's room · Heat$/),
    ]);
    expect(items[1].getAttribute("aria-current")).toBe("page");
    fireEvent.click(items[1]);
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(items[0], { ctrlKey: true });
    expect(navigate).not.toHaveBeenCalled();
    if (!screen.queryAllByRole("menuitem").length) {
      fireEvent.click(button);
    }
    fireEvent.click((await screen.findAllByRole("menuitem"))[0]);
    expect(navigate).toHaveBeenCalledWith("/watch/calm-fox");
  });

  it("no live dot for the room you're in; says when there are none or they can't load", async () => {
    mine = async () => ({
      hosted: [account("brave-otter", { peopleNow: 1 })],
      hostedTotal: 1,
      joined: [],
      limit: 3,
    });
    await renderSwitcher({ currentRoomId: "brave-otter", compact: true });
    expect(screen.getByRole("button", { name: "Rooms" })).toBeTruthy();
    cleanup();
    resetRoomList();
    mine = async () => ({ hosted: [], hostedTotal: 0, joined: [], limit: 3 });
    await renderSwitcher();
    fireEvent.click(screen.getByRole("button", { name: "Rooms" }));
    expect(await screen.findByText("No rooms yet.")).toBeTruthy();
    expect(screen.getByText("Your rooms")).toBeTruthy();
    cleanup();
    resetRoomList();
    mine = async () => {
      throw new Error("down");
    };
    await renderSwitcher({}, true);
    fireEvent.click(screen.getByRole("button", { name: "Rooms" }));
    expect(await screen.findByText("Couldn't load your rooms.")).toBeTruthy();
  });

  it("open mode: this device's recent rooms", async () => {
    mine = async () => {
      throw new Error("down");
    };
    window.localStorage.setItem(
      "wp-recent-rooms",
      JSON.stringify([
        { roomId: "r1", lastTitle: "", roomTitle: "Ours", visitedAt: 1 },
      ]),
    );
    await renderSwitcher({}, false);
    fireEvent.click(screen.getByRole("button", { name: "Rooms" }));
    expect(await screen.findByText("Recent rooms")).toBeTruthy();
    expect(screen.getByText("Ours")).toBeTruthy();
  });
});

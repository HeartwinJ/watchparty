// Home for signed-in accounts: "Your rooms" and "Recently joined" from GET /rooms/mine (the same on every device),
// the room limit, deleting, load errors and refreshing.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...args: unknown[]) => navigate(...args),
}));
const toastMock = vi.fn();
vi.mock("../App/ui/toast", () => ({
  toast: (...a: unknown[]) => toastMock(...a),
}));

type Handler = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;
let handler: Handler;
const apiFetch = vi.fn((url: string, init?: RequestInit) => handler(url, init));
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

const { Home } = await import("./Home");
const { AuthContext } = await import("../AuthGate/AuthGate");
const { RECENT_ROOMS_KEY } = await import("../../utils/recentRooms");
const { fetchMyRooms, roomUsageLabel } = await import("../../utils/myRooms");

const room = (over: Partial<AccountRoom>): AccountRoom => ({
  roomId: "calm-fox",
  title: "",
  lastUpdateTime: Date.now() - 5 * 60_000,
  createdAt: 1,
  peopleNow: 0,
  nowPlaying: null,
  passwordEnabled: true,
  schedule: null,
  notifications: false,
  ...over,
});

let mine: MyRooms;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const defaultHandler: Handler = (url, init) => {
  if (url.startsWith("/history")) return json([]);
  if (url === "/rooms/mine") return json(mine);
  if (url === "/createRoom") return json({ name: "/new-room" });
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  return json({});
};

const renderHome = () =>
  render(
    <MantineProvider env="test">
      <AuthContext.Provider
        value={{
          authRequired: true,
          role: "account",
          user: { id: "u1", username: "sam", platformOwner: false },
          logout: async () => {},
          login: () => {},
          roomAccessLost: () => {},
        }}
      >
        <Home />
      </AuthContext.Provider>
    </MantineProvider>,
  );

const yourRooms = () =>
  screen.getByRole("heading", { name: "Your rooms" }).closest("section")!;
const mineCalls = () =>
  apiFetch.mock.calls.filter(([u]) => u === "/rooms/mine");

beforeEach(() => {
  window.localStorage.clear();
  navigate.mockClear();
  toastMock.mockClear();
  apiFetch.mockClear();
  handler = defaultHandler;
  mine = {
    hosted: [
      room({
        roomId: "brave-otter",
        title: "Movie night",
        peopleNow: 2,
        nowPlaying: "Example Show · S01E02",
      }),
      room({
        roomId: "calm-fox",
        passwordEnabled: false,
        schedule: { at: Date.now() + 3 * 3_600_000 + 60_000, note: "Fri film" },
      }),
    ],
    hostedTotal: 2,
    joined: [room({ roomId: "kind-owl", nowPlaying: "Big Movie" })],
    limit: 3,
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("your rooms", () => {
  it("lists hosted and joined rooms from the server instead of this device's list", async () => {
    window.localStorage.setItem(
      RECENT_ROOMS_KEY,
      JSON.stringify([
        { roomId: "local-only", lastTitle: "", roomTitle: "", visitedAt: 1 },
      ]),
    );
    renderHome();
    expect(await screen.findByText("Movie night")).toBeTruthy();
    expect(screen.queryByText("Recent rooms")).toBeNull();
    // The scheduled time, in this device's timezone
    expect(document.body.textContent).toMatch(/Fri film · .+ · in 3 h 1 min/);
    expect(screen.queryByText("Local only")).toBeNull();

    const hosted = within(yourRooms());
    expect(hosted.getByText("2 of 3 rooms")).toBeTruthy();
    expect(hosted.getByText("Example Show · S01E02")).toBeTruthy();
    expect(hosted.getByTitle("2 watching")).toBeTruthy();
    expect(hosted.getByText("Calm fox")).toBeTruthy();
    expect(hosted.getByText("Nothing playing")).toBeTruthy();
    expect(hosted.getByText("Active 5 min ago")).toBeTruthy();
    expect(hosted.getByLabelText("No room password")).toBeTruthy();
    expect(
      hosted.getByRole("button", { name: "Delete Movie night" }),
    ).toBeTruthy();

    const joined = within(
      screen
        .getByRole("heading", { name: "Recently joined" })
        .closest("section")!,
    );
    expect(joined.getByText("Kind owl")).toBeTruthy();
    expect(joined.getByText("Big Movie")).toBeTruthy();
    expect(joined.queryByRole("button", { name: /Delete/ })).toBeNull();

    const link = hosted.getByText("Movie night").closest("a")!;
    expect(link.getAttribute("href")).toBe("/watch/brave-otter");
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/watch/brave-otter");
  });

  it("explains an empty list and hides Recently joined", async () => {
    mine = { hosted: [], hostedTotal: 0, joined: [], limit: null };
    renderHome();
    expect(
      await screen.findByText(/Rooms you start show up here/),
    ).toBeTruthy();
    expect(screen.getByText("0 rooms")).toBeTruthy();
    expect(screen.queryByText("Recently joined")).toBeNull();
  });

  it("deletes a hosted room and updates the count", async () => {
    renderHome();
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete Movie night" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("Room deleted."),
    );
    expect(
      apiFetch.mock.calls.some(
        ([u, i]) => u === "/rooms/brave-otter" && i?.method === "DELETE",
      ),
    ).toBe(true);
    await waitFor(() => expect(screen.queryByText("Movie night")).toBeNull());
    expect(screen.getByText("1 of 3 rooms")).toBeTruthy();
  });

  it("keeps the room and says why when deleting fails", async () => {
    handler = (url, init) =>
      init?.method === "DELETE"
        ? new Response("", { status: 403 })
        : defaultHandler(url, init);
    renderHome();
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete Calm fox" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Delete room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Only the room's host can delete it.",
        { tone: "danger" },
      ),
    );
    handler = (url, init) =>
      init?.method === "DELETE"
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    fireEvent.click(await screen.findByRole("button", { name: "Delete room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the room. Try again in a moment.",
        { tone: "danger" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(within(yourRooms()).getByText("Calm fox")).toBeTruthy();
  });

  it("offers a retry when the list can't load", async () => {
    let fail = true;
    handler = (url, init) =>
      url === "/rooms/mine" && fail
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    renderHome();
    expect(await screen.findByText(/Couldn't load your rooms/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Movie night")).toBeTruthy();
  });

  it("refreshes when the tab comes back, keeping the list if that fails", async () => {
    renderHome();
    await screen.findByText("Movie night");
    mine = { ...mine, hosted: [room({ roomId: "new-room", title: "Fresh" })] };
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await screen.findByText("Fresh")).toBeTruthy();
    const calls = mineCalls().length;
    handler = (url, init) =>
      url === "/rooms/mine"
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(mineCalls().length).toBe(calls + 1));
    expect(screen.getByText("Fresh")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load your rooms/)).toBeNull();
  });

  it("points to Your rooms when starting another room hits the limit", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    handler = (url, init) =>
      url === "/createRoom"
        ? json({ error: "room_limit", limit: 3 }, 403)
        : defaultHandler(url, init);
    renderHome();
    await screen.findByText("Movie night");
    fireEvent.click(screen.getByRole("button", { name: "Start a room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "You already host 3 rooms, the most you can. Delete one under Your rooms on Home to start another.",
        expect.objectContaining({ id: "wp-create-room" }),
      ),
    );
    expect(scroll).toHaveBeenCalled();
  });
});

describe("myRooms utils", () => {
  it("labels the room limit", () => {
    expect(roomUsageLabel(2, 3)).toBe("2 of 3 rooms");
    expect(roomUsageLabel(1, 1)).toBe("1 of 1 room");
    expect(roomUsageLabel(1, null)).toBe("1 room");
    expect(roomUsageLabel(4, null)).toBe("4 rooms");
  });

  it("tolerates odd responses and throws on errors", async () => {
    handler = () => json({ hosted: [room({})] });
    expect(await fetchMyRooms()).toEqual({
      hosted: [room({ lastUpdateTime: expect.any(Number) })],
      hostedTotal: 1,
      joined: [],
      limit: null,
    });
    handler = () => json(null);
    expect(await fetchMyRooms()).toEqual({
      hosted: [],
      hostedTotal: 0,
      joined: [],
      limit: null,
    });
    handler = () => new Response("", { status: 401 });
    await expect(fetchMyRooms()).rejects.toThrow("rooms/mine 401");
  });
});

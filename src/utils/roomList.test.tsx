import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mine: () => Promise<MyRooms>;
vi.mock("./myRooms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./myRooms")>()),
  fetchMyRooms: () => mine(),
}));

const {
  refreshRoomList,
  removeFromRoomList,
  resetRoomList,
  setMyRooms,
  useRoomList,
} = await import("./roomList");
const { RECENT_ROOMS_KEY } = await import("./recentRooms");

const account = (roomId: string): AccountRoom => ({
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
});
const list = (hosted: string[], joined: string[] = []): MyRooms => ({
  hosted: hosted.map(account),
  hostedTotal: hosted.length,
  joined: joined.map(account),
  limit: 3,
});

const Probe = ({ accounts = true }: { accounts?: boolean }) => {
  const s = useRoomList(accounts);
  return (
    <span data-testid="s">
      {s.status}:{s.rooms.map((r) => r.roomId).join(",")}
    </span>
  );
};
const text = () => screen.getByTestId("s").textContent;

beforeEach(() => {
  resetRoomList();
  window.localStorage.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the shared room list", () => {
  it("loads the account's rooms once for every view, and keeps them when a refresh fails", async () => {
    const fetch = vi.fn(async () => list(["a"], ["b"]));
    mine = fetch;
    await act(async () => {
      render(
        <>
          <Probe />
          <Probe />
        </>,
      );
    });
    expect(screen.getAllByTestId("s")[0].textContent).toBe("ready:a,b");
    expect(fetch).toHaveBeenCalledTimes(1);
    mine = async () => {
      throw new Error("down");
    };
    await act(() => refreshRoomList(true));
    expect(screen.getAllByTestId("s")[0].textContent).toBe("ready:a,b");
  });

  it("a first load that fails is an error", async () => {
    mine = async () => {
      throw new Error("down");
    };
    await act(async () => {
      render(<Probe />);
    });
    expect(text()).toBe("error:");
  });

  it("open mode lists this device's rooms even when the server doesn't answer", async () => {
    window.localStorage.setItem(
      RECENT_ROOMS_KEY,
      JSON.stringify([
        { roomId: "r1", lastTitle: "", roomTitle: "", visitedAt: 1 },
      ]),
    );
    mine = async () => {
      throw new Error("down");
    };
    await act(async () => {
      render(<Probe accounts={false} />);
    });
    expect(text()).toBe("ready:r1");
    act(() => setMyRooms(list(["r1"]), false));
    expect(text()).toBe("ready:r1");
  });

  it("drops a deleted room and takes newer lists", async () => {
    mine = async () => list(["a", "b"], ["c"]);
    await act(async () => {
      render(<Probe />);
    });
    act(() => removeFromRoomList("a"));
    expect(text()).toBe("ready:b,c");
    act(() => removeFromRoomList("c"));
    expect(text()).toBe("ready:b");
    act(() => setMyRooms(list(["x"]), true));
    expect(text()).toBe("ready:x");
  });

  it("refreshes when the tab comes back", async () => {
    const fetch = vi.fn(async () => list(["a"]));
    mine = fetch;
    await act(async () => {
      render(<Probe />);
    });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

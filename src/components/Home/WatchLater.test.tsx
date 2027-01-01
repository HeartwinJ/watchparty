// Home's "Watch later" row (the account's own list): open a title (new room + a one-shot hint for the picker), play a
// saved link, remove, the room limit, "Open in" (a new room or one the account hosts), and the one-shot hint itself.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...args: unknown[]) => navigate(...args),
}));

const toastMock = vi.fn();
vi.mock("../App/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../App/ui/toast")>()),
  toast: (...a: unknown[]) => toastMock(...a),
}));

let items: unknown[] = [];
let openResponse: () => Response = () => new Response("{}");
let deleteStatus = 204;
let hosted: unknown[] | "fail" = [];
let listFails = false;
let addResponse: () => Response = () => new Response("{}");
const calls: { url: string; method: string }[] = [];
const bodies: Record<string, unknown> = {};
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (typeof init?.body === "string") {
      bodies[url] = JSON.parse(init.body);
    }
    if (url === "/rooms/mine") {
      if (hosted === "fail") {
        return new Response(null, { status: 500 });
      }
      return new Response(
        JSON.stringify({ hosted, hostedTotal: hosted.length, joined: [] }),
      );
    }
    if (url === "/watchlist" && method === "POST") {
      return addResponse();
    }
    if (url === "/watchlist") {
      if (listFails) {
        return new Response(null, { status: 500 });
      }
      return new Response(JSON.stringify(items));
    }
    if (method === "DELETE") {
      return new Response(null, { status: deleteStatus });
    }
    if (url.endsWith("/open")) {
      return openResponse();
    }
    return new Response("[]");
  }),
}));

const { WatchLater } = await import("./WatchLater");
const { useWatchLater, resetWatchLater, toggleWatchLater } =
  await import("../../utils/watchLaterList");
const { readOpenHint, clearOpenHint, setOpenHint, OPEN_HINT_MAX_AGE_MS } =
  await import("../App/watchlist/logic");

const film: WatchlistItem = {
  id: "w1",
  kind: "title",
  type: "movie",
  catalogId: "tt1",
  title: "Heat",
  year: 1995,
  poster: null,
  addedAt: 1,
};
const clip: WatchlistItem = {
  ...film,
  id: "w2",
  kind: "link",
  type: null,
  catalogId: null,
  title: "clip.mp4",
  year: null,
};

const Harness = ({ available = true }: { available?: boolean }) => (
  <WatchLater list={useWatchLater(available)} />
);

const renderRow = (available = true) =>
  render(
    <MantineProvider env="test">
      <Harness available={available} />
    </MantineProvider>,
  );

beforeEach(() => {
  items = [film, clip];
  hosted = [];
  listFails = false;
  deleteStatus = 204;
  calls.length = 0;
  for (const k of Object.keys(bodies)) {
    delete bodies[k];
  }
  clearOpenHint();
  resetWatchLater();
});
afterEach(() => {
  cleanup();
  navigate.mockReset();
  toastMock.mockReset();
});

describe("Home: Watch later", () => {
  it("is hidden when empty", async () => {
    items = [];
    renderRow();
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByRole("heading", { name: "Watch later" })).toBeNull();
  });

  it("a title opens a new room and leaves a hint for the picker there", async () => {
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "brave-otter", open: true }));
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Find streams for Heat" }),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/brave-otter"),
    );
    expect(calls).toContainEqual({ url: "/watchlist/w1/open", method: "POST" });
    expect(readOpenHint("brave-otter")).toMatchObject({ id: "w1" });
    expect(readOpenHint("other-room")).toBeNull();
  });

  it("a double click opens one room, and another title can't be opened meanwhile", async () => {
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "brave-otter", open: true }));
    renderRow();
    const heat = await screen.findByRole("button", {
      name: "Find streams for Heat",
    });
    fireEvent.click(heat);
    fireEvent.click(heat);
    fireEvent.click(screen.getByRole("button", { name: "Play clip.mp4" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(calls.filter((c) => c.url.endsWith("/open"))).toEqual([
      { url: "/watchlist/w1/open", method: "POST" },
    ]);
  });

  it("a saved link starts a room playing it, with no hint", async () => {
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "calm-fox", open: false }));
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Play clip.mp4" }),
    );
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/calm-fox"),
    );
    expect(readOpenHint("calm-fox")).toBeNull();
  });

  it("says so at the room limit", async () => {
    openResponse = () =>
      new Response(JSON.stringify({ error: "room_limit", limit: 2 }), {
        status: 403,
      });
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Find streams for Heat" }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.stringMatching(/already host 2 rooms/),
        { tone: "danger" },
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });

  it("removes an item, and puts it back when that fails", async () => {
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Remove Heat from Watch later",
      }),
    );
    await waitFor(() => expect(screen.queryByText("Heat")).toBeNull());
    expect(calls).toContainEqual({ url: "/watchlist/w1", method: "DELETE" });
    deleteStatus = 500;
    fireEvent.click(
      screen.getByRole("button", { name: "Remove clip.mp4 from Watch later" }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("Couldn't remove clip.mp4.", {
        tone: "danger",
      }),
    );
    expect(screen.getByText("clip.mp4")).toBeTruthy();
  });
});

describe("Home: Watch later when things fail", () => {
  it("stays hidden when the list can't load", async () => {
    listFails = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderRow();
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(screen.queryByRole("heading", { name: "Watch later" })).toBeNull();
    warn.mockRestore();
  });

  it("shows the initial when a poster doesn't load", async () => {
    items = [{ ...film, poster: "https://img.example.com/x.jpg" }];
    const { container } = renderRow();
    await screen.findByText("Heat");
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("H")).toBeTruthy();
  });

  it("opens in a new room when the account's rooms can't be listed", async () => {
    hosted = "fail";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "fresh", open: false }));
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Play clip.mp4" }),
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/watch/fresh"));
    expect(screen.queryByRole("dialog")).toBeNull();
    warn.mockRestore();
  });
});

describe("Home: Open in", () => {
  const room = (roomId: string, over: Partial<AccountRoom> = {}) => ({
    roomId,
    title: "",
    lastUpdateTime: 1,
    createdAt: 1,
    peopleNow: 0,
    nowPlaying: null,
    passwordEnabled: true,
    notifications: false,
    schedule: null,
    ...over,
  });

  it("asks where to open it when the account hosts rooms: New room first, then the rooms", async () => {
    hosted = [
      room("busy-room", {
        title: "Movie night",
        peopleNow: 2,
        nowPlaying: "Ronin",
      }),
      room("quiet-fox"),
    ];
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "quiet-fox", open: true }));
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Find streams for Heat" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Open Heat in…" });
    const choices = dialog.querySelectorAll("li button");
    expect([...choices].map((b) => b.textContent)).toEqual([
      expect.stringContaining("New room"),
      expect.stringContaining("Movie night2 watching · Ronin"),
      expect.stringContaining("Quiet foxNothing playing"),
    ]);
    // People are in one of them: it says what choosing it does
    expect(dialog.textContent).toMatch(/starts playing for everyone there/);
    fireEvent.click(choices[2]);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/quiet-fox"),
    );
    expect(bodies["/watchlist/w1/open"]).toEqual({ roomId: "quiet-fox" });
    expect(readOpenHint("quiet-fox")).toMatchObject({ id: "w1" });
  });

  it("New room sends no room; closing the dialog does nothing", async () => {
    hosted = [room("quiet-fox")];
    openResponse = () =>
      new Response(JSON.stringify({ roomId: "fresh", open: false }));
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Play clip.mp4" }),
    );
    await screen.findByRole("dialog");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Play clip.mp4" }));
    fireEvent.click(await screen.findByRole("button", { name: /^New room/ }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/watch/fresh"));
    expect(bodies["/watchlist/w2/open"]).toBeUndefined();
  });

  it("says so when the room can't be used", async () => {
    hosted = [room("gone-room")];
    openResponse = () =>
      new Response(JSON.stringify({ error: "room_not_found" }), {
        status: 404,
      });
    renderRow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Find streams for Heat" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^G/ }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "That room doesn't exist anymore.",
        { tone: "danger" },
      ),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("the one-shot open hint", () => {
  it("is for one room and goes stale", () => {
    setOpenHint("r1", "w1", 1000);
    expect(readOpenHint("r2", 1000)).toBeNull();
    expect(readOpenHint("r1", 1000)).toEqual({
      roomId: "r1",
      id: "w1",
      at: 1000,
    });
    expect(readOpenHint("r1", 1000 + OPEN_HINT_MAX_AGE_MS + 1)).toBeNull();
    // A stale one is dropped
    expect(readOpenHint("r1", 1000)).toBeNull();
    window.sessionStorage.setItem("wp-watchlater-open", "{nope");
    expect(readOpenHint("r1")).toBeNull();
    window.sessionStorage.setItem(
      "wp-watchlater-open",
      JSON.stringify({ roomId: "r1", id: 5, at: Date.now() }),
    );
    expect(readOpenHint("r1")).toBeNull();
  });
});

describe("Home: the Watch later toggle", () => {
  const show = {
    id: "tt9",
    kind: "series" as const,
    name: "Signal Lost",
    year: 2020,
    poster: null,
  };
  const saved: WatchlistItem = {
    ...film,
    id: "w9",
    type: "series",
    catalogId: "tt9",
    title: "Signal Lost",
  };

  const Probe = () => {
    const list = useWatchLater(true);
    return (
      <div>
        <span data-testid="has">{String(list.has("tt9"))}</span>
        <button type="button" onClick={() => list.toggle(show)}>
          toggle
        </button>
        <WatchLater list={list} />
      </div>
    );
  };
  const renderProbe = () =>
    render(
      <MantineProvider env="test">
        <Probe />
      </MantineProvider>,
    );

  it("isn't there for guests: no row and nothing loaded", async () => {
    renderRow(false);
    await act(async () => {});
    expect(calls).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Watch later" })).toBeNull();
  });

  it("saves a title, adds it to the row, then takes it off again", async () => {
    addResponse = () => new Response(JSON.stringify(saved));
    renderProbe();
    await screen.findByText("Heat");
    expect(screen.getByTestId("has").textContent).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    await waitFor(() =>
      expect(screen.getByTestId("has").textContent).toBe("true"),
    );
    expect(bodies["/watchlist"]).toEqual({
      item: {
        type: "series",
        catalogId: "tt9",
        title: "Signal Lost",
        year: 2020,
        poster: null,
      },
    });
    expect(screen.getByText("Signal Lost")).toBeTruthy();
    expect(toastMock).toHaveBeenCalledWith("Saved Signal Lost for later.", {
      id: "wp-watch-later",
    });
    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    await waitFor(() =>
      expect(screen.getByTestId("has").textContent).toBe("false"),
    );
    expect(calls).toContainEqual({ url: "/watchlist/w9", method: "DELETE" });
  });

  it("says so when the list is full or saving fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    addResponse = () =>
      new Response(JSON.stringify({ error: "watchlist_full" }), {
        status: 409,
      });
    renderProbe();
    await screen.findByText("Heat");
    fireEvent.click(screen.getByRole("button", { name: "toggle" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Your Watch later list is full. Remove something first.",
        { tone: "danger", id: "wp-watch-later" },
      ),
    );
    addResponse = () => new Response(null, { status: 500 });
    await toggleWatchLater(show);
    expect(toastMock).toHaveBeenLastCalledWith(
      "Couldn't save Signal Lost. Try again in a moment.",
      { tone: "danger", id: "wp-watch-later" },
    );
    expect(screen.getByTestId("has").textContent).toBe("false");
    warn.mockRestore();
  });
});

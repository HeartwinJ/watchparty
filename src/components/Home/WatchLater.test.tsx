// Home's "Watch later" row (the account's own list): open a title (new room + a one-shot hint for the picker), play a
// saved link, remove, the room limit, and the one-shot hint itself.
import {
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
const calls: { url: string; method: string }[] = [];
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/watchlist") {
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

const renderRow = () =>
  render(
    <MantineProvider env="test">
      <WatchLater />
    </MantineProvider>,
  );

beforeEach(() => {
  items = [film, clip];
  deleteStatus = 204;
  calls.length = 0;
  clearOpenHint();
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

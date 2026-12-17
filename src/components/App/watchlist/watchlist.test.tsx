// Watch later on the room page: the pure helpers, the Queue tab's "Watch later" view (open/play/queue/move/remove,
// ghosts) and opening a saved title in the source picker.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const addons = vi.hoisted(() => ({ configured: true }));
vi.mock("../../../api/addons", async (orig) => ({
  ...(await orig<typeof import("../../../api/addons")>()),
  probeAddonsStatus: async () => addons.configured,
}));

const { QueuePanel } = await import("../shell/QueuePanel");
const { useRoomUi } = await import("../ui/RoomUi");
const { fakeRoom, renderUi } = await import("../../../test/renderRoom");
const logic = await import("./logic");
const { OPEN_TIMEOUT_MS, useWatchLaterSync } = await import("./useWatchLater");

const film: WatchlistItem = {
  id: "w1",
  kind: "title",
  type: "movie",
  catalogId: "tt1",
  title: "Heat",
  year: 1995,
  poster: "https://img.example.com/heat.jpg",
  addedAt: 1,
};
const show: WatchlistItem = {
  ...film,
  id: "w2",
  type: "series",
  catalogId: "tt2",
  title: "The Show",
  year: null,
  poster: null,
};
const clip: WatchlistItem = {
  ...film,
  id: "w3",
  kind: "youtube",
  type: null,
  catalogId: null,
  title: "A clip",
  year: null,
  poster: null,
};

const PickerProbe = () => {
  const ui = useRoomUi();
  return (
    <div data-testid="picker">
      {ui.pickerOpen
        ? `${ui.pickerMode}:${JSON.stringify(ui.pickerTarget)}`
        : "closed"}
    </div>
  );
};

function setup(over: Parameters<typeof fakeRoom>[0] = {}) {
  const room = fakeRoom({
    watchlist: [film, show, clip],
    ...over,
  });
  const view = renderUi(
    <>
      <QueuePanel room={room} />
      <PickerProbe />
    </>,
  );
  fireEvent.click(screen.getByRole("radio", { name: /Watch later/ }));
  return { room, view };
}
const picker = () => screen.getByTestId("picker").textContent!;

beforeEach(() => {
  addons.configured = true;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("watchlist logic", () => {
  it("finds saved titles and converts between titles, cards and picker refs", () => {
    expect(logic.savedItemFor([film, clip], "tt1")).toBe(film);
    expect(logic.savedItemFor([film], null)).toBeUndefined();
    expect(logic.savedItemFor([clip], "tt9")).toBeUndefined();
    expect(
      logic.titleInputFromRef({
        id: "kitsu:1",
        type: "series",
        kind: "anime",
        name: "Anime",
        year: 2000,
        poster: null,
      }),
    ).toEqual({
      type: "anime",
      catalogId: "kitsu:1",
      title: "Anime",
      year: 2000,
      poster: null,
    });
    expect(logic.titleRefFromItem(show)).toEqual({
      id: "tt2",
      type: "series",
      kind: "series",
      name: "The Show",
      year: null,
      poster: null,
    });
    expect(logic.titleRefFromItem(film)?.type).toBe("movie");
    expect(logic.titleRefFromItem(clip)).toBeNull();
    const card: PickCard = {
      id: "tt5",
      source: "catalog",
      type: "movie",
      movie: true,
      name: "Five",
      year: 2005,
      poster: null,
      description: null,
      genres: [],
      rating: null,
      runtime: null,
      note: null,
    };
    expect(logic.titleInputFromCard(card)).toEqual({
      type: "movie",
      catalogId: "tt5",
      title: "Five",
      year: 2005,
      poster: null,
    });
    expect(logic.isCatalogCard({ ...card, source: "watchlist" })).toBe(true);
    expect(
      logic.titleInputFromCard({
        ...card,
        source: "watchlist",
        id: "watch:x",
        type: null,
      }),
    ).toBeNull();
    expect(
      logic.isCatalogCard({ ...card, source: "queue", id: "queue:1" }),
    ).toBe(false);
    expect(logic.itemFacts(film)).toBe("Movie · 1995");
    expect(logic.itemFacts(clip)).toBe("YouTube");
    expect(logic.itemFacts({ ...clip, kind: "link" })).toBe("Link");
  });
});

describe("Queue tab: Watch later", () => {
  it("switches views and lists your saved items", () => {
    const { room } = setup();
    // Opening the view asks for the list again (it may have changed elsewhere)
    expect(room.cmd.watchlist).toHaveBeenCalledWith({ action: "list" });
    expect(screen.getByRole("radio", { name: "Up next" })).toBeTruthy();
    expect(screen.getByText("Watch later · 3")).toBeTruthy();
    const rows = within(
      screen.getByRole("list", { name: "Watch later" }),
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("Movie · 1995");
    expect(rows[1].textContent).toContain("Series");
    expect(rows[2].textContent).toContain("YouTube");
    // Back to Up next
    fireEvent.click(screen.getByRole("radio", { name: "Up next" }));
    expect(screen.getByText("The queue is empty")).toBeTruthy();
  });

  it("shows an empty state and a way to find something", () => {
    setup({ watchlist: [] });
    expect(screen.getByText("Nothing saved for later")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Find something to save" }),
    );
    expect(picker()).toBe("play:null");
  });

  it("links play or go to the queue on the server; moving and removing", () => {
    const { room } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Play A clip" }));
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "play",
      id: "w3",
    });
    fireEvent.click(screen.getByRole("button", { name: "Options for A clip" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to queue" }));
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "queue",
      id: "w3",
    });
    fireEvent.click(screen.getByRole("button", { name: "Options for Heat" }));
    expect(
      (screen.getByRole("menuitem", { name: "Move up" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Move down" }));
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "move",
      id: "w1",
      toIndex: 1,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Options for The Show" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Move up" }));
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "move",
      id: "w2",
      toIndex: 0,
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Options for The Show" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Remove Heat from Watch later" }),
    );
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "remove",
      id: "w2",
    });
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "remove",
      id: "w1",
    });
  });

  it("a saved title asks where it starts, then opens the picker there", async () => {
    const { room, view } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Find streams for The Show" }),
    );
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "open",
      id: "w2",
    });
    expect(picker()).toBe("closed");
    const meta: VideoMeta = {
      source: "aiostreams",
      type: "series",
      id: "tt2:1:3",
      imdbId: "tt2",
      season: 1,
      episode: 3,
      title: "The Show",
      episodeTitle: null,
      poster: null,
      bingeGroup: null,
    };
    room.store.set({ watchlistOpen: { id: "w2", meta, at: 1 } });
    view.rerender(
      <>
        <QueuePanel room={room} />
        <PickerProbe />
      </>,
    );
    await waitFor(() =>
      expect(picker()).toBe(
        `play:${JSON.stringify({ kind: "streams", videoMeta: meta })}`,
      ),
    );
  });

  it("Add to queue on a title opens its title view in queue mode when nothing better is known", async () => {
    const { room, view } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Options for Heat" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to queue" }));
    room.store.set({ watchlistOpen: { id: "w1", meta: null, at: 2 } });
    view.rerender(
      <>
        <QueuePanel room={room} />
        <PickerProbe />
      </>,
    );
    await waitFor(() => expect(picker()).toMatch(/^queue:.*"kind":"title"/));
    expect(picker()).toContain('"id":"tt1"');
  });

  it("opens the title view when the server doesn't answer", async () => {
    vi.useFakeTimers();
    setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Find streams for Heat" }),
    );
    await act(async () => {
      vi.advanceTimersByTime(OPEN_TIMEOUT_MS + 10);
    });
    vi.useRealTimers();
    await waitFor(() => expect(picker()).toMatch(/"kind":"title"/));
  });

  it("without AIOStreams it says so and opens the picker to paste a link", async () => {
    addons.configured = false;
    const { room, view } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Find streams for Heat" }),
    );
    room.store.set({ watchlistOpen: { id: "w1", meta: null, at: 3 } });
    view.rerender(
      <>
        <QueuePanel room={room} />
        <PickerProbe />
      </>,
    );
    await waitFor(() => expect(picker()).toBe("play:null"));
    expect(await screen.findByText(/AIOStreams isn't set up/)).toBeTruthy();
  });

  it("isn't there for guests or ghosts: only Up next", () => {
    const cases: [{ ghost?: boolean }, "guest" | "owner"][] = [
      [{}, "guest"],
      [{ ghost: true }, "owner"],
    ];
    for (const [over, role] of cases) {
      const room = fakeRoom(over);
      renderUi(<QueuePanel room={room} />, { role });
      expect(screen.queryByRole("radio", { name: /Watch later/ })).toBeNull();
      expect(screen.getByText("Up next")).toBeTruthy();
      expect(screen.queryByText("Heat")).toBeNull();
      cleanup();
    }
  });
});

describe("useWatchLaterSync (the room page)", () => {
  const Sync = ({ room }: { room: ReturnType<typeof fakeRoom> }) => {
    useWatchLaterSync(room, "r1");
    return null;
  };

  it("opens the saved title Home sent this room to, once, and refreshes on focus", async () => {
    logic.setOpenHint("r1", "w1");
    const room = fakeRoom({ watchlist: [film], socketConnected: true });
    const view = renderUi(<Sync room={room} />);
    await waitFor(() =>
      expect(room.cmd.watchlist).toHaveBeenCalledWith({
        action: "open",
        id: "w1",
      }),
    );
    expect(logic.readOpenHint("r1")).toBeNull();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(room.cmd.watchlist).toHaveBeenLastCalledWith({ action: "list" });
    view.rerender(<Sync room={room} />);
    expect(
      vi
        .mocked(room.cmd.watchlist)
        .mock.calls.filter(([c]) => c.action === "open"),
    ).toHaveLength(1);
  });

  it("waits for the item, and does nothing for guests", () => {
    logic.setOpenHint("r1", "w1");
    const room = fakeRoom({ watchlist: [], socketConnected: true });
    renderUi(<Sync room={room} />);
    expect(room.cmd.watchlist).not.toHaveBeenCalled();
    expect(logic.readOpenHint("r1")).not.toBeNull();
    cleanup();
    const guest = fakeRoom({ watchlist: [film], socketConnected: true });
    renderUi(<Sync room={guest} />, { role: "guest" });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(guest.cmd.watchlist).not.toHaveBeenCalled();
    logic.clearOpenHint();
  });
});

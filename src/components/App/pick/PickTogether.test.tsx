// The Pick together dialog with a fake room: start, invitation, genres, the deck (buttons, keys, drags, more info),
// waiting, the match reveal's "Play now" paths, the shortlist, and the entry points.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const addons = vi.hoisted(() => ({
  configured: true,
  getMeta: vi.fn(),
}));
vi.mock("../../../api/addons", async (orig) => ({
  ...(await orig<typeof import("../../../api/addons")>()),
  isAddonsConfigured: () => addons.configured,
  probeAddonsStatus: async () => addons.configured,
  getMeta: (...a: unknown[]) => addons.getMeta(...a),
}));

const { PickTogether, PickPill, openPickTogether } =
  await import("./PickTogether");
const { clearPickMetaCache, FLY_MS } = await import("./Deck");
const { useRoomUi } = await import("../ui/RoomUi");
const { fakeRoom, renderUi } = await import("../../../test/renderRoom");
type FakeRoom = ReturnType<typeof fakeRoom>;

const card = (over: Partial<PickCard> = {}): PickCard => ({
  id: "tt1",
  source: "catalog",
  type: "movie",
  movie: true,
  name: "Heat",
  year: 1995,
  poster: "https://img.example.com/heat.jpg",
  description: "Cops and robbers.",
  genres: ["Crime"],
  rating: 8.3,
  runtime: "170 min",
  note: null,
  ...over,
});

const info = (
  people: Partial<PickParticipant>[] = [{ clientId: "me" }],
  over: Partial<PickSessionInfo> = {},
): PickSessionInfo => ({
  id: "s1",
  startedBy: { id: "alex", name: "Alex" },
  types: ["movie", "series"],
  deadline: Date.now() + 5 * 60_000,
  participants: people.map((p) => ({
    clientId: "me",
    swiped: 0,
    done: false,
    choosing: false,
    away: false,
    ...p,
  })),
  poolSize: 5,
  loading: false,
  ...over,
});

const nameMap = { me: "Sam", alex: "Alex" };

/** Shows where the picker was asked to open */
const PickerProbe = () => {
  const ui = useRoomUi();
  return (
    <div data-testid="probe">
      {ui.pickerOpen ? JSON.stringify(ui.pickerTarget) : "closed"}
    </div>
  );
};

function show(room: FakeRoom) {
  return renderUi(
    <>
      <PickTogether room={room} />
      <PickerProbe />
    </>,
  );
}

function open(over: Parameters<typeof fakeRoom>[0]) {
  const room = fakeRoom({ pickOpen: true, nameMap, ...over });
  show(room);
  return room;
}

beforeEach(() => {
  addons.configured = true;
  addons.getMeta.mockReset();
  addons.getMeta.mockResolvedValue({
    description: "The full story of cops and robbers.",
    genres: ["Crime", "Thriller"],
    runtime: null,
    seasons: [
      { season: 1, episodes: [{}, {}] },
      { season: 2, episodes: [{}] },
    ],
  });
  clearPickMetaCache();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("before and around the deck", () => {
  it("starts a session with the chosen types (at least one stays on)", () => {
    const room = open({});
    expect(screen.getByText(/Nobody sees anyone else's answers/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Series" }));
    // The last one can't be turned off
    fireEvent.click(screen.getByRole("checkbox", { name: "Movies" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Anime" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Start and invite everyone" }),
    );
    expect(room.pick.start).toHaveBeenCalledWith(["movie", "anime"]);
  });

  it("invites someone who isn't in it, showing only progress", () => {
    const room = open({
      pick: {
        status: "active",
        ...info([{ clientId: "alex", swiped: 3, done: true }]),
      },
    });
    expect(screen.getByText(/Alex started Pick together/)).toBeTruthy();
    expect(screen.getByText("1 person swiping")).toBeTruthy();
    expect(screen.getByText("Done · 3 cards")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(room.pick.join).toHaveBeenCalled();
  });

  it("picks genres ('anything' clears them) and the types within the session's", () => {
    const room = open({
      pick: { status: "active", ...info([{ choosing: true }]) },
    });
    const anything = screen.getByRole("checkbox", {
      name: "Anything",
    }) as HTMLInputElement;
    expect(anything.checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Comedy" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Horror" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Horror" }));
    expect(anything.checked).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "Movies" }));
    expect(screen.queryByRole("checkbox", { name: "Anime" })).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: "Start swiping" }));
    expect(room.pick.setGenres).toHaveBeenCalledWith(["Comedy"], ["series"]);
    fireEvent.click(anything);
    fireEvent.click(screen.getByRole("button", { name: "Start swiping" }));
    expect(room.pick.setGenres).toHaveBeenLastCalledWith([], ["series"]);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(room.pick.leave).toHaveBeenCalled();
  });

  it("limits genres to 8", () => {
    open({
      pick: {
        status: "active",
        ...info([{ choosing: true }], { types: ["movie"] }),
      },
    });
    for (const g of [
      "Action",
      "Adventure",
      "Animation",
      "Comedy",
      "Crime",
      "Documentary",
      "Drama",
      "Family",
    ]) {
      fireEvent.click(screen.getByRole("checkbox", { name: g }));
    }
    expect(
      (screen.getByRole("checkbox", { name: "Horror" }) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    // One type only: no type chips
    expect(screen.queryByText("Show me")).toBe(null);
  });

  it("waits for cards, then for the others; leave or end any time", () => {
    const room = open({
      pick: {
        status: "active",
        ...info([{}, { clientId: "alex", choosing: true }]),
      },
    });
    expect(screen.getByText("Finding titles…")).toBeTruthy();
    expect(screen.getByText("Picking genres…")).toBeTruthy();
    expect(screen.getByText("Sam (you)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(room.pick.leave).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "End for everyone" }));
    expect(room.pick.end).toHaveBeenCalled();
    cleanup();
    open({
      pick: { status: "active", ...info([{ swiped: 4, done: true }]) },
      pickDeck: { id: "s1", cards: [], done: true },
    });
    expect(screen.getByText("You're through your deck")).toBeTruthy();
    expect(screen.getByLabelText("Time left").textContent).toMatch(
      /^[45]:\d\d$/,
    );
  });

  it("isn't shown to ghosts or while closed", () => {
    open({ ghost: true });
    expect(screen.queryByText("Pick together")).toBe(null);
    cleanup();
    show(fakeRoom({ pickOpen: false }));
    expect(screen.queryByText("Pick together")).toBe(null);
  });
});

describe("the deck", () => {
  const deckRoom = (cards: PickCard[]) =>
    open({
      pick: { status: "active", ...info() },
      pickDeck: { id: "s1", cards, done: false },
    });

  it("votes with the buttons and the arrow keys, after the card flies off", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const room = deckRoom([card(), card({ id: "tt2", name: "Ronin" })]);
    expect(screen.getByTestId("pick-card").getAttribute("aria-label")).toBe(
      "Heat",
    );
    expect(
      within(screen.getByTestId("pick-card")).getByText(
        "1995 · Movie · 170 min · ★ 8.3",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    // A second vote while it flies is ignored
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() =>
      expect(room.pick.swipe).toHaveBeenCalledWith("tt1", "yes"),
    );
    expect(room.pick.swipe).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Seen it" }));
    await waitFor(() =>
      expect(room.pick.swipe).toHaveBeenLastCalledWith("tt1", "seen"),
    );
    const card1 = screen.getByTestId("pick-card");
    fireEvent.keyDown(card1, { key: "ArrowLeft" });
    await waitFor(() =>
      expect(room.pick.swipe).toHaveBeenLastCalledWith("tt1", "no"),
    );
    // Not from a text field, and not with modifiers
    const n = room.pick.swipe.mock.calls.length;
    fireEvent.keyDown(card1, { key: "ArrowRight", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "Enter" });
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    fireEvent.keyDown(outside, { key: "ArrowRight" });
    outside.remove();
    act(() => vi.advanceTimersByTime(FLY_MS * 2));
    expect(room.pick.swipe).toHaveBeenCalledTimes(n);
  });

  it("drags: far enough votes, a short drag snaps back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const room = deckRoom([card()]);
    const el = screen.getByTestId("pick-card");
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 130, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 130, clientY: 100, pointerId: 1 });
    act(() => vi.advanceTimersByTime(FLY_MS * 2));
    expect(room.pick.swipe).not.toHaveBeenCalled();
    // Another pointer doesn't move it
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 400, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(el, { clientX: 300, clientY: 100, pointerId: 1 });
    expect(el.querySelector("[data-vote]")?.textContent).toBe("Yes");
    fireEvent.pointerUp(el, { clientX: 300, clientY: 100, pointerId: 1 });
    await waitFor(() =>
      expect(room.pick.swipe).toHaveBeenCalledWith("tt1", "yes"),
    );
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100, pointerId: 3 });
    fireEvent.pointerCancel(el, { pointerId: 3 });
    fireEvent.pointerMove(el, { clientX: 400, clientY: 100, pointerId: 3 });
    fireEvent.pointerUp(el, { pointerId: 3 });
    // A right-click doesn't start a drag
    fireEvent.pointerDown(el, {
      clientX: 0,
      button: 2,
      pointerId: 4,
      pointerType: "mouse",
    });
    fireEvent.pointerUp(el, { clientX: 400, pointerId: 4 });
    act(() => vi.advanceTimersByTime(FLY_MS * 2));
    expect(room.pick.swipe).toHaveBeenCalledTimes(1);
  });

  it("shows seasons for shows and more info on request", async () => {
    deckRoom([
      card({
        id: "tt9",
        name: "Show",
        type: "series",
        movie: false,
        runtime: null,
        poster: null,
      }),
    ]);
    await screen.findByText("1995 · Series · 2 seasons · 3 episodes · ★ 8.3");
    expect(addons.getMeta).toHaveBeenCalledWith(
      "series",
      "tt9",
      expect.anything(),
    );
    fireEvent.click(screen.getByRole("button", { name: "More info" }));
    expect(
      screen.getByText("The full story of cops and robbers."),
    ).toBeTruthy();
    expect(screen.getByText("Thriller")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Less info" }));
    expect(screen.getByText("Cops and robbers.")).toBeTruthy();
  });

  it("loads a film's info only when asked, and copes with failures", async () => {
    addons.getMeta.mockResolvedValueOnce({
      description: null,
      genres: [],
      runtime: "99 min",
      seasons: [],
    });
    deckRoom([card({ runtime: null }), card({ id: "tt3", name: "Next" })]);
    expect(addons.getMeta).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "More info" }));
    await screen.findByText("1995 · Movie · ★ 8.3 · 99 min");
    cleanup();
    addons.getMeta.mockRejectedValueOnce(new Error("boom"));
    deckRoom([card({ id: "tt4", type: "anime", movie: false, poster: "x" })]);
    await waitFor(() => expect(addons.getMeta).toHaveBeenCalledTimes(2));
    // The poster failed to load: a placeholder
    fireEvent.error(screen.getByTestId("pick-card").querySelector("img")!);
    expect(screen.getByTestId("pick-card").querySelector("img")).toBe(null);
  });

  it("Watch later: the button, ↑ and an upward drag save a catalog title", async () => {
    const room = deckRoom([card()]);
    expect(screen.getByText(/↑ watch later/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Watch later" }));
    await waitFor(() =>
      expect(room.pick.swipe).toHaveBeenLastCalledWith("tt1", "later"),
    );
    fireEvent.keyDown(document.body, { key: "ArrowUp" });
    await waitFor(() => expect(room.pick.swipe).toHaveBeenCalledTimes(2));
    expect(room.pick.swipe).toHaveBeenLastCalledWith("tt1", "later");
    const el = screen.getByTestId("pick-card");
    fireEvent.pointerDown(el, { clientX: 100, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 110, clientY: 120, pointerId: 1 });
    // The card follows upwards and says what it'll do
    expect(el.style.transform).toContain("-180px");
    expect(el.querySelector("[data-vote]")?.textContent).toBe("Watch later");
    fireEvent.pointerUp(el, { clientX: 110, clientY: 120, pointerId: 1 });
    await waitFor(() => expect(room.pick.swipe).toHaveBeenCalledTimes(3));
    expect(room.pick.swipe).toHaveBeenLastCalledWith("tt1", "later");
  });

  it("guests get no Watch later: no button, no ↑, nothing on the match", () => {
    const room = fakeRoom({
      pickOpen: true,
      nameMap,
      pick: { status: "active", ...info() },
      pickDeck: { id: "s1", cards: [card()], done: false },
    });
    renderUi(<PickTogether room={room} />, { role: "guest" });
    expect(screen.queryByRole("button", { name: "Watch later" })).toBe(null);
    expect(screen.queryByText(/watch later/i)).toBe(null);
    fireEvent.keyDown(document.body, { key: "ArrowUp" });
    expect(room.pick.swipe).not.toHaveBeenCalled();
  });

  it("Watch later isn't offered on room items, saved links or titles already saved", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    for (const c of [
      card({ id: "queue:abc", source: "queue", type: null }),
      card({ id: "continue:7", source: "continue" }),
      card({ id: "watch:w1", source: "watchlist", type: null }),
      card({ source: "watchlist", note: "On Watch later" }),
    ]) {
      const room = deckRoom([c]);
      expect(screen.queryByRole("button", { name: "Watch later" })).toBe(null);
      expect(screen.queryByText(/watch later ·/)).toBe(null);
      fireEvent.keyDown(document.body, { key: "ArrowUp" });
      const el = screen.getByTestId("pick-card");
      fireEvent.pointerDown(el, { clientX: 100, clientY: 300, pointerId: 1 });
      fireEvent.pointerMove(el, { clientX: 100, clientY: 100, pointerId: 1 });
      // Doesn't move up, no stamp
      expect(el.style.transform).not.toContain("-200px");
      expect(el.querySelector("[data-vote]")).toBe(null);
      fireEvent.pointerUp(el, { clientX: 100, clientY: 100, pointerId: 1 });
      act(() => vi.advanceTimersByTime(FLY_MS * 2));
      expect(room.pick.swipe).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("room items: no catalog lookups, a note, and no 'more info' without a description", () => {
    deckRoom([
      card({
        id: "queue:abc",
        source: "queue",
        type: null,
        description: null,
        note: "In the queue",
        year: null,
        rating: null,
        runtime: null,
        genres: [],
      }),
    ]);
    expect(screen.getByText("In the queue")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More info" })).toBe(null);
    expect(addons.getMeta).not.toHaveBeenCalled();
  });
});

describe("outcomes", () => {
  const matchedRoom = (
    result: Partial<PickResult>,
    over: Parameters<typeof fakeRoom>[0] = {},
  ) =>
    open({
      pick: {
        status: "matched",
        ...info(),
        result: {
          card: card(),
          via: "match",
          play: { kind: "room" },
          by: null,
          ...result,
        },
        overlap: 72,
      },
      ...over,
    });

  it("reveals a match; a room item plays in the room; keep swiping", () => {
    const room = matchedRoom({});
    expect(screen.getByTestId("pick-match")).toBeTruthy();
    expect(screen.getByText("It's a match")).toBeTruthy();
    expect(screen.getByText("Your tastes overlapped 72%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    expect(room.pick.playInRoom).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep swiping" }));
    expect(room.pick.keepSwiping).toHaveBeenCalled();
  });

  it("a catalog title opens the source picker on its streams (or a search)", async () => {
    const meta: VideoMeta = {
      source: "aiostreams",
      type: "series",
      id: "tt9:2:3",
      imdbId: "tt9",
      season: 2,
      episode: 3,
      title: "Show",
      episodeTitle: "Third",
      poster: null,
      bingeGroup: null,
    };
    const room = matchedRoom({
      via: "shortlist",
      by: { id: "alex", name: "A" },
      play: { kind: "streams", meta, resolving: false },
    });
    expect(screen.getByText("Alex picked from the shortlist")).toBeTruthy();
    expect(screen.getByText("Starts at S02E03 · Third")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep swiping" })).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    expect(room.pick.close).toHaveBeenCalled();
    expect(screen.getByTestId("probe").textContent).toBe(
      JSON.stringify({ kind: "streams", videoMeta: meta }),
    );
    cleanup();
    matchedRoom({ play: { kind: "streams", meta: null, resolving: false } });
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    expect(screen.getByTestId("probe").textContent).toBe(
      JSON.stringify({ kind: "search", query: "Heat" }),
    );
  });

  it("without AIOStreams: a note and 'Paste a link'", async () => {
    addons.configured = false;
    const room = matchedRoom({
      play: { kind: "streams", meta: null, resolving: false },
    });
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    expect(screen.getByRole("status").textContent).toMatch(
      /AIOStreams isn't set up/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Paste a link" }));
    expect(room.pick.close).toHaveBeenCalled();
    expect(screen.getByTestId("probe").textContent).toBe("null");
  });

  it("a matched catalog title can be saved for later (or taken off the list)", () => {
    const room = matchedRoom({
      play: { kind: "streams", meta: null, resolving: false },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save Heat for later" }),
    );
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "add",
      item: {
        type: "movie",
        catalogId: "tt1",
        title: "Heat",
        year: 1995,
        poster: "https://img.example.com/heat.jpg",
      },
    });
    cleanup();
    const saved: WatchlistItem = {
      id: "w1",
      kind: "title",
      type: "movie",
      catalogId: "tt1",
      title: "Heat",
      year: 1995,
      poster: null,
      addedAt: 1,
    };
    const again = matchedRoom(
      { play: { kind: "streams", meta: null, resolving: false } },
      { watchlist: [saved] },
    );
    const on = screen.getByRole("button", {
      name: "Remove Heat from Watch later",
    });
    expect(on.textContent).toContain("On Watch later");
    fireEvent.click(on);
    expect(again.cmd.watchlist).toHaveBeenCalledWith({
      action: "remove",
      id: "w1",
    });
    cleanup();
    // Room items (queue, history, saved links) have nothing to save
    matchedRoom({ card: card({ id: "queue:1", source: "queue", type: null }) });
    expect(screen.queryByRole("button", { name: /for later/ })).toBeNull();
  });

  it("waits while the episode is looked up", () => {
    const room = matchedRoom({
      play: { kind: "streams", meta: null, resolving: true },
    });
    const play = screen.getByRole("button", { name: /Play now/ });
    expect(play.getAttribute("data-loading")).toBe("true");
    fireEvent.click(play);
    expect(room.pick.close).not.toHaveBeenCalled();
  });

  it("lists the shortlist with counts only; anyone picks", () => {
    const room = open({
      pick: {
        status: "shortlist",
        ...info(),
        shortlist: [
          { card: card(), yes: 2, no: 0 },
          { card: card({ id: "tt2", name: "Ronin" }), yes: 1, no: 1 },
        ],
        overlap: null,
      },
    });
    expect(screen.getByTestId("pick-shortlist")).toBeTruthy();
    expect(screen.getByText("2 yes · 0 no")).toBeTruthy();
    expect(screen.queryByText(/overlapped/)).toBe(null);
    fireEvent.click(screen.getByRole("button", { name: "Pick Ronin" }));
    expect(room.pick.choose).toHaveBeenCalledWith("tt2");
    fireEvent.click(
      screen.getByRole("button", { name: "Save Ronin for later" }),
    );
    expect(room.cmd.watchlist).toHaveBeenCalledWith({
      action: "add",
      item: expect.objectContaining({ catalogId: "tt2", title: "Ronin" }),
    });
    fireEvent.click(screen.getByRole("button", { name: "End Pick together" }));
    expect(room.pick.end).toHaveBeenCalled();
    cleanup();
    open({
      pick: { status: "shortlist", ...info(), shortlist: [], overlap: 40 },
    });
    expect(screen.getByText(/Nobody said yes/)).toBeTruthy();
  });
});

describe("entry points", () => {
  it("the menu joins a running session, otherwise opens the dialog", () => {
    const outside = fakeRoom({
      pick: { status: "active", ...info([{ clientId: "alex" }]) },
    });
    openPickTogether(outside);
    expect(outside.pick.join).toHaveBeenCalled();
    const inside = fakeRoom({ pick: { status: "active", ...info() } });
    openPickTogether(inside);
    expect(inside.pick.open).toHaveBeenCalled();
    const none = fakeRoom();
    openPickTogether(none);
    expect(none.pick.open).toHaveBeenCalled();
  });

  it("the top bar pill shows the session's status", () => {
    const room = fakeRoom({
      pick: { status: "active", ...info([{}, { clientId: "alex" }]) },
    });
    const r = renderUi(<PickPill room={room} />);
    fireEvent.click(screen.getByRole("button", { name: /Picking · 2/ }));
    expect(room.pick.open).toHaveBeenCalled();
    r.unmount();
    const states: [PickState, string | null][] = [
      [{ status: "none" }, null],
      [
        {
          status: "matched",
          ...info(),
          result: {
            card: card(),
            via: "match",
            play: { kind: "room" },
            by: null,
          },
          overlap: null,
        },
        "It's a match",
      ],
      [
        { status: "shortlist", ...info(), shortlist: [], overlap: null },
        "Shortlist",
      ],
    ];
    for (const [pick, label] of states) {
      const u = renderUi(<PickPill room={fakeRoom({ pick })} />);
      if (label) {
        expect(screen.getByRole("button").textContent).toBe(label);
      } else {
        expect(screen.queryByRole("button")).toBe(null);
      }
      u.unmount();
    }
    renderUi(<PickPill room={fakeRoom({ ghost: true, pick: states[1][0] })} />);
    expect(screen.queryByRole("button")).toBe(null);
  });

  it("closes from the dialog", async () => {
    const room = open({});
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    });
    expect(room.pick.close).toHaveBeenCalled();
  });
});

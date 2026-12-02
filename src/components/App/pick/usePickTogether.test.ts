// Pick together's client hook: session state and our deck in the store, invitations/outcome toasts, CMD:pick.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createInitialRoomState } from "../roomState";
import { useStore } from "../hooks/useStore";
import type { RoomCommands } from "../socketEvents";

const toast = vi.fn();
vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));

const { usePickTogether } = await import("./usePickTogether");

const card = (id: string): PickCard => ({
  id,
  source: "catalog",
  type: "movie",
  movie: true,
  name: `Title ${id}`,
  year: null,
  poster: null,
  description: null,
  genres: [],
  rating: null,
  runtime: null,
  note: null,
});

const info = (
  participants: string[],
  over: Partial<PickSessionInfo> = {},
): PickSessionInfo => ({
  id: "s1",
  startedBy: { id: "alex", name: "Alex" },
  types: ["movie"],
  deadline: 0,
  participants: participants.map((clientId) => ({
    clientId,
    swiped: 0,
    done: false,
    choosing: false,
    away: false,
  })),
  poolSize: 5,
  loading: false,
  ...over,
});

const active = (people: string[], over?: Partial<PickSessionInfo>) =>
  ({ status: "active", ...info(people, over) }) as PickState;
const matched = (people: string[]) =>
  ({
    status: "matched",
    ...info(people),
    result: {
      card: card("tt1"),
      via: "match",
      play: { kind: "room" },
      by: null,
    },
    overlap: null,
  }) as PickState;
const shortlist = (people: string[]) =>
  ({
    status: "shortlist",
    ...info(people),
    shortlist: [],
    overlap: null,
  }) as PickState;

function setup() {
  const cmd = { pick: vi.fn() } as unknown as RoomCommands & {
    pick: ReturnType<typeof vi.fn>;
  };
  const hook = renderHook(() => {
    const [state, store] = useStore(createInitialRoomState);
    const pick = usePickTogether({ store, cmd, clientId: "me" });
    return { state, store, pick };
  });
  const api = () => hook.result.current.pick;
  const state = () => hook.result.current.state;
  return { cmd, hook, api, state };
}

afterEach(() => {
  cleanup();
  toast.mockClear();
});

describe("usePickTogether", () => {
  it("invites everyone who isn't in it yet, and Join joins and opens the dialog", () => {
    const t = setup();
    act(() => t.api().onState(active(["alex"])));
    expect(t.state().pick.status).toBe("active");
    expect(toast).toHaveBeenCalledWith(
      "Alex started Pick together",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Join" }),
      }),
    );
    act(() => toast.mock.calls[0][1].action.onClick());
    expect(t.cmd.pick).toHaveBeenCalledWith({ action: "join" });
    expect(t.state().pickOpen).toBe(true);
    // Progress updates of the same session don't invite again
    toast.mockClear();
    act(() => t.api().onState(active(["alex", "me"])));
    expect(toast).not.toHaveBeenCalled();
  });

  it("doesn't invite the starter, and never a ghost", () => {
    const t = setup();
    act(() => t.api().start(["movie", "series"]));
    expect(t.cmd.pick).toHaveBeenCalledWith({
      action: "start",
      types: ["movie", "series"],
    });
    expect(t.state().pickOpen).toBe(true);
    act(() => t.api().onState(active(["me"])));
    expect(toast).not.toHaveBeenCalled();

    const g = setup();
    act(() => g.hook.result.current.store.set({ ghost: true }));
    act(() => g.api().onState(active(["alex"])));
    act(() => g.api().onState(matched(["alex"])));
    expect(toast).not.toHaveBeenCalled();
    expect(g.state().pick.status).toBe("matched");
  });

  it("keeps our deck per session and takes swiped cards off at once", () => {
    const t = setup();
    act(() => t.api().onState(active(["me"])));
    act(() =>
      t.api().onDeck({
        id: "s1",
        cards: [card("a"), card("b")],
        replace: false,
        done: false,
      }),
    );
    // Garbage is ignored
    act(() => t.api().onDeck(null as unknown as PickDeck));
    expect(t.state().pickDeck.cards.map((c) => c.id)).toEqual(["a", "b"]);
    act(() => t.api().swipe("a", "yes"));
    expect(t.cmd.pick).toHaveBeenCalledWith({
      action: "swipe",
      id: "a",
      vote: "yes",
    });
    expect(t.state().pickDeck.cards.map((c) => c.id)).toEqual(["b"]);
    // A new session forgets the old cards
    act(() => t.api().onState(active(["me"], { id: "s2" })));
    expect(t.state().pickDeck.cards).toEqual([]);
  });

  it("announces the outcome while the dialog is closed", () => {
    const t = setup();
    act(() => t.api().onState(active(["me", "alex"])));
    act(() => t.api().onState(matched(["me", "alex"])));
    expect(toast).toHaveBeenLastCalledWith(
      "It's a match: Title tt1",
      expect.objectContaining({ tone: "success" }),
    );
    act(() => toast.mock.lastCall![1].action.onClick());
    expect(t.state().pickOpen).toBe(true);
    // Open: the dialog shows it, no toast
    toast.mockClear();
    act(() => t.api().keepSwiping());
    expect(t.cmd.pick).toHaveBeenCalledWith({ action: "continue" });
    act(() => t.api().onState(active(["me", "alex"])));
    act(() => t.api().onState(shortlist(["me", "alex"])));
    expect(toast).not.toHaveBeenCalled();
    act(() => t.api().close());
    act(() => t.api().onState(active(["me", "alex"])));
    act(() => t.api().onState(shortlist(["me", "alex"])));
    expect(toast).toHaveBeenLastCalledWith(
      "No match this time. Pick one from the shortlist.",
      expect.anything(),
    );
    // Not in it: no shortlist toast
    toast.mockClear();
    act(() => t.api().onState(active(["alex"], { id: "s1" })));
    toast.mockClear();
    act(() => t.api().onState(shortlist(["alex"])));
    expect(toast).not.toHaveBeenCalled();
  });

  it("closes when the pick is played, and says who ended it", () => {
    const t = setup();
    act(() => t.api().onState(active(["me"])));
    act(() => t.api().open());
    act(() => t.api().onState({ status: "none", ended: "played", by: null }));
    expect(t.state().pickOpen).toBe(false);
    expect(t.state().pickDeck).toEqual({ id: null, cards: [], done: false });

    act(() => t.api().onState(active(["me"])));
    act(() =>
      t.api().onState({
        status: "none",
        ended: "ended",
        by: { id: "alex", name: "Alex" },
      }),
    );
    expect(toast).toHaveBeenLastCalledWith(
      "Alex ended Pick together.",
      expect.anything(),
    );
    // We ended it ourselves, or weren't in it: quiet
    toast.mockClear();
    act(() => t.api().onState(active(["me"])));
    act(() => t.api().end());
    act(() =>
      t.api().onState({ status: "none", ended: "ended", by: { id: "me" } }),
    );
    act(() => t.api().onState({ status: "none" }));
    expect(toast).not.toHaveBeenCalled();
    expect(t.cmd.pick).toHaveBeenCalledWith({ action: "end" });
  });

  it("sends the other commands", () => {
    const t = setup();
    act(() => t.api().open());
    t.api().setGenres(["Comedy"], ["movie"]);
    t.api().choose("tt1");
    t.api().playInRoom();
    act(() => t.api().leave());
    expect(t.cmd.pick.mock.calls.map((c) => c[0])).toEqual([
      { action: "genres", genres: ["Comedy"], types: ["movie"] },
      { action: "choose", id: "tt1" },
      { action: "play" },
      { action: "leave" },
    ]);
    expect(t.state().pickOpen).toBe(false);
  });
});

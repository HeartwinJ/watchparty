// Home: the top bar (Create room, the menu), the live strip, the hero carousel, Your rooms (open, delete, failures),
// Explore's rows, search (titles and a pasted link), the detail modal and its Watch (a room with the picker on it).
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
let streams = true;
vi.mock("../../api/addons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/addons")>()),
  probeAddonsStatus: async () => streams,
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
const { resetRoomList } = await import("../../utils/roomList");
const { resetWatchLater } = await import("../../utils/watchLaterList");
const { takePendingPicker } = await import("../../utils/pendingPicker");

const logout = vi.fn(async () => {});
/** `open`: open mode (no accounts), where Home lists this device's recent rooms */
const renderHome = ({ platformOwner = false, open = false } = {}) =>
  render(
    <MantineProvider env="test">
      <AuthContext.Provider
        value={{
          authRequired: !open,
          role: "account",
          user: { id: "u1", username: "sam", platformOwner },
          logout,
          login: () => {},
          roomAccessLost: () => {},
        }}
      >
        <Home />
      </AuthContext.Provider>
    </MantineProvider>,
  );

const item = (
  id: string,
  name: string,
  over: Partial<ExploreHeroItem> = {},
): ExploreHeroItem => ({
  id,
  kind: "movie",
  type: "movie",
  name,
  year: 2001,
  poster: null,
  rating: 7.5,
  genres: ["Drama"],
  description: `${name}: a film.`,
  runtime: null,
  background: null,
  logo: null,
  ...over,
});

const explore: ExploreResponse = {
  hero: [item("tt1", "Heat"), item("tt2", "Ronin")],
  rows: [
    {
      id: "popular:movie",
      title: "Popular movies",
      kind: "movie",
      items: [item("tt3", "Collateral"), item("tt4", "Thief")],
      next: null,
    },
    { id: "rated", title: "Top rated", kind: "movie", items: null, next: 0 },
  ],
  personalized: false,
};

const account = (
  roomId: string,
  over: Partial<AccountRoom> = {},
): AccountRoom => ({
  roomId,
  title: "",
  lastUpdateTime: Date.now(),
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

let mine: object = { hosted: [], hostedTotal: 0, joined: [], limit: 3 };

const defaultHandler: Handler = (url, init) => {
  if (url.startsWith("/history")) return new Response("[]");
  if (url === "/watchlist") return new Response("[]");
  if (url === "/rooms/mine") return new Response(JSON.stringify(mine));
  if (url === "/explore") return new Response(JSON.stringify(explore));
  if (url.startsWith("/explore/row/"))
    return new Response(
      JSON.stringify({ items: [item("tt5", "Manhunter")], next: null }),
    );
  if (url === "/createRoom")
    return new Response(JSON.stringify({ name: "/new-room" }));
  if (init?.method === "DELETE") return new Response(null, { status: 204 });
  return new Response("{}");
};

const createCalls = () =>
  apiFetch.mock.calls.filter(([u]) => u === "/createRoom");

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  navigate.mockClear();
  toastMock.mockClear();
  apiFetch.mockClear();
  logout.mockClear();
  handler = defaultHandler;
  streams = true;
  mine = { hosted: [], hostedTotal: 0, joined: [], limit: 3 };
  resetRoomList();
  resetWatchLater();
  // Every lazy row is in view
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the top bar", () => {
  it("has no invite button any more", () => {
    renderHome({ platformOwner: true });
    expect(screen.queryByRole("button", { name: "Invite someone" })).toBeNull();
  });

  it("Create room creates one and goes there", async () => {
    renderHome();
    fireEvent.click(screen.getByRole("button", { name: "Create room" }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/new-room", {
        replace: undefined,
      }),
    );
    expect(JSON.parse(createCalls()[0][1]!.body as string)).toEqual({
      video: "",
    });
  });

  it("a double click makes one room", async () => {
    renderHome();
    const create = screen.getByRole("button", { name: "Create room" });
    fireEvent.click(create);
    fireEvent.click(create);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(createCalls()).toHaveLength(1);
  });

  it("explains the room limit", async () => {
    handler = (url, init) =>
      url === "/createRoom"
        ? new Response(JSON.stringify({ error: "room_limit", limit: 3 }), {
            status: 403,
          })
        : defaultHandler(url, init);
    renderHome();
    fireEvent.click(screen.getByRole("button", { name: "Create room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.stringMatching(/already host 3 rooms/),
        expect.objectContaining({ id: "wp-create-room" }),
      ),
    );
  });

  it("toasts when the server can't create a room, and lets you try again", async () => {
    handler = (url, init) =>
      url === "/createRoom"
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    renderHome();
    fireEvent.click(screen.getByRole("button", { name: "Create room" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't create a room. Try again in a moment.",
        { tone: "danger", id: "wp-create-room" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create room" }));
    await waitFor(() => expect(createCalls()).toHaveLength(2));
  });

  it("the menu logs out", async () => {
    renderHome();
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" }));
    expect(logout).toHaveBeenCalled();
  });
});

describe("the hero and Explore's rows", () => {
  it("shows the picks and the rows, and loads a lazy row", async () => {
    renderHome();
    expect(
      await screen.findByRole("button", { name: "Watch Heat" }),
    ).toBeTruthy();
    expect(screen.getByText("Heat: a film.")).toBeTruthy();
    expect(
      await screen.findByRole("heading", { name: "Popular movies" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Collateral/ })).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: /^Manhunter/ }),
    ).toBeTruthy();
    expect(apiFetch).toHaveBeenCalledWith(
      "/explore/row/rated?skip=0",
      expect.anything(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next pick" }));
    expect(screen.getByRole("button", { name: "Watch Ronin" })).toBeTruthy();
  });

  it("says so when Explore can't load, and tries again", async () => {
    let fail = true;
    handler = (url, init) =>
      url === "/explore" && fail
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    renderHome();
    const alert = await screen.findByText("Couldn't load titles to explore.");
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Popular movies" }),
    ).toBeTruthy();
  });

  it("Watch opens a new room with the source picker on the title", async () => {
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: "Watch Heat" }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/new-room", {
        replace: undefined,
      }),
    );
    expect(takePendingPicker("new-room")).toMatchObject({
      kind: "title",
      title: { id: "tt1", name: "Heat", kind: "movie" },
    });
  });

  it("Watch asks which room when the account hosts some", async () => {
    mine = {
      hosted: [account("quiet-fox")],
      hostedTotal: 1,
      joined: [],
      limit: 3,
    };
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: "Watch Heat" }));
    const dialog = await screen.findByRole("dialog", { name: "Open Heat in…" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Quiet fox/ }));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/watch/quiet-fox"),
    );
    expect(createCalls()).toHaveLength(0);
    expect(takePendingPicker("quiet-fox")).toMatchObject({ kind: "title" });
  });

  it("without streams, Watch says so and offers to paste a link", async () => {
    streams = false;
    renderHome();
    fireEvent.click(await screen.findByRole("button", { name: "Watch Heat" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        expect.stringMatching(/aren't set up here/),
        expect.objectContaining({
          tone: "warning",
          action: expect.objectContaining({ label: "Paste a link" }),
        }),
      ),
    );
    expect(createCalls()).toHaveLength(0);
    // The action focuses the search field
    const { action } = toastMock.mock.calls[0][1] as {
      action: { onClick: () => void };
    };
    act(() => action.onClick());
    expect(document.activeElement?.id).toBe("home-search");
  });

  it("the Watch later toggle saves the pick", async () => {
    const saved: WatchlistItem = {
      id: "w1",
      kind: "title",
      type: "movie",
      catalogId: "tt1",
      title: "Heat",
      year: 2001,
      poster: null,
      addedAt: 1,
    };
    handler = (url, init) =>
      url === "/watchlist" && init?.method === "POST"
        ? new Response(JSON.stringify(saved))
        : defaultHandler(url, init);
    renderHome();
    const toggle = await screen.findByRole("button", {
      name: "Watch later: Heat",
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Watch later: Heat" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    // And it shows up in the Watch later row
    expect(
      screen.getByRole("button", { name: "Find streams for Heat" }),
    ).toBeTruthy();
  });
});

describe("the detail modal", () => {
  const meta = {
    id: "tt9",
    type: "series",
    name: "Signal Lost",
    year: 2020,
    releaseInfo: null,
    poster: null,
    background: null,
    logo: null,
    description: "A show.",
    runtime: "45 min",
    genres: ["Drama"],
    imdbId: "tt9",
    seasons: [
      {
        season: 1,
        episodes: [1, 2].map((e) => ({
          id: `tt9:1:${e}`,
          season: 1,
          episode: e,
          title: `Episode ${e}`,
          released: null,
          thumbnail: null,
        })),
      },
    ],
  };
  const progress: SeriesProgressItem[] = [
    {
      seriesId: "meta:tt9",
      title: "Signal Lost",
      poster: null,
      season: 1,
      episode: 1,
      episodeTitle: "Episode 1",
      position: 2700,
      duration: 2700,
      finished: true,
      updatedAt: 1,
      next: { season: 1, episode: 2, title: "Episode 2" },
    },
  ];

  it("opens from a card with the episodes and watches the next one", async () => {
    explore.rows[0].items!.push(
      item("tt9", "Signal Lost", { kind: "series", type: "series" }),
    );
    handler = (url, init) =>
      url === "/addon/meta/series/tt9"
        ? new Response(JSON.stringify(meta))
        : url === "/history/series"
          ? new Response(JSON.stringify(progress))
          : defaultHandler(url, init);
    renderHome();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Signal Lost/ }),
    );
    const watch = await screen.findByRole("button", { name: /Watch S1 E2/ });
    expect(screen.getByRole("heading", { name: "Episodes" })).toBeTruthy();
    fireEvent.click(watch);
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(takePendingPicker("new-room")).toMatchObject({ kind: "streams" });
    explore.rows[0].items!.pop();
  });
});

describe("search", () => {
  const search = () =>
    screen.getByRole("searchbox", {
      name: "Search movies, shows and anime, or paste a link",
    });

  it("a pasted link offers to watch it in a new room", async () => {
    renderHome();
    fireEvent.change(search(), {
      target: { value: "https://cdn.example.com/live.m3u8" },
    });
    const card = await screen.findByRole("region", { name: "Pasted link" });
    fireEvent.click(within(card).getByRole("button", { name: /Watch/ }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(JSON.parse(createCalls()[0][1]!.body as string)).toEqual({
      video: "https://cdn.example.com/live.m3u8",
    });
  });

  it("at the room limit a pasted link closes the search, so the rooms to delete show", async () => {
    handler = (url, init) =>
      url === "/createRoom"
        ? new Response(JSON.stringify({ error: "room_limit", limit: 3 }), {
            status: 403,
          })
        : defaultHandler(url, init);
    renderHome();
    fireEvent.change(search(), {
      target: { value: "https://cdn.example.com/live.m3u8" },
    });
    const card = await screen.findByRole("region", { name: "Pasted link" });
    fireEvent.click(within(card).getByRole("button", { name: /Watch/ }));
    await waitFor(() => expect(search()).toHaveProperty("value", ""));
    expect(screen.queryByRole("region", { name: "Pasted link" })).toBeNull();
  });

  it("finds titles and hides the rows while searching", async () => {
    handler = (url, init) =>
      url.startsWith("/addon/search")
        ? new Response(
            JSON.stringify({
              movies: [
                {
                  id: "tt7",
                  type: "movie",
                  name: "Heat Wave",
                  year: 1990,
                  poster: null,
                },
              ],
              series: [],
              anime: [],
            }),
          )
        : defaultHandler(url, init);
    renderHome();
    await screen.findByRole("heading", { name: "Popular movies" });
    fireEvent.change(search(), { target: { value: "heat" } });
    expect(
      await screen.findByRole(
        "button",
        { name: /^Heat Wave/ },
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Popular movies" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      screen.getByRole("heading", { name: "Popular movies" }),
    ).toBeTruthy();
  });
});

describe("your rooms", () => {
  const store = (rooms: object[]) =>
    window.localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(rooms));

  it("lists the account's rooms, live ones first, with a live strip", async () => {
    mine = {
      hosted: [
        account("calm-fox"),
        account("brave-otter", {
          title: "Movie night",
          peopleNow: 3,
          nowPlaying: "Heat",
          people: ["Ana", "Bo", "Cy"],
        }),
      ],
      hostedTotal: 2,
      joined: [account("far-owl", { hostName: "Dee" })],
      limit: 3,
    };
    renderHome();
    const strip = await screen.findByRole("link", {
      name: "Join Movie night",
    });
    fireEvent.click(strip);
    expect(navigate).toHaveBeenCalledWith("/watch/brave-otter");
    expect(screen.getByText("2 of 3 rooms")).toBeTruthy();
    const cards = screen
      .getAllByRole("link")
      .map((a) => a.getAttribute("aria-label") ?? "")
      .filter((l) => /, /.test(l));
    expect(cards[0]).toMatch(/^Movie night/);
    expect(cards.join("|")).toMatch(/Hosted by Dee/);
    // Only hosted rooms can be deleted
    fireEvent.click(
      screen.getByRole("button", { name: "Options for Far owl" }),
    );
    await screen.findByRole("menuitem", { name: "Copy room link" });
    expect(screen.queryByRole("menuitem", { name: "Delete room" })).toBeNull();
  });

  it("open mode: lists this device's rooms and opens them client-side (not with modifier keys)", async () => {
    store([
      {
        roomId: "brave-otter",
        lastTitle: "",
        roomTitle: "Movie night",
        visitedAt: Date.now(),
      },
      {
        roomId: "calm-fox",
        lastTitle: "Big Movie",
        roomTitle: "",
        visitedAt: Date.now(),
      },
    ]);
    renderHome({ open: true });
    expect(await screen.findByText("On this device")).toBeTruthy();
    expect(screen.getByText("Last played Big Movie")).toBeTruthy();
    const link = screen.getByRole("link", { name: /^Movie night/ });
    expect(link.getAttribute("href")).toBe("/watch/brave-otter");
    fireEvent.click(link, { ctrlKey: true });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/watch/brave-otter");
  });

  it("deletes a room after confirming; says when only the host can", async () => {
    store([{ roomId: "calm-fox", lastTitle: "", roomTitle: "", visitedAt: 1 }]);
    let status = 403;
    handler = (url, init) =>
      init?.method === "DELETE"
        ? new Response("", { status })
        : defaultHandler(url, init);
    renderHome({ open: true });
    const remove = async () => {
      fireEvent.click(
        await screen.findByRole("button", { name: "Options for Calm fox" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Delete room" }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Delete room" }),
      );
    };
    await remove();
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Only the room's host can delete it.",
        { tone: "danger" },
      ),
    );
    status = 500;
    await remove();
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the room. Try again in a moment.",
        { tone: "danger" },
      ),
    );
    expect(window.localStorage.getItem(RECENT_ROOMS_KEY)).toContain("calm-fox");
    status = 204;
    await remove();
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("Room deleted."),
    );
    expect(window.localStorage.getItem(RECENT_ROOMS_KEY)).not.toContain(
      "calm-fox",
    );
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /^Calm fox/ })).toBeNull(),
    );
  });

  it("New room ends the row and says what the row is for", async () => {
    renderHome();
    expect(
      await screen.findByText("Rooms you start or join show up here"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^New room/ }));
    await waitFor(() => expect(createCalls()).toHaveLength(1));
  });

  it("Cancel keeps the room; a list that can't load can be tried again", async () => {
    let fail = true;
    handler = (url, init) =>
      url === "/rooms/mine" && fail
        ? new Response("", { status: 500 })
        : defaultHandler(url, init);
    renderHome();
    const retry = await screen.findByRole("button", { name: "Try again" });
    fail = false;
    mine = {
      hosted: [account("calm-fox")],
      hostedTotal: 1,
      joined: [],
      limit: 3,
    };
    fireEvent.click(retry);
    fireEvent.click(
      await screen.findByRole("button", { name: "Options for Calm fox" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Delete room" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expect(screen.getByRole("link", { name: /^Calm fox/ })).toBeTruthy();
  });
});

describe("the detail modal from the hero", () => {
  it("More info opens it and Close closes it", async () => {
    renderHome();
    fireEvent.click(
      await screen.findByRole("button", { name: "More info about Heat" }),
    );
    const close = await screen.findByRole("button", { name: "Close" });
    fireEvent.click(close);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull(),
    );
  });
});

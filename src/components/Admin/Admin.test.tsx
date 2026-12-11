// The admin page: who sees it, the AppBar link, the overview, People (invites, reset links, disable, delete), Rooms
// (live first, open / ghost spectate, transfer host with the room limit, delete) and Usage (range/grouping, detail
// drawer with the chart).
import {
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
const copyText = vi.fn(async () => true);
vi.mock("../App/shell/invite", () => ({
  copyText: (...a: unknown[]) => copyText(...(a as [])),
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

const { AdminRoute } = await import("./AdminRoute");
const { Admin } = await import("./Admin");
const { AuthContext } = await import("../AuthGate/AuthGate");
const { AppBar } = await import("../AppBar/AppBar");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const NOW = Date.now();

const USERS = [
  {
    id: "owner",
    username: "boss",
    platformOwner: true,
    disabled: false,
    createdAt: NOW - 1e9,
    roomsHosted: 2,
    lastSeen: NOW - 120_000,
    online: false,
  },
  {
    id: "u1",
    username: "alex",
    platformOwner: false,
    disabled: false,
    createdAt: NOW - 1e8,
    roomsHosted: 3,
    lastSeen: NOW - 120_000,
    online: true,
  },
  {
    id: "u2",
    username: "sam",
    platformOwner: false,
    disabled: true,
    createdAt: NOW - 1e7,
    roomsHosted: 0,
    lastSeen: null,
    online: false,
  },
];
const INVITES = [
  { id: 1, createdAt: NOW, expiresAt: NOW + 1e8, usedAt: null, usedBy: null },
  { id: 2, createdAt: NOW, expiresAt: NOW + 1e8, usedAt: NOW, usedBy: "alex" },
  { id: 3, createdAt: NOW, expiresAt: NOW - 1, usedAt: null, usedBy: null },
  { id: 4, createdAt: NOW, expiresAt: NOW + 1, usedAt: NOW, usedBy: null },
];
const ROOMS = [
  {
    roomId: "busy-room",
    title: "Movie night",
    hostUserId: "owner",
    hostUsername: "boss",
    peopleNow: 2,
    people: ["Alex", null],
    lastUpdateTime: NOW,
    createdAt: NOW - 1e8,
    videosPlayed: 4,
    nowPlaying: { title: "Severance", episode: "S02E04" },
    playing: true,
  },
  {
    roomId: "quiet-room",
    title: "",
    hostUserId: null,
    hostUsername: null,
    peopleNow: 0,
    people: [],
    lastUpdateTime: NOW - 7_200_000,
    createdAt: NOW - 1e8,
    videosPlayed: 0,
    nowPlaying: null,
    playing: false,
  },
];
const ROOM_USAGE = [
  {
    roomId: "busy-room",
    title: "Movie night",
    deleted: false,
    sessions: 5,
    uniqueViewers: 3,
    watchHours: 2.5,
    videosPlayed: 4,
    peakViewers: 3,
    lastActive: NOW,
  },
  {
    roomId: "gone-room",
    title: null,
    deleted: true,
    sessions: 1,
    uniqueViewers: 1,
    watchHours: 0,
    videosPlayed: 0,
    peakViewers: 1,
    lastActive: null,
  },
];
const USER_USAGE = [
  {
    userId: "u1",
    username: "alex",
    deleted: false,
    sessions: 2,
    rooms: 1,
    watchHours: 1,
    videosPlayed: 2,
    lastActive: NOW,
  },
  {
    userId: null,
    username: null,
    deleted: false,
    sessions: 3,
    rooms: 1,
    watchHours: 1.5,
    videosPlayed: 0,
    lastActive: NOW,
  },
  {
    userId: "zz",
    username: null,
    deleted: true,
    sessions: 1,
    rooms: 1,
    watchHours: 0,
    videosPlayed: 0,
    lastActive: NOW,
  },
];
const DETAIL = {
  range: "7d",
  deleted: false,
  days: [
    { day: "2026-12-01", sessions: 1, watchHours: 0, videosPlayed: 0 },
    { day: "2026-12-02", sessions: 4, watchHours: 2.5, videosPlayed: 4 },
  ],
  topTitles: [{ title: "Spring", plays: 3 }],
};

const OVERVIEW = {
  accounts: 3,
  accountsOnline: 1,
  peopleNow: 2,
  rooms: 2,
  liveRooms: 1,
  watchHours7d: 3.5,
  pendingInvites: 1,
  roomLimit: 3,
  ghostSpectate: false,
  dbBytes: 13_000_000,
  lastBackupAt: Date.now() - 5 * 3_600_000,
};

const routes: Record<string, () => Response> = {};
const defaultHandler: Handler = (url, init) => {
  const key = `${init?.method ?? "GET"} ${url}`;
  if (routes[key]) return routes[key]();
  if (key === "GET /admin/overview") return json(OVERVIEW);
  if (key === "GET /admin/users") return json(USERS);
  if (key === "GET /admin/invites") return json(INVITES);
  if (key === "GET /admin/rooms") return json(ROOMS);
  if (key.startsWith("GET /admin/usage?") && url.includes("by=user"))
    return json({ rows: USER_USAGE });
  if (key.startsWith("GET /admin/usage?")) return json({ rows: ROOM_USAGE });
  if (key.startsWith("GET /admin/usage/")) return json(DETAIL);
  return json({});
};

const owner = { id: "owner", username: "boss", platformOwner: true };
const renderWith = (
  ui: React.ReactNode,
  ctx: { user?: typeof owner | null; authRequired?: boolean } = {},
) =>
  render(
    <MantineProvider env="test">
      <AuthContext.Provider
        value={{
          authRequired: ctx.authRequired ?? true,
          role: "account",
          logout: async () => {},
          login: () => {},
          roomAccessLost: () => {},
          user: ctx.user === undefined ? owner : ctx.user,
        }}
      >
        {ui}
      </AuthContext.Provider>
    </MantineProvider>,
  );

const calls = (method: string, prefix: string) =>
  apiFetch.mock.calls.filter(
    ([u, init]) => (init?.method ?? "GET") === method && u.startsWith(prefix),
  );

beforeEach(() => {
  window.history.replaceState(null, "", "/admin");
  for (const k of Object.keys(routes)) delete routes[k];
  handler = defaultHandler;
  apiFetch.mockClear();
  navigate.mockClear();
  toastMock.mockClear();
  copyText.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const openMenu = async (label: string) => {
  fireEvent.click(await screen.findByLabelText(label));
};

describe("AdminRoute", () => {
  it("shows not found to anyone but the platform owner", () => {
    renderWith(<AdminRoute />, { user: null });
    expect(screen.getByText(/not found|doesn't exist/i)).toBeTruthy();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("loads the admin page for the platform owner", async () => {
    renderWith(<AdminRoute />);
    expect(await screen.findByRole("heading", { name: "Admin" })).toBeTruthy();
    expect(document.title).toBe("Admin · WatchParty");
  });
});

describe("AppBar", () => {
  it("shows an Admin link in the bar for the platform owner only", async () => {
    window.history.replaceState(null, "", "/");
    renderWith(<AppBar />);
    const link = screen.getByRole("link", { name: "Admin" });
    expect(link.getAttribute("href")).toBe("/admin");
    expect(link.getAttribute("aria-current")).toBeNull();
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/admin");
    // A modified click is left to the browser (new tab)
    navigate.mockClear();
    fireEvent.click(link, { ctrlKey: true });
    expect(navigate).not.toHaveBeenCalled();
    // Not duplicated in the ⋯ menu
    fireEvent.click(screen.getByLabelText("More options"));
    await screen.findByText("Home");
    expect(screen.queryByRole("menuitem", { name: "Admin" })).toBeNull();
  });

  it("marks the link as the current page on /admin", () => {
    renderWith(<AppBar />);
    expect(
      screen.getByRole("link", { name: "Admin" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("has no Admin link for members and guests", () => {
    renderWith(<AppBar />, {
      user: { id: "u1", username: "alex", platformOwner: false },
    });
    expect(screen.getByText("alex")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
    cleanup();
    renderWith(<AppBar />, { user: null });
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("shows it in open mode, where everyone is the platform owner", () => {
    renderWith(<AppBar />, { authRequired: false });
    expect(screen.getByRole("link", { name: "Admin" })).toBeTruthy();
  });
});

describe("Overview", () => {
  it("shows the headline numbers and opens their sections", async () => {
    renderWith(<Admin />);
    const overview = await screen.findByRole("group", { name: "Overview" });
    expect(await within(overview).findByText("3 h 30 min")).toBeTruthy();
    expect(within(overview).getByText("1 online")).toBeTruthy();
    expect(within(overview).getByText("2 people")).toBeTruthy();
    fireEvent.click(within(overview).getByText("Live now"));
    expect(
      screen.getByRole("tab", { name: "Rooms" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(window.location.hash).toBe("#rooms");
    fireEvent.click(within(overview).getByText("Watched, 7 days"));
    expect(window.location.hash).toBe("#usage");
    fireEvent.click(within(overview).getByText("Invites open"));
    fireEvent.click(within(overview).getByText("Rooms"));
    fireEvent.click(within(overview).getByText("People"));
    expect(window.location.hash).toBe("#people");
  });

  it("shows the database size and the last backup, as a warning after 2 days", async () => {
    renderWith(<Admin />);
    const overview = await screen.findByRole("group", { name: "Overview" });
    expect(await within(overview).findByText("12 MB")).toBeTruthy();
    const fresh = within(overview).getByText("Last backup 5 h ago");
    expect(fresh.className).toMatch(/statHint/);
    // Not a button: there's no section behind it
    expect(fresh.closest("button")).toBeNull();
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, lastBackupAt: Date.now() - 3 * 86_400_000 });
    renderWith(<Admin />);
    const stale = await screen.findByText("Last backup 3 days ago");
    expect(stale.className).toMatch(/statWarn/);
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, lastBackupAt: Date.now() - 1000 });
    renderWith(<Admin />);
    expect(await screen.findByText("Last backup just now")).toBeTruthy();
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, dbBytes: 0, lastBackupAt: null });
    renderWith(<Admin />);
    const none = await screen.findByText("No backups found");
    expect(none.className).toMatch(/statHint/);
    expect(screen.getByText("0 B")).toBeTruthy();
  });

  it("opens the section in the URL's hash, and says little while it loads", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, accountsOnline: 0, peopleNow: 1, liveRooms: 0 });
    window.history.replaceState(null, "", "/admin#usage");
    renderWith(<Admin />);
    expect(
      screen.getByRole("tab", { name: "Usage" }).getAttribute("aria-selected"),
    ).toBe("true");
    const overview = screen.getByRole("group", { name: "Overview" });
    expect(within(overview).getAllByText("–")).toHaveLength(6);
    expect(await within(overview).findByText("1 person")).toBeTruthy();
    expect(within(overview).queryByText(/online/)).toBeNull();
  });

  it("falls back to People for an unknown hash", async () => {
    const { sectionFromHash } = await import("./Admin");
    expect(sectionFromHash("#nope")).toBe("people");
    expect(sectionFromHash("")).toBe("people");
    expect(sectionFromHash("#rooms")).toBe("rooms");
  });
});

describe("People", () => {
  it("lists accounts with their state, rooms hosted and the invites", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("alex")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("Online now")).toBeTruthy();
    expect(screen.getAllByText(/^Not seen yet/)).toHaveLength(1);
    expect(screen.getByText(/^Last seen 2 min ago/)).toBeTruthy();
    // The owner has no limit; alex is at it
    expect(screen.getByText("2 rooms")).toBeTruthy();
    expect(
      screen.getByText("3 of 3 rooms").getAttribute("data-full"),
    ).not.toBeNull();
    expect(screen.getByText("0 of 3 rooms")).toBeTruthy();
    // Owner first, disabled last
    const names = screen
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "")
      .filter((t) => /boss|alex|sam/.test(t));
    expect(names[0]).toMatch(/^.boss/);
    expect(names[names.length - 1]).toMatch(/^.sam/);
    // The platform owner has no actions
    expect(screen.queryByLabelText("Manage boss")).toBeNull();
    // Open invites up top, the rest behind a toggle
    expect(await screen.findByText(/· expires tomorrow$/)).toBeTruthy();
    expect(screen.getAllByText("Revoke")).toHaveLength(1);
    expect(screen.queryByText("Used by alex")).toBeNull();
    fireEvent.click(screen.getByText(/Show used and expired invites/));
    expect(screen.getByText("Used by alex")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByText("Used by a deleted account")).toBeTruthy();
    fireEvent.click(screen.getByText(/Hide used and expired invites/));
    expect(screen.queryByText("Used by alex")).toBeNull();
  });

  it("shows the room count without a limit", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, roomLimit: null });
    renderWith(<Admin />);
    expect(await screen.findByText("3 rooms")).toBeTruthy();
  });

  it("creates an invite, copies it and shows the link", async () => {
    routes["POST /admin/invites"] = () =>
      json({ id: 9, token: "abc", expiresAt: NOW });
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Invite someone"));
    expect(
      await screen.findByDisplayValue(`${window.location.origin}/invite/abc`),
    ).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith(
      `${window.location.origin}/invite/abc`,
      "Link",
    );
    await waitFor(() => expect(calls("GET", "/admin/invites")).toHaveLength(2));
    fireEvent.click(screen.getByText("Done"));
    await waitFor(() =>
      expect(
        screen.queryByDisplayValue(`${window.location.origin}/invite/abc`),
      ).toBeNull(),
    );
  });

  it("says when an invite couldn't be made, and hides invites in open mode", async () => {
    routes["POST /admin/invites"] = () => json({ error: "x" }, 500);
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Invite someone"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't create an invite. Try again.",
        expect.anything(),
      ),
    );
    cleanup();
    renderWith(<Admin />, { authRequired: false });
    expect(await screen.findByText(/Accounts are off/)).toBeTruthy();
    expect(screen.queryByText("Invite someone")).toBeNull();
    expect(screen.queryByText("Waiting to be used")).toBeNull();
  });

  it("revokes an open invite after confirming", async () => {
    routes["DELETE /admin/invites/1"] = () =>
      new Response(null, { status: 204 });
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Revoke"));
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke this invite?",
    });
    fireEvent.click(within(dialog).getByText("Revoke invite"));
    await waitFor(() => expect(calls("GET", "/admin/invites")).toHaveLength(2));
    expect(toastMock).toHaveBeenCalledWith(
      "Invite revoked. Its link no longer works.",
      expect.anything(),
    );
    routes["DELETE /admin/invites/1"] = () => json({}, 500);
    fireEvent.click(screen.getByText("Revoke"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Revoke invite"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't revoke the invite. Try again.",
        expect.anything(),
      ),
    );
  });

  it("makes a password reset link", async () => {
    routes["POST /admin/users/u1/reset"] = () =>
      json({ token: "tok", expiresAt: NOW });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Password reset link"));
    expect(
      await screen.findByDisplayValue(`${window.location.origin}/reset/tok`),
    ).toBeTruthy();
    expect(screen.getByText("Password reset for alex")).toBeTruthy();
    routes["POST /admin/users/u1/reset"] = () => json({}, 500);
    fireEvent.click(screen.getByText("Done"));
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Password reset link"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't make a reset link. Try again.",
        expect.anything(),
      ),
    );
  });

  it("disables and enables accounts", async () => {
    routes["PATCH /admin/users/u1"] = () => json({});
    routes["PATCH /admin/users/u2"] = () => json({}, 500);
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Disable"));
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "Disable alex?" }),
      ).getByRole("button", { name: "Disable" }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex is disabled and was logged out",
        expect.anything(),
      ),
    );
    expect(calls("PATCH", "/admin/users/u1")[0][1]?.body).toBe(
      '{"disabled":true}',
    );
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't enable the account. Try again.",
        expect.anything(),
      ),
    );
    routes["PATCH /admin/users/u2"] = () => json({});
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "sam can log in again",
        expect.anything(),
      ),
    );
    routes["PATCH /admin/users/u1"] = () => json({}, 500);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Disable"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Disable",
      }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't disable the account. Try again.",
        expect.anything(),
      ),
    );
  });

  it("deletes an account after confirming", async () => {
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 2 });
    routes["DELETE /admin/users/u2"] = () => json({ roomsMoved: 0 });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    const dialog = await screen.findByRole("dialog", { name: "Delete alex?" });
    fireEvent.click(within(dialog).getByText("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex deleted. Their 2 rooms are yours now.",
        expect.anything(),
      ),
    );
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("sam deleted", expect.anything()),
    );
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 1 });
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex deleted. Their room is yours now.",
        expect.anything(),
      ),
    );
    routes["DELETE /admin/users/u1"] = () => json({}, 500);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the account. Try again.",
        expect.anything(),
      ),
    );
  });

  it("offers a retry when loading fails", async () => {
    let fail = true;
    routes["GET /admin/users"] = () => (fail ? json({}, 500) : json(USERS));
    renderWith(<Admin />);
    const alert = await screen.findByText("Couldn't load this");
    fail = false;
    fireEvent.click(within(alert.closest("[role=alert]")!).getByText("Retry"));
    expect(await screen.findByText("alex")).toBeTruthy();
  });

  it("says when there are no invites", async () => {
    routes["GET /admin/invites"] = () => json([]);
    renderWith(<Admin />);
    expect(await screen.findByText(/^No invites yet/)).toBeTruthy();
    expect(screen.queryByText(/used and expired/)).toBeNull();
  });

  it("offers a retry when the invites don't load", async () => {
    routes["GET /admin/invites"] = () => json({}, 500);
    renderWith(<Admin />);
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });
});

const showTab = async (name: string) => {
  renderWith(<Admin />);
  fireEvent.click(await screen.findByRole("tab", { name }));
};

describe("Rooms", () => {
  it("lists live rooms first with who's there and what's playing, and opens one", async () => {
    await showTab("Rooms");
    const live = await screen.findByRole("region", { name: "Live now" });
    expect(within(live).getByText("Movie night")).toBeTruthy();
    expect(within(live).getByText("Hosted by boss")).toBeTruthy();
    expect(within(live).getByText("Severance")).toBeTruthy();
    expect(within(live).getByText(/S02E04/)).toBeTruthy();
    expect(within(live).getByLabelText("Playing")).toBeTruthy();
    expect(within(live).getByText("Alex, Someone")).toBeTruthy();
    const rest = screen.getByRole("region", { name: "Other rooms" });
    expect(within(rest).getByText("Quiet room")).toBeTruthy();
    expect(within(rest).getByText(/No host · active 2 h ago/)).toBeTruthy();
    expect(screen.getByText("Everything else")).toBeTruthy();
    // No ghost spectate: plain Open buttons
    expect(screen.queryByText("Watch invisibly")).toBeNull();
    fireEvent.click(within(live).getByText("Open"));
    expect(navigate).toHaveBeenCalledWith("/watch/busy-room");
    await openMenu("Manage Movie night");
    expect(screen.queryByText("Join visibly")).toBeNull();
  });

  it("shows paused rooms, rooms with nothing playing, and when nobody's in", async () => {
    routes["GET /admin/rooms"] = () =>
      json([
        { ...ROOMS[0], playing: false },
        { ...ROOMS[0], roomId: "b", title: "B", nowPlaying: null },
        { ...ROOMS[1], videosPlayed: 1 },
      ]);
    await showTab("Rooms");
    expect(await screen.findByLabelText("Paused")).toBeTruthy();
    expect(screen.getByText("Nothing playing")).toBeTruthy();
    expect(screen.getByText(/1 video played/)).toBeTruthy();
    cleanup();
    routes["GET /admin/rooms"] = () => json([ROOMS[1]]);
    await showTab("Rooms");
    expect(
      await screen.findByText("Nobody is in a room right now."),
    ).toBeTruthy();
    expect(screen.getByText("All rooms")).toBeTruthy();
  });

  it("watches other people's rooms invisibly with ghost spectate, or joins visibly", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, ghostSpectate: true });
    routes["GET /admin/rooms"] = () =>
      json([ROOMS[0], { ...ROOMS[1], hostUserId: "u1", hostUsername: "alex" }]);
    await showTab("Rooms");
    const rest = await screen.findByRole("region", { name: "Other rooms" });
    fireEvent.click(await within(rest).findByText("Watch invisibly"));
    expect(navigate).toHaveBeenCalledWith("/watch/quiet-room");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Join visibly"));
    expect(navigate).toHaveBeenCalledWith("/watch/quiet-room?visible=1");
    // Their own room: no ghost
    const live = screen.getByRole("region", { name: "Live now" });
    expect(within(live).getByText("Open")).toBeTruthy();
  });

  it("finds rooms by name, id or host when there are many", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      ...ROOMS[1],
      roomId: `room-${i}`,
      title: `Room ${i}`,
      hostUsername: i === 3 ? "zed" : "boss",
    }));
    routes["GET /admin/rooms"] = () => json(many);
    await showTab("Rooms");
    const search = await screen.findByLabelText("Find a room");
    fireEvent.change(search, { target: { value: "zed" } });
    expect(screen.getByText("Room 3")).toBeTruthy();
    expect(screen.queryByText("Room 2")).toBeNull();
    fireEvent.change(search, { target: { value: "room-5" } });
    expect(screen.getByText("Room 5")).toBeTruthy();
    fireEvent.change(search, { target: { value: "nothing" } });
    expect(screen.getByText(/No rooms match/)).toBeTruthy();
    fireEvent.change(search, { target: { value: " " } });
    expect(screen.getAllByText(/^Room \d$/)).toHaveLength(8);
  });

  it("says when there are no rooms", async () => {
    routes["GET /admin/rooms"] = () => json([]);
    await showTab("Rooms");
    expect(await screen.findByText("No rooms yet.")).toBeTruthy();
  });

  it("offers a retry when the rooms don't load", async () => {
    routes["GET /admin/rooms"] = () => json({}, 500);
    await showTab("Rooms");
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });

  it("deletes a room after confirming", async () => {
    routes["DELETE /admin/rooms/quiet-room"] = () =>
      new Response(null, { status: 204 });
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Delete room"));
    const dialog = await screen.findByRole("dialog", {
      name: "Delete Quiet room?",
    });
    fireEvent.click(within(dialog).getByText("Delete room"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Quiet room deleted",
        expect.anything(),
      ),
    );
    routes["DELETE /admin/rooms/quiet-room"] = () => json({}, 500);
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Delete room"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete room"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the room. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
  });

  it("transfers the host, going over the room limit only when asked", async () => {
    let limited = true;
    routes["POST /admin/rooms/busy-room/host"] = () =>
      limited ? json({ error: "room_limit", limit: 3 }, 409) : json({});
    await showTab("Rooms");
    await openMenu("Manage Movie night");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog", {
      name: "New host for Movie night",
    });
    const select = within(dialog).getAllByLabelText("Account")[0];
    fireEvent.click(select);
    // Disabled accounts and the current host aren't offered
    expect(screen.queryByText(/^sam ·/)).toBeNull();
    expect(screen.queryByText(/^boss ·/)).toBeNull();
    fireEvent.click(await screen.findByText("alex · 3 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    expect(
      await within(dialog).findByText(/already hosts 3 rooms/),
    ).toBeTruthy();
    limited = false;
    fireEvent.click(within(dialog).getByText("Transfer anyway"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex now hosts Movie night",
        expect.anything(),
      ),
    );
    const bodies = calls("POST", "/admin/rooms/busy-room/host").map(
      ([, init]) => init?.body,
    );
    expect(bodies).toEqual([
      '{"userId":"u1","force":false}',
      '{"userId":"u1","force":true}',
    ]);
  });

  it("reports other transfer failures and can be cancelled", async () => {
    routes["POST /admin/rooms/quiet-room/host"] = () => json({}, 500);
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByLabelText("Account")[0]);
    fireEvent.click(await screen.findByText("boss · 2 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't transfer the host. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByText("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Usage", () => {
  it("shows rooms, then people, per range", async () => {
    await showTab("Usage");
    expect(await screen.findByText("Movie night")).toBeTruthy();
    expect(screen.getByText("Deleted room")).toBeTruthy();
    expect(screen.getAllByText("2 h 30 min").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/3 viewers · up to 3 at once · 4 videos/),
    ).toBeTruthy();
    expect(screen.getByText(/watched across 2 rooms/)).toBeTruthy();
    fireEvent.click(screen.getByText("30 days"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage?range=30d&by=room")).toHaveLength(1),
    );
    fireEvent.click(screen.getByText("Per person"));
    expect(await screen.findByText("Without an account")).toBeTruthy();
    expect(screen.getByText("Deleted account")).toBeTruthy();
    // Picks are only counted for accounts
    expect(screen.getByText(/1 room · picked 2 videos/)).toBeTruthy();
    expect(
      screen.getByText("Without an account").closest("button")!.textContent,
    ).not.toContain("picked");
  });

  it("says when nothing was watched", async () => {
    routes["GET /admin/usage?range=7d&by=room"] = () => json({ rows: [] });
    await showTab("Usage");
    expect(
      await screen.findByText("Nobody watched anything in the last 7 days."),
    ).toBeTruthy();
    routes["GET /admin/usage?range=all&by=room"] = () => json({ rows: [] });
    fireEvent.click(screen.getByText("All time"));
    expect(
      await screen.findByText("Nobody has watched anything yet."),
    ).toBeTruthy();
  });

  it("opens a room's daily chart and top titles", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const drawer = await screen.findByRole("dialog", {
      name: "Movie night · 7 days",
    });
    expect(await within(drawer).findByText("Spring")).toBeTruthy();
    expect(within(drawer).getByText("3×")).toBeTruthy();
    expect(within(drawer).getByText("Max 2 h 30 min")).toBeTruthy();
    expect(within(drawer).getByText("5")).toBeTruthy();
    expect(calls("GET", "/admin/usage/room/busy-room?range=7d")).toHaveLength(
      1,
    );
    // Hovering a day shows its value
    const columns = drawer.querySelectorAll("svg g");
    fireEvent.mouseEnter(columns[1]);
    expect(within(drawer).getByText(/: 2 h 30 min$/)).toBeTruthy();
    fireEvent.mouseEnter(columns[0]);
    expect(within(drawer).getByText(/: 0 min$/)).toBeTruthy();
    // The table for screen readers
    expect(within(drawer).getAllByText("Watch time per day")).toHaveLength(2);
  });

  it("opens a person's detail", async () => {
    routes["GET /admin/usage/user/anonymous?range=7d"] = () =>
      json({ ...DETAIL, topTitles: [] });
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Per person"));
    fireEvent.click(await screen.findByText("Without an account"));
    const drawer = await screen.findByRole("dialog", {
      name: "Without an account · 7 days",
    });
    expect(await within(drawer).findByText("Nothing played.")).toBeTruthy();
    fireEvent.click(screen.getByText("alex"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage/user/u1?range=7d")).not.toHaveLength(0),
    );
  });

  it("opens a deleted room's detail (rows are buttons, so keyboards work too)", async () => {
    await showTab("Usage");
    const row = (await screen.findByText("Deleted room")).closest("button")!;
    expect(row.getAttribute("type")).toBe("button");
    fireEvent.click(row);
    expect(
      await screen.findByRole("dialog", { name: "Deleted room · 7 days" }),
    ).toBeTruthy();
  });

  it("draws an empty chart when nothing was watched", async () => {
    routes["GET /admin/usage/room/busy-room?range=7d"] = () =>
      json({ ...DETAIL, days: [], topTitles: [] });
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("Max 0 min")).toBeTruthy();
  });
});

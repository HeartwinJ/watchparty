// The admin page: who sees it, the AppBar link, the overview, People (invites, reset links, disable, delete), Rooms
// (live first, open / ghost spectate, transfer host with the room limit, delete) and Usage (range/grouping, detail
// drawer with the chart).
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
    maxRooms: null,
    roomLimit: null,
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
    maxRooms: null,
    roomLimit: 3,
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
    maxRooms: 5,
    roomLimit: 5,
    lastSeen: null,
    online: false,
  },
];
const INVITES = [
  {
    id: 1,
    createdAt: NOW,
    expiresAt: NOW + 1e8,
    usedAt: null,
    usedBy: null,
    note: null,
  },
  {
    id: 2,
    createdAt: NOW,
    expiresAt: NOW + 1e8,
    usedAt: NOW,
    usedBy: "alex",
    note: "Alex",
  },
  {
    id: 3,
    createdAt: NOW,
    expiresAt: NOW - 1,
    usedAt: null,
    usedBy: null,
    note: null,
  },
  {
    id: 4,
    createdAt: NOW,
    expiresAt: NOW + 1,
    usedAt: NOW,
    usedBy: null,
    note: null,
  },
  {
    id: 5,
    createdAt: NOW,
    expiresAt: NOW + 3e8,
    usedAt: null,
    usedBy: null,
    note: "Grandma",
  },
];
const ROOMS = [
  {
    roomId: "busy-room",
    title: "Movie night",
    hostUserId: "owner",
    hostUsername: "boss",
    peopleNow: 2,
    people: ["Alex", null],
    members: [
      { clientId: "c1", name: "Alex", account: true, host: true },
      { clientId: "c2", name: null, account: false, host: false },
    ],
    inCall: 2,
    passwordEnabled: true,
    position: 65,
    duration: 3600,
    lastUpdateTime: NOW,
    createdAt: NOW - 1e8,
    videosPlayed: 4,
    nowPlaying: { title: "Severance", episode: "S02E04" },
    playing: true,
    pinned: false,
    expiresAt: NOW + 60 * 86_400_000,
  },
  {
    roomId: "quiet-room",
    title: "",
    hostUserId: null,
    hostUsername: null,
    peopleNow: 0,
    people: [],
    members: [],
    inCall: 0,
    passwordEnabled: null,
    position: null,
    duration: null,
    lastUpdateTime: NOW - 7_200_000,
    createdAt: NOW - 1e8,
    videosPlayed: 0,
    nowPlaying: null,
    playing: false,
    pinned: false,
    expiresAt: NOW + 2 * 86_400_000,
  },
  {
    roomId: "kept-room",
    title: "Archive",
    hostUserId: "u1",
    hostUsername: "alex",
    peopleNow: 0,
    people: [],
    members: [],
    inCall: 0,
    passwordEnabled: null,
    position: null,
    duration: null,
    lastUpdateTime: NOW - 90 * 86_400_000,
    createdAt: NOW - 1e10,
    videosPlayed: 1,
    nowPlaying: null,
    playing: false,
    pinned: true,
    expiresAt: null,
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
  heatmap: Array.from({ length: 7 }, (_, d) =>
    Array.from({ length: 24 }, (_, h) => (d === 4 && h === 21 ? 2 : 0)),
  ),
};

const SUMMARY = {
  ...DETAIL,
  totals: { watchHours: 3.5, sessions: 9, viewers: 4, videosPlayed: 6 },
  previous: { watchHours: 2, sessions: 9, viewers: 5, videosPlayed: 0 },
};

const OVERVIEW = {
  accounts: 3,
  accountsOnline: 1,
  peopleNow: 2,
  rooms: 2,
  liveRooms: 1,
  watchHours7d: 3.5,
  watchHoursPrev7d: 2,
  pendingInvites: 2,
  roomLimit: 3,
  ghostSpectate: false,
  dbBytes: 13_000_000,
  lastBackupAt: Date.now() - 5 * 3_600_000,
  maxIdleDays: 60,
};

const ACTIVITY = {
  events: [
    {
      id: 3,
      at: NOW - 60_000,
      kind: "room.host",
      actor: { id: "owner", username: "boss" },
      roomId: "busy-room",
      target: { id: "u1", username: "alex" },
      ip: "10.0.0.1",
      detail: null,
    },
    {
      id: 2,
      at: NOW - 120_000,
      kind: "login.failed",
      actor: null,
      roomId: null,
      target: null,
      ip: "203.0.113.7",
      detail: null,
    },
  ],
  more: true,
};
const FAILURES = [
  {
    ip: "203.0.113.7",
    failures: 12,
    logins: 10,
    joins: 2,
    lockouts: 1,
    firstAt: NOW - 3_600_000,
    lastAt: NOW - 120_000,
    lockedNow: true,
  },
];
const HEALTH = {
  version: "1.2.3",
  node: "v24.1.0",
  startedAt: NOW - 90_000,
  uptimeSec: 90,
  memory: {
    rssBytes: 120 * 1048576,
    heapUsedBytes: 30 * 1048576,
    limitBytes: 128 * 1048576,
  },
  rooms: { loaded: 2, stored: 9, pinned: 1 },
  database: { sizeBytes: 5 * 1048576, walBytes: 4096 },
  backups: {
    present: true,
    count: 7,
    newestAt: NOW - 3 * 86_400_000,
    newestBytes: 4 * 1048576,
  },
  integrations: [
    {
      id: "accounts",
      label: "Accounts",
      configured: true,
      detail: null,
      testable: false,
    },
    {
      id: "turn",
      label: "TURN relay",
      configured: true,
      detail: null,
      testable: true,
    },
    {
      id: "youtube",
      label: "YouTube search",
      configured: false,
      detail: null,
      testable: false,
    },
  ],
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
  if (key.startsWith("GET /admin/usage/summary")) return json(SUMMARY);
  if (key.startsWith("GET /admin/usage/")) return json(DETAIL);
  if (key.startsWith("GET /admin/activity/failures"))
    return json({ range: "7d", rows: FAILURES });
  if (key.startsWith("GET /admin/activity")) return json(ACTIVITY);
  if (key === "GET /admin/health") return json(HEALTH);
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
    expect(within(overview).getByText("+75 % vs the 7 before")).toBeTruthy();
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
    // It opens the Server section
    fireEvent.click(fresh);
    expect(window.location.hash).toBe("#server");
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

const showTab = async (name: string) => {
  renderWith(<Admin />);
  fireEvent.click(await screen.findByRole("tab", { name }));
};

const bodyOf = (method: string, prefix: string) => {
  const call = calls(method, prefix).at(-1);
  return call?.[1]?.body ? JSON.parse(String(call[1].body)) : undefined;
};

const row = (name: string) => {
  const found = screen
    .getAllByText(name)
    .map((el) => el.closest("[role=row]"))
    .filter(Boolean);
  expect(found).toHaveLength(1);
  return found[0] as HTMLElement;
};

describe("Page", () => {
  it("is one screen tall with its sections as tabs, and shows when it last updated", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("Updated just now")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "People",
      "Rooms",
      "Usage",
      "Activity",
      "Server",
    ]);
  });

  it("switches sections with 1–5, focuses search with / and refreshes with R", async () => {
    renderWith(<Admin />);
    await screen.findByText("alex");
    fireEvent.keyDown(window, { key: "2" });
    expect(
      screen.getByRole("tab", { name: "Rooms" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(window.location.hash).toBe("#rooms");
    fireEvent.keyDown(window, { key: "5" });
    expect(window.location.hash).toBe("#server");
    fireEvent.keyDown(window, { key: "9" });
    expect(window.location.hash).toBe("#server");
    fireEvent.keyDown(window, { key: "1" });
    await screen.findByText("alex");
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Find someone",
    );
    // Typing in a field is left alone
    fireEvent.keyDown(document.activeElement!, { key: "3" });
    expect(window.location.hash).toBe("#people");
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(window.location.hash).toBe("#people");
    const before = calls("GET", "/admin/overview").length;
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(calls("GET", "/admin/overview").length).toBe(before + 1),
    );
    // Live lists follow the refresh too
    const users = calls("GET", "/admin/users").length;
    fireEvent.keyDown(window, { key: "R" });
    await waitFor(() =>
      expect(calls("GET", "/admin/users").length).toBe(users + 1),
    );
    fireEvent.click(screen.getByLabelText("Refresh"));
    await waitFor(() =>
      expect(calls("GET", "/admin/overview").length).toBe(before + 3),
    );
    // / does nothing where there's no search
    fireEvent.keyDown(window, { key: "5" });
    await screen.findByText("1.2.3");
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(document.body);
  });

  it("refreshes every 15 s while visible and when the tab comes back", async () => {
    const intervals: (() => void)[] = [];
    const realSetInterval = window.setInterval;
    vi.spyOn(window, "setInterval").mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      if (ms === 15_000) {
        intervals.push(fn);
      }
      return realSetInterval(() => {}, 1e9);
    }) as typeof window.setInterval);
    renderWith(<Admin />);
    await screen.findByText("alex");
    const count = () => calls("GET", "/admin/overview").length;
    const start = count();
    intervals.forEach((fn) => fn());
    await waitFor(() => expect(count()).toBe(start + 1));
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    intervals.forEach((fn) => fn());
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(count()).toBe(start + 2));
  });

  it("counts up how long ago it updated", async () => {
    const ticks: (() => void)[] = [];
    const realSetInterval = window.setInterval;
    vi.spyOn(window, "setInterval").mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      if (ms === 5000) {
        ticks.push(fn);
      }
      return realSetInterval(() => {}, 1e9);
    }) as typeof window.setInterval);
    const realNow = Date.now();
    renderWith(<Admin />);
    expect(await screen.findByText("Updated just now")).toBeTruthy();
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(realNow + 30_000);
    act(() => ticks.forEach((fn) => fn()));
    expect(screen.getByText(/^Updated \d+ s ago$/)).toBeTruthy();
    clock.mockReturnValue(realNow + 200_000);
    act(() => ticks.forEach((fn) => fn()));
    expect(screen.getByText(/^Updated 3 min ago$/)).toBeTruthy();
    clock.mockRestore();
  });

  it("says when it's still loading", async () => {
    const { isTyping } = await import("./Admin");
    routes["GET /admin/overview"] = () => json({}, 500);
    renderWith(<Admin />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(isTyping(new KeyboardEvent("keydown", { metaKey: true }))).toBe(
      true,
    );
  });
});

describe("People", () => {
  it("lists accounts as a table with their state, rooms and own limits", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("alex")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(within(row("sam")).getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("Online now")).toBeTruthy();
    expect(screen.getByText("Not seen yet")).toBeTruthy();
    expect(within(row("boss")).getByText("2 min ago")).toBeTruthy();
    expect(within(row("boss")).getByText("2 rooms")).toBeTruthy();
    expect(
      within(row("alex")).getByText("3 of 3 rooms").getAttribute("data-full"),
    ).not.toBeNull();
    expect(within(row("sam")).getByText(/0 of 5 rooms/)).toBeTruthy();
    expect(within(row("sam")).getByText("Own limit")).toBeTruthy();
    // Owner first, disabled last
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent ?? "");
    expect(names[0]).toMatch(/boss/);
    expect(names[names.length - 1]).toMatch(/sam/);
    expect(screen.queryByLabelText("Manage boss")).toBeNull();
  });

  it("filters and searches accounts", async () => {
    renderWith(<Admin />);
    await screen.findByText("alex");
    fireEvent.click(screen.getByText("Online"));
    expect(screen.queryByText("sam")).toBeNull();
    expect(screen.getByText("alex")).toBeTruthy();
    fireEvent.click(
      screen.getByText("Disabled", { selector: "label *, label" }),
    );
    expect(screen.queryByText("alex")).toBeNull();
    fireEvent.click(screen.getByText("All"));
    fireEvent.change(screen.getByLabelText("Find someone"), {
      target: { value: "BO" },
    });
    expect(row("boss")).toBeTruthy();
    expect(screen.queryByText("alex")).toBeNull();
    fireEvent.change(screen.getByLabelText("Find someone"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("Nobody matches.")).toBeTruthy();
  });

  it("shows open invites with their notes, and the rest behind a toggle", async () => {
    renderWith(<Admin />);
    const invites = await screen.findByRole("region", { name: "Invites" });
    expect(await within(invites).findByText("For Grandma")).toBeTruthy();
    expect(within(invites).getByText("Invite link")).toBeTruthy();
    expect(within(invites).getByText(/· expires tomorrow$/)).toBeTruthy();
    expect(within(invites).getAllByText("Revoke")).toHaveLength(2);
    expect(within(invites).queryByText("Used by alex")).toBeNull();
    fireEvent.click(within(invites).getByText(/Show used and expired invites/));
    expect(within(invites).getByText("Used by alex")).toBeTruthy();
    expect(within(invites).getByText(/For Alex · Made/)).toBeTruthy();
    expect(within(invites).getByText("Expired")).toBeTruthy();
    expect(within(invites).getByText("Used by a deleted account")).toBeTruthy();
    fireEvent.click(within(invites).getByText(/Hide used and expired invites/));
    expect(within(invites).queryByText("Used by alex")).toBeNull();
  });

  it("creates an invite with a note and expiry, copies it and shows the link", async () => {
    routes["POST /admin/invites"] = () =>
      json({ id: 9, token: "abc", expiresAt: NOW });
    renderWith(<Admin />);
    fireEvent.change(await screen.findByLabelText("Who's it for?"), {
      target: { value: "  Sam " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite someone" }));
    expect(
      await screen.findByDisplayValue(`${window.location.origin}/invite/abc`),
    ).toBeTruthy();
    expect(bodyOf("POST", "/admin/invites")).toEqual({
      note: "Sam",
      expiresInDays: 7,
    });
    expect(screen.getByText(/expires in 7 days/)).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith(
      `${window.location.origin}/invite/abc`,
      "Link",
    );
    await waitFor(() =>
      expect(calls("GET", "/admin/invites").length).toBeGreaterThan(1),
    );
    fireEvent.click(screen.getByText("Done"));
    // Without a note, only the expiry
    fireEvent.click(screen.getByRole("button", { name: "Invite someone" }));
    await waitFor(() =>
      expect(calls("POST", "/admin/invites")).toHaveLength(2),
    );
    expect(bodyOf("POST", "/admin/invites")).toEqual({ expiresInDays: 7 });
  });

  it("says when an invite couldn't be made, and has no invites in open mode", async () => {
    routes["POST /admin/invites"] = () => json({ error: "x" }, 500);
    renderWith(<Admin />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite someone" }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't create an invite. Try again.",
        expect.anything(),
      ),
    );
    cleanup();
    renderWith(<Admin />, { authRequired: false });
    expect(await screen.findByText(/Accounts are off/)).toBeTruthy();
    expect(screen.getByText(/Invites need accounts/)).toBeTruthy();
    expect(screen.queryByText("Invite someone")).toBeNull();
  });

  it("revokes an open invite after confirming", async () => {
    routes["DELETE /admin/invites/1"] = () =>
      new Response(null, { status: 204 });
    renderWith(<Admin />);
    fireEvent.click((await screen.findAllByText("Revoke"))[0]);
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke this invite?",
    });
    fireEvent.click(within(dialog).getByText("Revoke invite"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Invite revoked. Its link no longer works.",
        expect.anything(),
      ),
    );
    expect(calls("DELETE", "/admin/invites/1")).toHaveLength(1);
    // The list is asked for again (the page may refresh it itself meanwhile too)
    expect(calls("GET", "/admin/invites").length).toBeGreaterThan(1);
    routes["DELETE /admin/invites/1"] = () => json({}, 500);
    fireEvent.click(screen.getAllByText("Revoke")[0]);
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

  it("says when there are no open invites, and offers a retry when they don't load", async () => {
    routes["GET /admin/invites"] = () => json([]);
    renderWith(<Admin />);
    expect(await screen.findByText("No open invites.")).toBeTruthy();
    cleanup();
    routes["GET /admin/invites"] = () => json({}, 500);
    renderWith(<Admin />);
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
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

  it("disables after confirming, and enables right away", async () => {
    routes["PATCH /admin/users/u1"] = () => json({});
    routes["PATCH /admin/users/u2"] = () => json({});
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Disable"));
    const dialog = await screen.findByRole("dialog", {
      name: "Disable alex?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ disabled: true }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "alex is disabled and was logged out",
      expect.anything(),
    );
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u2")).toEqual({ disabled: false }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "sam can log in again",
      expect.anything(),
    );
    routes["PATCH /admin/users/u2"] = () => json({}, 500);
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't enable the account. Try again.",
        expect.anything(),
      ),
    );
  });

  it("deletes an account after confirming", async () => {
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 2 });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    const dialog = await screen.findByRole("dialog", { name: "Delete alex?" });
    fireEvent.click(within(dialog).getByText("Delete account"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex deleted. Their 2 rooms are yours now.",
        expect.anything(),
      ),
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
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 0 });
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("alex deleted", expect.anything()),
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
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
  });

  it("logs an account out everywhere after confirming", async () => {
    routes["POST /admin/users/u1/signout"] = () => json({ disconnected: 2 });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Log out everywhere"));
    const dialog = await screen.findByRole("dialog", {
      name: "Log alex out everywhere?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Log out" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex was logged out on every device",
        expect.anything(),
      ),
    );
    routes["POST /admin/users/u1/signout"] = () => json({}, 500);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Log out everywhere"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Log out",
      }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't log them out. Try again.",
        expect.anything(),
      ),
    );
  });

  it("renames an account, checking the name and saying when it's taken", async () => {
    routes["PATCH /admin/users/u1"] = () =>
      json({ error: "username_taken" }, 409);
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Rename"));
    const dialog = await screen.findByRole("dialog", { name: "Rename alex" });
    const input = within(dialog).getByLabelText("Username");
    expect((input as HTMLInputElement).value).toBe("alex");
    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(
      await within(dialog).findByText("3–32 letters, digits, _ . or -"),
    ).toBeTruthy();
    expect(calls("PATCH", "/admin/users/u1")).toHaveLength(0);
    fireEvent.change(input, { target: { value: "sam" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(
      await within(dialog).findByText("Someone already has that name."),
    ).toBeTruthy();
    routes["PATCH /admin/users/u1"] = () => json({}, 500);
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't rename the account. Try again.",
        expect.anything(),
      ),
    );
    routes["PATCH /admin/users/u1"] = () => json({});
    fireEvent.change(input, { target: { value: " alexis " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex is now alexis",
        expect.anything(),
      ),
    );
    expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ username: "alexis" });
    // Opened again, it starts from their name; Cancel closes it
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Rename"));
    const again = await screen.findByRole("dialog", { name: "Rename alex" });
    expect(
      (within(again).getByLabelText("Username") as HTMLInputElement).value,
    ).toBe("alex");
    fireEvent.click(within(again).getByText("Cancel"));
  });

  it("sets an account's own room limit", async () => {
    routes["PATCH /admin/users/u1"] = () => json({});
    routes["PATCH /admin/users/u2"] = () => json({});
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    let dialog = await screen.findByRole("dialog", {
      name: "Room limit for alex",
    });
    expect(within(dialog).getByText(/They host 3 now/)).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Custom"));
    fireEvent.change(within(dialog).getByLabelText("Rooms they can host"), {
      target: { value: "8" },
    });
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ maxRooms: 8 }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Room limit for alex saved",
      expect.anything(),
    );
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for alex" });
    fireEvent.click(within(dialog).getByText("No limit"));
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ maxRooms: 0 }),
    );
    // sam has an own limit: back to the default
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for sam" });
    expect(
      (within(dialog).getByLabelText("Rooms they can host") as HTMLInputElement)
        .value,
    ).toBe("5");
    fireEvent.click(within(dialog).getByText("Default (3)"));
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u2")).toEqual({ maxRooms: null }),
    );
    routes["PATCH /admin/users/u2"] = () => json({}, 500);
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for sam" });
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't change the room limit. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByText("Cancel"));
  });

  it("shows no default limit when there's none", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, roomLimit: null });
    routes["GET /admin/users"] = () =>
      json([{ ...USERS[1], roomLimit: null, maxRooms: 0 }]);
    renderWith(<Admin />);
    expect(await screen.findByText("3 rooms")).toBeTruthy();
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Default (none)")).toBeTruthy();
  });

  it("offers a retry when the accounts don't load", async () => {
    routes["GET /admin/users"] = () => json({}, 500);
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => expect(calls("GET", "/admin/users")).toHaveLength(2));
  });
});

describe("Rooms", () => {
  it("shows live rooms with who's there, the call, the password and how far along", async () => {
    await showTab("Rooms");
    const live = await screen.findByRole("region", { name: "Live now" });
    const card = within(live).getByRole("article", { name: "Movie night" });
    expect(within(card).getByText("Hosted by boss")).toBeTruthy();
    expect(within(card).getByText("Severance")).toBeTruthy();
    expect(within(card).getByText(/S02E04/)).toBeTruthy();
    expect(within(card).getByLabelText("Playing")).toBeTruthy();
    expect(within(card).getByText("1:05 / 1:00:00")).toBeTruthy();
    expect(within(card).getByText("2 in the call")).toBeTruthy();
    expect(within(card).getByText("Alex")).toBeTruthy();
    expect(within(card).getByText("Host")).toBeTruthy();
    expect(within(card).getByText("Someone")).toBeTruthy();
    expect(within(card).getByText("Guest")).toBeTruthy();
    expect(
      (
        within(card).getByLabelText(
          "Room password for Movie night",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(screen.queryByText("Inspect")).toBeNull();
    fireEvent.click(within(card).getByText("Open"));
    expect(navigate).toHaveBeenCalledWith("/watch/busy-room");
  });

  it("turns a live room's password off and on", async () => {
    routes["POST /admin/rooms/busy-room/password"] = () =>
      json({ enabled: false });
    await showTab("Rooms");
    fireEvent.click(
      await screen.findByLabelText("Room password for Movie night"),
    );
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/busy-room/password")).toEqual({
        enabled: false,
      }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Password off for Movie night",
      expect.anything(),
    );
    routes["GET /admin/rooms"] = () =>
      json([{ ...ROOMS[0], passwordEnabled: false }]);
    routes["POST /admin/rooms/busy-room/password"] = () => json({}, 500);
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(
        (
          screen.getByLabelText(
            "Room password for Movie night",
          ) as HTMLInputElement
        ).checked,
      ).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't turn the password on. Try again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/busy-room/password"] = () =>
      json({ enabled: true });
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Password on for Movie night. Guests without an account need it again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/busy-room/password"] = () => json({}, 500);
    routes["GET /admin/rooms"] = () => json(ROOMS);
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(
        (
          screen.getByLabelText(
            "Room password for Movie night",
          ) as HTMLInputElement
        ).checked,
      ).toBe(true),
    );
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't turn the password off. Try again.",
        expect.anything(),
      ),
    );
  });

  it("removes someone from a live room after confirming", async () => {
    routes["POST /admin/rooms/busy-room/kick"] = () =>
      new Response(null, { status: 204 });
    await showTab("Rooms");
    fireEvent.click(
      await screen.findByLabelText("Remove Alex from Movie night"),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Alex?" });
    expect(within(dialog).getByText(/until its password changes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/busy-room/kick")).toEqual({
        clientId: "c1",
      }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Alex left Movie night",
      expect.anything(),
    );
    routes["POST /admin/rooms/busy-room/kick"] = () => json({}, 500);
    fireEvent.click(screen.getByLabelText("Remove them from Movie night"));
    dialog = await screen.findByRole("dialog", { name: "Remove them?" });
    expect(within(dialog).getByText(/from this browser/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't remove them. Try again.",
        expect.anything(),
      ),
    );
  });

  it("shows paused rooms, nothing playing, rooms without positions, and when nobody's in", async () => {
    routes["GET /admin/rooms"] = () =>
      json([
        { ...ROOMS[0], playing: false, duration: null },
        {
          ...ROOMS[0],
          roomId: "b",
          title: "B",
          nowPlaying: null,
          inCall: 0,
          passwordEnabled: null,
          members: [],
          people: ["Pat"],
        },
        { ...ROOMS[0], roomId: "c", title: "C", position: null },
        ROOMS[1],
      ]);
    await showTab("Rooms");
    expect(await screen.findByLabelText("Paused")).toBeTruthy();
    expect(screen.getByText("1:05")).toBeTruthy();
    expect(screen.getByText("Nothing playing")).toBeTruthy();
    // A room whose roster isn't loaded falls back to the names, without actions
    expect(screen.getByText("Pat")).toBeTruthy();
    expect(screen.queryByLabelText("Remove Pat from B")).toBeNull();
    cleanup();
    routes["GET /admin/rooms"] = () => json([ROOMS[1]]);
    await showTab("Rooms");
    expect(
      await screen.findByText("Nobody is in a room right now."),
    ).toBeTruthy();
    cleanup();
    routes["GET /admin/rooms"] = () => json([]);
    await showTab("Rooms");
    expect(await screen.findByText("No rooms yet.")).toBeTruthy();
  });

  it("lists every room with its activity and when it would be cleaned up", async () => {
    await showTab("Rooms");
    const all = await screen.findByRole("region", { name: "All rooms" });
    expect(within(all).getByText("2 people now")).toBeTruthy();
    const quiet = row("Quiet room");
    expect(within(quiet).getByText("No host")).toBeTruthy();
    expect(within(quiet).getByText("2 h ago")).toBeTruthy();
    expect(
      within(quiet).getByText("Deleted in 2 days").getAttribute("data-warn"),
    ).not.toBeNull();
    const kept = row("Archive");
    expect(within(kept).getByText("Kept forever")).toBeTruthy();
    expect(within(kept).getByLabelText("Pinned")).toBeTruthy();
    expect(
      within(row("Movie night")).getByText("Deleted in 60 days"),
    ).toBeTruthy();
  });

  it("finds rooms by name, id or host", async () => {
    await showTab("Rooms");
    const search = await screen.findByLabelText("Find a room");
    fireEvent.change(search, { target: { value: "alex" } });
    const all = screen.getByRole("region", { name: "All rooms" });
    expect(within(all).getByText("Archive")).toBeTruthy();
    expect(within(all).queryByText("Quiet room")).toBeNull();
    fireEvent.change(search, { target: { value: "nothing-like-it" } });
    expect(screen.getByText("No rooms match “nothing-like-it”.")).toBeTruthy();
  });

  it("watches other people's rooms invisibly with ghost spectate, or joins visibly", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, ghostSpectate: true });
    await showTab("Rooms");
    const archive = await waitFor(() => row("Archive"));
    fireEvent.click(await within(archive).findByText("Inspect"));
    expect(navigate).toHaveBeenCalledWith("/watch/kept-room");
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Join visibly"));
    expect(navigate).toHaveBeenCalledWith("/watch/kept-room?visible=1");
    // Their own room: no ghost
    expect(within(row("Movie night")).getByText("Open")).toBeTruthy();
    fireEvent.click(within(row("Quiet room")).getByText("Inspect"));
    expect(navigate).toHaveBeenCalledWith("/watch/quiet-room");
  });

  it("pins and unpins rooms", async () => {
    routes["POST /admin/rooms/quiet-room/pin"] = () => json({ pinned: true });
    routes["POST /admin/rooms/kept-room/pin"] = () => json({}, 500);
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Pin (keep forever)"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Quiet room is kept forever",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/quiet-room/pin")).toEqual({
      pinned: true,
    });
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Unpin"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't unpin the room. Try again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/kept-room/pin"] = () => json({ pinned: false });
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Unpin"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Archive can be deleted for inactivity again",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/quiet-room/pin"] = () => json({}, 500);
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Pin (keep forever)"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't pin the room. Try again.",
        expect.anything(),
      ),
    );
  });

  it("selects rooms and deletes them together after confirming", async () => {
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 2, failed: 0 });
    await showTab("Rooms");
    fireEvent.click(await screen.findByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Movie night"));
    expect(screen.getByText("2 rooms selected")).toBeTruthy();
    fireEvent.click(screen.getByText("Clear"));
    expect(screen.queryByText("2 rooms selected")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select all shown rooms"));
    expect(screen.getByText("3 rooms selected")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Select all shown rooms"));
    expect(screen.queryByText(/selected/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Movie night"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Delete 2 rooms?",
    });
    expect(
      within(dialog).getByText(/1 has people in it right now/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Delete rooms"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "2 rooms deleted",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/delete").roomIds.sort()).toEqual([
      "busy-room",
      "quiet-room",
    ]);
    // Partly failed, then failed
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 1, failed: 1 });
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(
      within(await screen.findByRole("dialog")).queryByText(/right now/),
    ).toBeNull();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByText("Delete rooms"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "1 room deleted, 1 couldn't be",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/delete"] = () => json({}, 500);
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete rooms"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the rooms. Try again.",
        expect.anything(),
      ),
    );
  });

  it("cleans up rooms nobody has been in for a while", async () => {
    routes["GET /admin/rooms"] = () =>
      json([
        ...ROOMS,
        ...Array.from({ length: 9 }, (_, i) => ({
          ...ROOMS[1],
          roomId: `old-${i}`,
          title: `Old ${i}`,
          lastUpdateTime: NOW - 40 * 86_400_000,
        })),
      ]);
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 9, failed: 0 });
    await showTab("Rooms");
    fireEvent.click(await screen.findByText("Clean up…"));
    const dialog = await screen.findByRole("dialog", {
      name: "Clean up idle rooms",
    });
    expect(within(dialog).getByText(/9 rooms would be deleted/)).toBeTruthy();
    expect(within(dialog).getByText("and 1 more")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Nobody has been in them/), {
      target: { value: "50" },
    });
    expect(
      within(dialog).getByText("No rooms have been idle that long."),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Nobody has been in them/), {
      target: { value: "30" },
    });
    fireEvent.click(within(dialog).getByText("Delete 9 rooms"));
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/delete").roomIds).toHaveLength(9),
    );
    // The pinned archive (90 days idle) is never in it
    expect(bodyOf("POST", "/admin/rooms/delete").roomIds).not.toContain(
      "kept-room",
    );
    fireEvent.click(screen.getByText("Clean up…"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Cancel"),
    );
  });

  it("offers a retry when the rooms don't load", async () => {
    routes["GET /admin/rooms"] = () => json({}, 500);
    await showTab("Rooms");
    expect((await screen.findAllByText("Couldn't load this")).length).toBe(2);
  });

  it("deletes a room after confirming", async () => {
    routes["DELETE /admin/rooms/quiet-room"] = () =>
      new Response(null, { status: 204 });
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Delete room"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete/ }));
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
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /Delete/,
      }),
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
    let n = 0;
    routes["POST /admin/rooms/quiet-room/host"] = () =>
      n++ === 0
        ? json({ error: "room_limit", limit: 3 }, 409)
        : json({ hostUserId: "u1" });
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog", {
      name: "New host for Quiet room",
    });
    fireEvent.click(within(dialog).getAllByLabelText("Account")[0]);
    fireEvent.click(await screen.findByText("alex · 3 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    expect(
      await within(dialog).findByText(/already hosts 3 rooms/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Transfer anyway"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex now hosts Quiet room",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/quiet-room/host")).toEqual({
      userId: "u1",
      force: true,
    });
  });

  it("reports other transfer failures and can be cancelled", async () => {
    routes["POST /admin/rooms/quiet-room/host"] = () => json({}, 500);
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByLabelText("Account")[0]);
    fireEvent.click(await screen.findByText("alex · 3 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't transfer the host. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByText("Cancel"));
  });

  it("filters rooms by expiry and pin, and picks idle ones", async () => {
    const { filterRooms, idleRooms, expiryLabel } = await import("./RoomsTab");
    const rooms = ROOMS as unknown as Parameters<typeof filterRooms>[0];
    expect(filterRooms(rooms, "", "pinned", NOW).map((r) => r.roomId)).toEqual([
      "kept-room",
    ]);
    expect(
      filterRooms(rooms, "", "expiring", NOW).map((r) => r.roomId),
    ).toEqual(["quiet-room"]);
    expect(filterRooms(rooms, "QUIET", "all", NOW)).toHaveLength(1);
    expect(idleRooms(rooms, 1, NOW)).toEqual([]);
    expect(
      idleRooms(
        [{ ...rooms[1], lastUpdateTime: NOW - 3 * 86_400_000 }],
        2,
        NOW,
      ),
    ).toHaveLength(1);
    expect(expiryLabel({ ...rooms[1], expiresAt: NOW - 1 }, NOW)).toBe(
      "Deleted at the next sweep",
    );
    expect(expiryLabel({ ...rooms[1], expiresAt: null }, NOW)).toBeNull();
  });
});

describe("Usage", () => {
  it("shows everything first, against the period before", async () => {
    await showTab("Usage");
    const summary = await screen.findByRole("region", {
      name: "Everything · 7 days",
    });
    expect(await within(summary).findByText("+75 %")).toBeTruthy();
    expect(within(summary).getByText("−20 %")).toBeTruthy();
    expect(within(summary).getByText("±0 %")).toBeTruthy();
    expect(within(summary).getByText("new")).toBeTruthy();
    expect(within(summary).getByText("Busiest: Fri 21:00")).toBeTruthy();
    expect(within(summary).getByText("Spring")).toBeTruthy();
    expect(calls("GET", "/admin/usage/summary?range=7d&tz=")).toHaveLength(1);
    fireEvent.click(screen.getByText("30 days"));
    expect(
      await screen.findByRole("region", { name: "Everything · 30 days" }),
    ).toBeTruthy();
    routes[
      "GET /admin/usage/summary?range=all&tz=" + new Date().getTimezoneOffset()
    ] = () => json({ ...SUMMARY, previous: null, topTitles: [] });
    fireEvent.click(screen.getByText("All time"));
    const all = await screen.findByRole("region", {
      name: "Everything · All time",
    });
    await waitFor(() => expect(within(all).queryByText("+75 %")).toBeNull());
    expect(within(all).getByText("Nothing played.")).toBeTruthy();
  });

  it("lists rooms, then people, per range", async () => {
    await showTab("Usage");
    expect(await screen.findByText("Movie night")).toBeTruthy();
    expect(screen.getByText("Deleted room")).toBeTruthy();
    expect(
      screen.getByText(/3 viewers · up to 3 at once · 4 videos/),
    ).toBeTruthy();
    expect(screen.getByText("All rooms")).toBeTruthy();
    fireEvent.click(screen.getByText("30 days"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage?range=30d&by=room")).toHaveLength(1),
    );
    fireEvent.click(screen.getByText("Per person"));
    expect(await screen.findByText("Without an account")).toBeTruthy();
    expect(screen.getByText("Everyone")).toBeTruthy();
    expect(screen.getByText("Deleted account")).toBeTruthy();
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
    routes["GET /admin/usage?range=30d&by=room"] = () => json({ rows: [] });
    fireEvent.click(screen.getByText("30 days"));
    expect(
      await screen.findByText("Nobody watched anything in the last 30 days."),
    ).toBeTruthy();
    routes["GET /admin/usage?range=all&by=room"] = () => json({ rows: [] });
    fireEvent.click(screen.getByText("All time"));
    expect(
      await screen.findByText("Nobody has watched anything yet."),
    ).toBeTruthy();
  });

  it("opens a room's detail beside the list, and goes back to everything", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const detail = await screen.findByRole("region", {
      name: "Movie night · 7 days",
    });
    expect(await within(detail).findByText("Spring")).toBeTruthy();
    expect(within(detail).getAllByText("2 h 30 min").length).toBeGreaterThan(0);
    expect(within(detail).getByText("Busiest: Fri 21:00")).toBeTruthy();
    expect(
      calls("GET", "/admin/usage/room/busy-room?range=7d&tz="),
    ).toHaveLength(1);
    expect(
      screen
        .getByText("Movie night")
        .closest("button")!
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByText("All rooms"));
    expect(
      await screen.findByRole("region", { name: "Everything · 7 days" }),
    ).toBeTruthy();
  });

  it("shows a day's value when hovering its bar, and selects a link on focus", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const detail = await screen.findByRole("region", {
      name: "Movie night · 7 days",
    });
    await within(detail).findByText("Spring");
    const svg = detail.querySelector("svg")!;
    const bar = svg.querySelectorAll("g")[0];
    fireEvent.mouseEnter(bar);
    expect(within(detail).getByText(/: \d/)).toBeTruthy();
    fireEvent.mouseLeave(svg);
    expect(within(detail).getByText(/^Max /)).toBeTruthy();
  });

  it("opens a person's detail and a deleted room's", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Deleted room"));
    expect(
      await screen.findByRole("region", { name: "Deleted room · 7 days" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Per person"));
    fireEvent.click(await screen.findByText("Without an account"));
    await screen.findByRole("region", { name: "Without an account · 7 days" });
    expect(
      calls("GET", "/admin/usage/user/anonymous?range=7d&tz="),
    ).toHaveLength(1);
  });

  it("draws empty charts when nothing was watched, and retries a failed detail", async () => {
    routes[
      `GET /admin/usage/room/busy-room?range=7d&tz=${new Date().getTimezoneOffset()}`
    ] = () =>
      json({
        ...DETAIL,
        days: DETAIL.days.map((d) => ({ ...d, watchHours: 0 })),
        heatmap: DETAIL.heatmap.map((r) => r.map(() => 0)),
        topTitles: [],
      });
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    expect(await screen.findByText("Max 0 min")).toBeTruthy();
    expect(screen.getByText("Nobody yet")).toBeTruthy();
    expect(screen.getByText("Nothing played.")).toBeTruthy();
    routes[
      `GET /admin/usage/room/gone-room?range=7d&tz=${new Date().getTimezoneOffset()}`
    ] = () => json({}, 500);
    fireEvent.click(screen.getByText("Deleted room"));
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });
});

describe("Activity", () => {
  it("shows who changed what, newest first, and pages back", async () => {
    routes["GET /admin/activity?limit=100&before=2"] = () =>
      json({
        events: [
          {
            ...ACTIVITY.events[0],
            id: 1,
            kind: "room.kick",
            detail: "Troll",
            ip: null,
          },
        ],
        more: false,
      });
    await showTab("Activity");
    const list = await screen.findByRole("region", { name: "Activity" });
    expect(
      await within(list).findByText("boss made alex host of Busy room"),
    ).toBeTruthy();
    expect(
      within(list).getByText("Failed login with an unknown username"),
    ).toBeTruthy();
    expect(within(list).getAllByText("203.0.113.7")).toHaveLength(1);
    fireEvent.click(within(list).getByText("Load older"));
    expect(
      await within(list).findByText("boss removed Troll from Busy room"),
    ).toBeTruthy();
    expect(within(list).queryByText("Load older")).toBeNull();
  });

  it("filters by kind and says when there's nothing", async () => {
    routes[
      "GET /admin/activity?limit=100&kinds=invite.created%2Cinvite.used%2Cinvite.revoked"
    ] = () => json({ events: [], more: false });
    routes["GET /admin/activity?limit=100&before=2"] = () => json({}, 500);
    await showTab("Activity");
    const list = await screen.findByRole("region", { name: "Activity" });
    fireEvent.click(await within(list).findByText("Load older"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't load older activity. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(list).getAllByLabelText("Show")[0]);
    fireEvent.click(await screen.findByRole("option", { name: "Invites" }));
    expect(
      await within(list).findByText(/Nothing yet\. Changes to rooms/),
    ).toBeTruthy();
  });

  it("shows failed sign-ins per IP over a range", async () => {
    routes["GET /admin/activity/failures?range=24h"] = () =>
      json({ range: "24h", rows: [] });
    await showTab("Activity");
    const failures = await screen.findByRole("region", {
      name: "Failed sign-ins",
    });
    expect(await within(failures).findByText("Locked out")).toBeTruthy();
    expect(
      within(failures).getByText(
        /10 logins · 2 room passwords · 1 lockout · last 2 min ago/,
      ),
    ).toBeTruthy();
    expect(within(failures).getByText("12")).toBeTruthy();
    fireEvent.click(within(failures).getByText("24 h"));
    expect(
      await within(failures).findByText("No failed sign-ins."),
    ).toBeTruthy();
  });

  it("writes every kind of event as a sentence", async () => {
    const { describeEvent } = await import("./ActivityTab");
    const base = {
      id: 1,
      at: NOW,
      actor: { id: "owner", username: "boss" },
      roomId: "den",
      target: { id: "u1", username: "alex" },
      ip: null,
      detail: null,
    };
    const say = (kind: string, extra: object = {}) =>
      describeEvent({ ...base, kind, ...extra } as never);
    expect(say("room.host", { detail: "over the limit" })).toBe(
      "boss made alex host of Den (over the limit)",
    );
    expect(say("room.host", { target: null, actor: null })).toBe(
      "Someone made someone host of Den",
    );
    expect(say("room.password", { detail: "on" })).toBe(
      "boss turned the password on in Den",
    );
    expect(say("room.password", { detail: "off" })).toBe(
      "boss turned the password off in Den",
    );
    expect(say("room.password", { detail: "changed", roomId: null })).toBe(
      "boss changed the password of a room",
    );
    expect(say("room.kick")).toBe("boss removed alex from Den");
    expect(say("room.kick", { target: null })).toBe(
      "boss removed someone from Den",
    );
    expect(say("room.deleted", { detail: "inactive" })).toBe(
      "Den was deleted after being idle",
    );
    expect(say("room.deleted", { actor: { id: "x", username: null } })).toBe(
      "A deleted account deleted Den",
    );
    expect(say("room.pinned", { detail: "pinned" })).toBe("boss pinned Den");
    expect(say("room.pinned", { detail: "unpinned" })).toBe(
      "boss unpinned Den",
    );
    expect(say("room.download", { detail: "Big Movie" })).toBe(
      "boss downloaded Big Movie from Den",
    );
    expect(say("room.download", { detail: null })).toBe(
      "boss downloaded a video from Den",
    );
    expect(say("invite.created")).toBe("boss made an invite");
    expect(say("invite.created", { detail: "Sam" })).toBe(
      "boss made an invite for Sam",
    );
    expect(say("invite.used")).toBe("boss joined with an invite");
    expect(say("invite.revoked", { detail: "Sam" })).toBe(
      "boss revoked an invite for Sam",
    );
    expect(say("invite.revoked")).toBe("boss revoked an invite");
    expect(say("user.disabled")).toBe("boss disabled alex");
    expect(say("user.enabled", { target: null })).toBe("boss enabled someone");
    expect(say("user.deleted", { detail: "alex" })).toBe(
      "boss deleted the account alex",
    );
    expect(say("user.deleted")).toBe("boss deleted the account someone");
    expect(say("user.renamed", { detail: "a → b" })).toBe("boss renamed a → b");
    expect(say("user.renamed")).toBe("boss renamed alex");
    expect(say("user.roomLimit", { detail: "5" })).toBe(
      "boss set alex's room limit to 5",
    );
    expect(say("user.roomLimit", { target: null })).toBe(
      "boss set someone's room limit to default",
    );
    expect(say("user.signedOut")).toBe("boss logged alex out everywhere");
    expect(say("user.signedOut", { detail: "others" })).toBe(
      "boss signed out their other devices",
    );
    expect(say("user.passwordChanged")).toBe("boss changed their password");
    expect(say("user.resetLink")).toBe(
      "boss made a password reset link for alex",
    );
    expect(say("user.passwordReset")).toBe(
      "alex set a new password with a reset link",
    );
    expect(say("login.failed")).toBe("Wrong password for alex");
    expect(say("login.failed", { target: { id: "x", username: null } })).toBe(
      "Wrong password for a deleted account",
    );
    expect(say("login.locked")).toBe(
      "Too many failed logins: locked out for 10 minutes",
    );
    expect(say("join.failed")).toBe("Wrong room password for Den");
    expect(say("join.locked")).toBe(
      "Too many wrong room passwords for Den: locked out",
    );
  });

  it("offers a retry when activity doesn't load", async () => {
    routes["GET /admin/activity?limit=100"] = () => json({}, 500);
    routes["GET /admin/activity/failures?range=7d"] = () => json({}, 500);
    await showTab("Activity");
    expect((await screen.findAllByText("Couldn't load this")).length).toBe(2);
  });
});

describe("Server", () => {
  it("shows the process, memory, rooms, database and backups", async () => {
    await showTab("Server");
    expect(await screen.findByText("1.2.3")).toBeTruthy();
    expect(screen.getByText("v24.1.0")).toBeTruthy();
    expect(screen.getByText("1 min")).toBeTruthy();
    const memory = screen.getByRole("region", { name: "Memory" });
    expect(memory.getAttribute("data-warn")).not.toBeNull();
    expect(within(memory).getByText(/of 128 MB/)).toBeTruthy();
    expect(
      within(memory).getByRole("meter").getAttribute("aria-valuenow"),
    ).toBe("94");
    expect(screen.getByText("In memory now")).toBeTruthy();
    expect(screen.getByText("5.0 MB")).toBeTruthy();
    expect(screen.getByText("4.0 KB")).toBeTruthy();
    const backups = screen.getByRole("region", { name: "Backups" });
    expect(within(backups).getByText("3 days ago")).toBeTruthy();
    expect(within(backups).getByText("7 copies")).toBeTruthy();
    expect(within(backups).getByText(/more than 2 days old/)).toBeTruthy();
  });

  it("tests integrations", async () => {
    let ok = true;
    routes["POST /admin/health/test/turn"] = () =>
      ok
        ? json({ ok: true, ms: 12, detail: "relay" })
        : json({ ok: false, ms: 10_000, detail: "timeout" });
    await showTab("Server");
    const list = await screen.findByRole("region", { name: "Integrations" });
    expect(within(list).getByText("YouTube search")).toBeTruthy();
    expect(within(list).getAllByText("On")).toHaveLength(2);
    expect(within(list).getByText("Off")).toBeTruthy();
    expect(within(list).queryByLabelText("Test Accounts")).toBeNull();
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Works · 12 ms · relay")).toBeTruthy();
    ok = false;
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("No answer in 10 s")).toBeTruthy();
    routes["POST /admin/health/test/turn"] = () =>
      json({ ok: false, ms: 0, detail: "not_configured" });
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Not set up")).toBeTruthy();
    routes["POST /admin/health/test/turn"] = () => json({}, 500);
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Didn't work")).toBeTruthy();
  });

  it("says when there are no backups, or no backup yet, and without a memory limit", async () => {
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        version: null,
        memory: { ...HEALTH.memory, limitBytes: null },
        database: { sizeBytes: 100, walBytes: null },
        backups: {
          present: false,
          count: 0,
          newestAt: null,
          newestBytes: null,
        },
      });
    await showTab("Server");
    expect(await screen.findByText(/No backups folder/)).toBeTruthy();
    expect(screen.getByText("unknown")).toBeTruthy();
    expect(screen.getByText("No container memory limit found.")).toBeTruthy();
    expect(screen.queryByText("Write-ahead log")).toBeNull();
    cleanup();
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        backups: { present: true, count: 0, newestAt: null, newestBytes: null },
      });
    await showTab("Server");
    expect(await screen.findByText(/No backup yet/)).toBeTruthy();
    cleanup();
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        memory: { ...HEALTH.memory, rssBytes: 10 },
        backups: { present: true, count: 1, newestAt: NOW, newestBytes: null },
      });
    await showTab("Server");
    expect(await screen.findByText("1 copy")).toBeTruthy();
    expect(screen.queryByText(/more than 2 days old/)).toBeNull();
    expect(
      screen.getByRole("region", { name: "Memory" }).getAttribute("data-warn"),
    ).toBeNull();
  });

  it("offers a retry when it doesn't load", async () => {
    routes["GET /admin/health"] = () => json({}, 500);
    await showTab("Server");
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });

  it("knows when backups are stale", async () => {
    const { backupState } = await import("./ServerTab");
    const b = { present: true, count: 1, newestAt: 0, newestBytes: 1 };
    expect(backupState(b, 49 * 3_600_000)).toBe("stale");
    expect(backupState(b, 3_600_000)).toBe("ok");
    expect(backupState({ ...b, newestAt: null }, 0)).toBe("missing");
    expect(backupState({ ...b, present: false }, 0)).toBe("none");
  });
});

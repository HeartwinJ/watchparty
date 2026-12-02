// The admin page: who sees it, Users (invites, reset links, disable, delete), Rooms (open, transfer host with the room
// limit, delete) and Usage (range/grouping, detail drawer with the chart).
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
    lastSeen: null,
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

const routes: Record<string, () => Response> = {};
const defaultHandler: Handler = (url, init) => {
  const key = `${init?.method ?? "GET"} ${url}`;
  if (routes[key]) return routes[key]();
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
          role: "owner",
          logout: async () => {},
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
  it("links to the admin page for the platform owner only", async () => {
    renderWith(<AppBar />);
    fireEvent.click(screen.getByLabelText("More options"));
    fireEvent.click(await screen.findByText("Admin"));
    expect(navigate).toHaveBeenCalledWith("/admin");
    cleanup();
    renderWith(<AppBar />, { user: null });
    fireEvent.click(screen.getByLabelText("More options"));
    await screen.findByText("Home");
    expect(screen.queryByText("Admin")).toBeNull();
  });
});

describe("Users", () => {
  it("lists accounts with their state and the invites", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("alex")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("Online")).toBeTruthy();
    expect(screen.getByText("Now")).toBeTruthy();
    // The platform owner has no actions
    expect(screen.queryByLabelText("Manage boss")).toBeNull();
    expect(await screen.findByText("Used by alex")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
    expect(screen.getByText("Used by a deleted account")).toBeTruthy();
    expect(screen.getAllByText("Revoke")).toHaveLength(1);
  });

  it("creates an invite, copies it and shows the link", async () => {
    routes["POST /admin/invites"] = () =>
      json({ id: 9, url: "https://wp.example/invite/abc", expiresAt: NOW });
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Invite someone"));
    expect(
      await screen.findByDisplayValue("https://wp.example/invite/abc"),
    ).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith(
      "https://wp.example/invite/abc",
      "Link",
    );
    await waitFor(() => expect(calls("GET", "/admin/invites")).toHaveLength(2));
    fireEvent.click(screen.getByText("Done"));
    await waitFor(() =>
      expect(
        screen.queryByDisplayValue("https://wp.example/invite/abc"),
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
    expect(screen.queryByText("Invites")).toBeNull();
  });

  it("revokes an open invite", async () => {
    routes["DELETE /admin/invites/1"] = () =>
      new Response(null, { status: 204 });
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Revoke"));
    await waitFor(() => expect(calls("GET", "/admin/invites")).toHaveLength(2));
    routes["DELETE /admin/invites/1"] = () => json({}, 500);
    fireEvent.click(screen.getByText("Revoke"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't revoke the invite. Try again.",
        expect.anything(),
      ),
    );
  });

  it("makes a password reset link", async () => {
    routes["POST /admin/users/u1/reset"] = () =>
      json({ url: "https://wp.example/reset/tok", expiresAt: NOW });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Password reset link"));
    expect(
      await screen.findByDisplayValue("https://wp.example/reset/tok"),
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
    expect(await screen.findByText("No invites yet.")).toBeTruthy();
  });
});

const showTab = async (name: string) => {
  renderWith(<Admin />);
  fireEvent.click(await screen.findByRole("tab", { name }));
};

describe("Rooms", () => {
  it("lists rooms and opens one", async () => {
    await showTab("Rooms");
    expect(await screen.findByText("Movie night")).toBeTruthy();
    expect(screen.getByText("Quiet room")).toBeTruthy();
    expect(screen.getByText("Nobody")).toBeTruthy();
    expect(screen.getByText("2 h ago")).toBeTruthy();
    await openMenu("Manage Movie night");
    fireEvent.click(await screen.findByText("Open room"));
    expect(navigate).toHaveBeenCalledWith("/watch/busy-room");
  });

  it("says when there are no rooms", async () => {
    routes["GET /admin/rooms"] = () => json([]);
    await showTab("Rooms");
    expect(await screen.findByText("No rooms yet.")).toBeTruthy();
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
    expect(screen.getByText("2.5 h")).toBeTruthy();
    fireEvent.click(screen.getByText("30 days"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage?range=30d&by=room")).toHaveLength(1),
    );
    fireEvent.click(screen.getByText("People"));
    expect(await screen.findByText("Without an account")).toBeTruthy();
    expect(screen.getByText("Deleted account")).toBeTruthy();
    expect(screen.getByText("–")).toBeTruthy();
  });

  it("says when nothing was watched", async () => {
    routes["GET /admin/usage?range=7d&by=room"] = () => json({ rows: [] });
    await showTab("Usage");
    expect(
      await screen.findByText("Nobody watched anything in this range."),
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
    expect(within(drawer).getByText("Max 2.5 h")).toBeTruthy();
    expect(within(drawer).getByText("5")).toBeTruthy();
    expect(calls("GET", "/admin/usage/room/busy-room?range=7d")).toHaveLength(
      1,
    );
    // Hovering a day shows its value
    const columns = drawer.querySelectorAll("svg g");
    fireEvent.mouseEnter(columns[1]);
    expect(within(drawer).getByText(/: 2.5 h$/)).toBeTruthy();
    fireEvent.mouseEnter(columns[0]);
    expect(within(drawer).getByText(/: 0$/)).toBeTruthy();
    // The table for screen readers
    expect(within(drawer).getAllByText("Watch hours per day")).toHaveLength(2);
  });

  it("opens a person's detail with the keyboard", async () => {
    routes["GET /admin/usage/user/anonymous?range=7d"] = () =>
      json({ ...DETAIL, topTitles: [] });
    await showTab("Usage");
    fireEvent.click(await screen.findByText("People"));
    fireEvent.keyDown(
      (await screen.findByText("Without an account")).closest("tr")!,
      { key: "Enter" },
    );
    const drawer = await screen.findByRole("dialog", {
      name: "Without an account · 7 days",
    });
    expect(await within(drawer).findByText("Nothing played.")).toBeTruthy();
    fireEvent.keyDown(screen.getByText("alex").closest("tr")!, {
      key: "Enter",
    });
    fireEvent.click(screen.getByText("alex"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage/user/u1?range=7d")).not.toHaveLength(0),
    );
  });

  it("opens a room with the keyboard", async () => {
    await showTab("Usage");
    fireEvent.keyDown(
      (await screen.findByText("Deleted room")).closest("tr")!,
      { key: "Enter" },
    );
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
    expect(await within(drawer).findByText("Max 0")).toBeTruthy();
  });
});

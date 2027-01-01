// The admin page over a stand-in server (routes overrides an answer by "GET /admin/…"), with the router, toasts and
// clipboard replaced. Import it before anything from components/.
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, expect, vi } from "vitest";

export const navigate = vi.fn();
vi.mock("../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../router")>()),
  navigate: (...args: unknown[]) => navigate(...args),
}));
export const toastMock = vi.fn();
vi.mock("../components/App/ui/toast", () => ({
  toast: (...a: unknown[]) => toastMock(...a),
}));
export const copyText = vi.fn(async () => true);
vi.mock("../components/App/shell/invite", () => ({
  copyText: (...a: unknown[]) => copyText(...(a as [])),
}));

export type Handler = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;
let handler: Handler;
export const apiFetch = vi.fn((url: string, init?: RequestInit) =>
  handler(url, init),
);
vi.mock("../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

export const { AdminRoute } = await import("../components/Admin/AdminRoute");
export const { Admin } = await import("../components/Admin/Admin");
export const { AuthContext } = await import("../components/AuthGate/AuthGate");
export const { AppBar } = await import("../components/AppBar/AppBar");

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
export const NOW = Date.now();

export const USERS = [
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
export const INVITES = [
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
export const ROOMS = [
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
export const ROOM_USAGE = [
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
export const USER_USAGE = [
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
export const DETAIL = {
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

export const SUMMARY = {
  ...DETAIL,
  totals: { watchHours: 3.5, sessions: 9, viewers: 4, videosPlayed: 6 },
  previous: { watchHours: 2, sessions: 9, viewers: 5, videosPlayed: 0 },
};

export const OVERVIEW = {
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

export const ACTIVITY = {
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
export const FAILURES = [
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
export const HEALTH = {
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

export const routes: Record<string, () => Response> = {};
export const defaultHandler: Handler = (url, init) => {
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

export const owner = { id: "owner", username: "boss", platformOwner: true };
export const renderWith = (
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

export const calls = (method: string, prefix: string) =>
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

export const openMenu = async (label: string) => {
  fireEvent.click(await screen.findByLabelText(label));
};

export const showTab = async (name: string) => {
  renderWith(<Admin />);
  fireEvent.click(await screen.findByRole("tab", { name }));
};

export const bodyOf = (method: string, prefix: string) => {
  const call = calls(method, prefix).at(-1);
  return call?.[1]?.body ? JSON.parse(String(call[1].body)) : undefined;
};

export const row = (name: string) => {
  const found = screen
    .getAllByText(name)
    .map((el) => el.closest("[role=row]"))
    .filter(Boolean);
  expect(found).toHaveLength(1);
  return found[0] as HTMLElement;
};

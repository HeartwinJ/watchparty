import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (url: string, init?: RequestInit) => Response;
let handler: Handler;
const apiFetch = vi.fn(async (url: string, init?: RequestInit) =>
  handler(url, init),
);
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

const admin = await import("./admin");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  apiFetch.mockClear();
  handler = () => json({});
});
afterEach(() => vi.restoreAllMocks());

const tz = new Date().getTimezoneOffset();

describe("requests", () => {
  it("calls each admin route with the right method and body", async () => {
    handler = (url) =>
      url.startsWith("/admin/usage?") ? json({ rows: [1] }) : json({ ok: 1 });
    await admin.fetchUsers();
    await admin.setUserDisabled("u 1", true);
    await admin.deleteUser("u1");
    await admin.createResetLink("u1");
    await admin.fetchInvites();
    await admin.fetchRooms();
    await admin.transferHost("r", "u1");
    expect(await admin.fetchUsage("30d", "user")).toEqual([1]);
    await admin.fetchUsage("7d", "room");
    await admin.fetchUsageDetail({ roomId: "r" }, "all");
    await admin.fetchUsageDetail({ userId: null }, "7d");
    await admin.fetchUsageDetail({ userId: "u1" }, "7d");
    expect(
      apiFetch.mock.calls.map(([url, init]) => [
        init?.method,
        url,
        init?.body ?? null,
      ]),
    ).toEqual([
      ["GET", "/admin/users", null],
      ["PATCH", "/admin/users/u%201", '{"disabled":true}'],
      ["DELETE", "/admin/users/u1", null],
      ["POST", "/admin/users/u1/reset", null],
      ["GET", "/admin/invites", null],
      ["GET", "/admin/rooms", null],
      ["POST", "/admin/rooms/r/host", '{"userId":"u1","force":false}'],
      ["GET", "/admin/usage?range=30d&by=user", null],
      ["GET", "/admin/usage?range=7d&by=room", null],
      ["GET", `/admin/usage/room/r?range=all&tz=${tz}`, null],
      ["GET", `/admin/usage/user/anonymous?range=7d&tz=${tz}`, null],
      ["GET", `/admin/usage/user/u1?range=7d&tz=${tz}`, null],
    ]);
  });

  it("calls the newer routes: account edits, room controls, activity, health", async () => {
    handler = () => json({ ok: 1 });
    await admin.updateUser("u1", { username: "sam", maxRooms: null });
    await admin.signOutUser("u1");
    await admin.deleteRooms(["a", "b"]);
    await admin.pinRoom("a b", true);
    await admin.kickFromRoom("a", "c1");
    await admin.setRoomPassword("a", false);
    await admin.fetchActivity();
    await admin.fetchActivity({
      before: 9,
      kinds: ["room.host", "room.kick"],
      limit: 5,
    });
    await admin.fetchFailures("24h");
    await admin.fetchHealth();
    await admin.testIntegration("turn");
    await admin.fetchUsageSummary("30d");
    expect(
      apiFetch.mock.calls.map(([url, init]) => [
        init?.method,
        url,
        init?.body ?? null,
      ]),
    ).toEqual([
      ["PATCH", "/admin/users/u1", '{"username":"sam","maxRooms":null}'],
      ["POST", "/admin/users/u1/signout", null],
      ["POST", "/admin/rooms/delete", '{"roomIds":["a","b"]}'],
      ["POST", "/admin/rooms/a%20b/pin", '{"pinned":true}'],
      ["POST", "/admin/rooms/a/kick", '{"clientId":"c1"}'],
      ["POST", "/admin/rooms/a/password", '{"enabled":false}'],
      ["GET", "/admin/activity?limit=100", null],
      [
        "GET",
        "/admin/activity?limit=5&before=9&kinds=room.host%2Croom.kick",
        null,
      ],
      ["GET", "/admin/activity/failures?range=24h", null],
      ["GET", "/admin/health", null],
      ["POST", "/admin/health/test/turn", null],
      ["GET", `/admin/usage/summary?range=30d&tz=${tz}`, null],
    ]);
  });

  it("builds reset links for this page's origin", async () => {
    handler = () =>
      json({ token: "tok", url: "http://api/reset/tok", expiresAt: 5 });
    expect(await admin.createResetLink("u1", "https://watch.example")).toEqual({
      url: "https://watch.example/reset/tok",
      expiresAt: 5,
    });
    expect((await admin.createResetLink("u1")).url).toBe(
      `${window.location.origin}/reset/tok`,
    );
  });

  it("resolves 204s and throws AdminErrors with the server's code", async () => {
    handler = () => new Response(null, { status: 204 });
    await expect(admin.deleteRoom("r")).resolves.toBeUndefined();
    await expect(admin.revokeInvite(3)).resolves.toBeUndefined();
    handler = () => json({ error: "room_limit", limit: 3 }, 409);
    const err = await admin.transferHost("r", "u", true).catch((e) => e);
    expect(err).toBeInstanceOf(admin.AdminError);
    expect(err).toMatchObject({ status: 409, code: "room_limit" });
    expect(err.body.limit).toBe(3);
    handler = () => new Response("oops", { status: 500 });
    const plain = await admin.fetchUsers().catch((e) => e);
    expect(plain).toMatchObject({ status: 500, code: undefined });
    expect(plain.message).toBe("request failed: 500");
    handler = () => new Response("null", { status: 502 });
    expect(await admin.fetchRooms().catch((e) => e.code)).toBeUndefined();
  });
});

describe("password reset page", () => {
  it("reads a link's state", async () => {
    handler = () => json({ state: "valid", username: "alex" });
    expect(await admin.fetchResetLink("t")).toEqual({
      state: "valid",
      username: "alex",
    });
    handler = () => json({}, 200);
    expect(await admin.fetchResetLink("t")).toEqual({
      state: "valid",
      username: "",
    });
    handler = () => json({ state: "used" }, 404);
    expect((await admin.fetchResetLink("t")).state).toBe("used");
    handler = () => json({ state: "expired" }, 404);
    expect((await admin.fetchResetLink("t")).state).toBe("expired");
    handler = () => new Response("x", { status: 404 });
    expect((await admin.fetchResetLink("t")).state).toBe("not_found");
    handler = () => json({}, 429);
    expect((await admin.fetchResetLink("t")).state).toBe("rate_limited");
    handler = () => json({}, 500);
    await expect(admin.fetchResetLink("t")).rejects.toThrow();
  });

  it("maps redeem results", async () => {
    const results: string[] = [];
    for (const status of [200, 400, 404, 429, 500]) {
      handler = () => json({}, status);
      results.push(await admin.redeemResetLink("t", "pw"));
    }
    apiFetch.mockRejectedValueOnce(new Error("offline"));
    results.push(await admin.redeemResetLink("t", "pw"));
    expect(results).toEqual([
      "ok",
      "invalid_password",
      "invalid_link",
      "rate_limited",
      "error",
      "error",
    ]);
  });
});

describe("formatting", () => {
  const now = Date.UTC(2026, 11, 2, 12);
  it.each([
    [null, "Never"],
    [now - 10_000, "Just now"],
    [now - 5 * 60_000, "5 min ago"],
    [now - 3 * 3_600_000, "3 h ago"],
    [now - 30 * 3_600_000, "Yesterday"],
    [now - 5 * 86_400_000, "5 days ago"],
    [now + 1000, "Just now"],
  ])("formatAgo(%s) = %s", (ms, text) => {
    expect(admin.formatAgo(ms, now)).toBe(text);
  });

  it("falls back to a date after a month", () => {
    const old = now - 90 * 86_400_000;
    expect(admin.formatAgo(old, now)).toBe(admin.formatDate(old, now));
    expect(admin.formatAgo(old)).toBe(admin.formatDate(old));
  });

  it("writes short dates, with the year only when it's another one", () => {
    const thisYear = Date.UTC(2026, 2, 5, 12);
    const lastYear = Date.UTC(2025, 2, 5, 12);
    expect(admin.formatDate(thisYear, now)).toBe(
      new Date(thisYear).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      }),
    );
    expect(admin.formatDate(lastYear, now)).toContain("2025");
    expect(admin.formatDate(now)).not.toContain("2025");
  });

  it.each([
    [0, "0 min"],
    [-1, "0 min"],
    [0.001, "< 1 min"],
    [0.25, "15 min"],
    [1, "1 h"],
    [3 + 20 / 60, "3 h 20 min"],
    [9.94, "9 h 56 min"],
    [12.4, "12 h"],
    [140.6, "141 h"],
  ])("formatDuration(%s) = %s", (h, text) => {
    expect(admin.formatDuration(h)).toBe(text);
  });

  it.each([
    [0, "0 B"],
    [-5, "0 B"],
    [512, "512 B"],
    [4300, "4.2 KB"],
    [13_000_000, "12 MB"],
    [9.5 * 1024 * 1024, "9.5 MB"],
    [1.1 * 1024 ** 3, "1.1 GB"],
    [3 * 1024 ** 5, "3072 TB"],
  ])("formatBytes(%s) = %s", (bytes, text) => {
    expect(admin.formatBytes(bytes)).toBe(text);
  });

  it.each([
    [now - 1, "now"],
    [now + 30_000, "in 1 min"],
    [now + 20 * 60_000, "in 20 min"],
    [now + 5 * 3_600_000, "in 5 h"],
    [now + 26 * 3_600_000, "tomorrow"],
    [now + 6.4 * 86_400_000, "in 6 days"],
  ])("formatUntil(%s) = %s", (ms, text) => {
    expect(admin.formatUntil(ms, now)).toBe(text);
  });

  it("formats until with the current time by default", () => {
    expect(admin.formatUntil(Date.now() + 3 * 86_400_000)).toBe("in 3 days");
  });
});

describe("more formatting", () => {
  it("writes bytes, uptimes, clocks and changes", () => {
    expect(admin.formatBytes(512)).toBe("512 B");
    expect(admin.formatBytes(2048)).toBe("2.0 KB");
    expect(admin.formatBytes(120 * 1048576)).toBe("120 MB");
    expect(admin.formatBytes(3.4 * 1073741824)).toBe("3.4 GB");
    expect(admin.formatBytes(5 * 1024 ** 5)).toBe("5120 TB");
    expect(admin.formatUptime(45)).toBe("45 s");
    expect(admin.formatUptime(12 * 60)).toBe("12 min");
    expect(admin.formatUptime(3 * 3600)).toBe("3 h");
    expect(admin.formatUptime(3 * 3600 + 1200)).toBe("3 h 20 min");
    expect(admin.formatUptime(86400)).toBe("1 day");
    expect(admin.formatUptime(4 * 86400 + 7200)).toBe("4 days 2 h");
    expect(admin.formatClock(65)).toBe("1:05");
    expect(admin.formatClock(3723)).toBe("1:02:03");
    expect(admin.formatClock(-3)).toBe("0:00");
    expect(admin.formatChange(12, 10)).toBe("+20 %");
    expect(admin.formatChange(9.5, 10)).toBe("−5 %");
    expect(admin.formatChange(10, 10)).toBe("±0 %");
    expect(admin.formatChange(3, 0)).toBe("new");
    expect(admin.formatChange(0, 0)).toBeNull();
  });
});

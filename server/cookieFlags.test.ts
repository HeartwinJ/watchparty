// The flags of every cookie the server sets (session and room guest), over plain HTTP and behind an HTTPS proxy, and
// what they mean for other websites: a page elsewhere can't use anyone's login, over HTTP or Socket.IO.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect } from "socket.io-client";
import { createPasswordReset } from "./utils/passwordResets.ts";
import {
  MEMBER_PASSWORD,
  OWNER_PASSWORD,
  startApp,
  stopApps,
  type Reply,
  type TestApp,
} from "./test/harness.ts";

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** The one cookie a reply sets, as its name and flags (lower case, sorted, without value and lifetime) */
function flags(reply: Reply) {
  const lines = reply.headers.getSetCookie();
  expect(lines).toHaveLength(1);
  const [pair, ...attrs] = lines[0].split(/; */);
  return [
    pair.split("=")[0],
    ...attrs
      .map((a) => a.toLowerCase())
      .filter((a) => !/^(max-age|expires)=/.test(a))
      .sort(),
  ];
}

/** Every request that sets a cookie, by name. `headers` go along with each. */
async function cookieSetters(app: TestApp, headers: Record<string, string>) {
  const owner = await app.owner();
  const roomId = await app.createRoom(owner);
  const invite = (await owner.post("/admin/invites")).json.token;
  const sam = await app.member("sam");
  const post = (b = app.browser(), path: string, body: unknown = {}) =>
    b.request("POST", path, body, headers);
  const replies: Record<string, Reply> = {
    login: await post(undefined, "/login", {
      username: "admin",
      password: OWNER_PASSWORD,
    }),
    invite: await post(undefined, `/invites/${invite}/accept`, {
      username: "kim",
      password: MEMBER_PASSWORD,
    }),
    "sign out others": await post(sam, "/account/signOutOthers"),
    "new password": await post(sam, "/account/password", {
      currentPassword: MEMBER_PASSWORD,
      newPassword: "brand-new-password",
    }),
    logout: await post(sam, "/logout"),
    join: await post(undefined, `/rooms${roomId}/join`, {
      password: app.room(roomId).access.password,
    }),
  };
  return Object.entries(replies).map(([name, r]) => {
    expect([name, r.status]).toEqual([name, expect.toBeOneOf([200, 204])]);
    return [name, flags(r)] as const;
  });
}
const expected = (secure: boolean) => {
  const rest = ["httponly", "path=/", "samesite=lax"];
  const all = secure ? [...rest, "secure"] : rest;
  return ["login", "invite", "sign out others", "new password", "logout"]
    .map((name) => [name, ["wp_session", ...all]])
    .concat([["join", ["wp_guest", ...all]]]);
};

describe("cookies", () => {
  it("are Secure behind an HTTPS proxy", async () => {
    const app = await startApp();
    expect(await cookieSetters(app, { "X-Forwarded-Proto": "https" })).toEqual(
      expected(true),
    );
  });

  it("aren't over plain HTTP, where browsers would drop them", async () => {
    const app = await startApp();
    expect(await cookieSetters(app, {})).toEqual(expected(false));
  });

  it("don't believe the header when no proxy is trusted", async () => {
    const app = await startApp({ config: { TRUST_PROXY: false as never } });
    expect(await cookieSetters(app, { "X-Forwarded-Proto": "https" })).toEqual(
      expected(false),
    );
  });

  it("last as long as what they hold", async () => {
    const app = await startApp();
    const roomId = await app.createRoom(await app.owner());
    const reply = await app.browser().post(`/rooms${roomId}/join`, {
      password: app.room(roomId).access.password,
    });
    expect(reply.headers.getSetCookie()[0]).toMatch(
      new RegExp(`Max-Age=${30 * 24 * 3600}(;|$)`),
    );
  });

  it("a password reset doesn't sign anyone in", async () => {
    const app = await startApp();
    const { userId } = await app.member("sam");
    const { token } = createPasswordReset(app.db, userId);
    const reply = await app
      .browser()
      .post(`/passwordReset/${token}`, { password: "brand-new-password" });
    expect(reply.status).toBe(200);
    expect(reply.headers.getSetCookie()).toEqual([]);
  });
});

describe("a page on another website", () => {
  const ORIGIN = "https://evil.example.com";
  /**
   * Its WebSocket to `nsp`. Every cookie is SameSite=Lax (above), so the browser sends none with it: that's what
   * keeps the login out of it, the server doesn't look at Origin.
   */
  const open = (app: TestApp, nsp: string, query = {}) =>
    new Promise<string>((resolve) => {
      const socket = connect(app.base + nsp, {
        transports: ["websocket"],
        forceNew: true,
        reconnection: false,
        extraHeaders: { Origin: ORIGIN },
        query,
        auth: { sessionId: "s".repeat(32) },
      });
      const done = (result: string) => {
        socket.disconnect();
        resolve(result);
      };
      socket.once("connect", () => done("connected"));
      socket.once("connect_error", (e) => done(e.message));
    });

  it("gets no socket, not even in a room without a password", async () => {
    const app = await startApp();
    const roomId = await app.createRoom(await app.owner());
    const clientId = "11111111-1111-4111-8111-111111111111";
    expect(await open(app, "/")).toBe("unauthorized");
    expect(await open(app, roomId, { clientId })).toBe("unauthorized");
    app
      .room(roomId)
      .applyPassword({ action: "enable", enabled: false }, "", "");
    expect(await open(app, roomId, { clientId })).toBe("unauthorized");
    expect(app.room(roomId).roster).toEqual([]);
  });

  it.each([
    ["accounts", {}],
    ["open mode", { ADMIN_PASSWORD: "" }],
  ])("can't read or send JSON requests (%s)", async (_name, config) => {
    const app = await startApp({ config });
    const browser = app.browser();
    for (const [method, path] of [
      ["GET", "/session"],
      ["GET", "/rooms/mine"],
      // What the browser asks before a request with a JSON body
      ["OPTIONS", "/createRoom"],
      ["OPTIONS", "/admin/users/x"],
    ]) {
      const reply = await browser.request(method, path, undefined, {
        Origin: ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      });
      const cors = [...reply.headers.keys()].filter((h) =>
        h.startsWith("access-control-"),
      );
      expect([path, cors]).toEqual([path, []]);
    }
  });
});

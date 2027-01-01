// Who may call every HTTP route, as one table. The routes are read from the running app, so a new route fails the
// first test until it has a line here. A refused request must also change nothing and reach nobody in a room.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MEMBER_PASSWORD,
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

/** Everyone who could send a request. `host` hosts the room every request is about. */
const ROLES = [
  "signedOut",
  /** Cookies from before this browser logged out, and from before the account was disabled */
  "loggedOut",
  "disabled",
  "guest",
  "otherGuest",
  "kickedGuest",
  "member",
  "kickedMember",
  "host",
  "owner",
] as const;
type Role = (typeof ROLES)[number];

/**
 * - public: everyone
 * - member: accounts, and guests with a grant for any room (what the room page needs)
 * - account: signed-in accounts
 * - host: the room's host and the platform owner
 * - own: only the account the thing belongs to, not even the platform owner
 * - owner: the platform owner
 */
type Guard = "public" | "member" | "account" | "host" | "own" | "owner";

interface Route {
  guard: Guard;
  /** What callers who may use it get for this request */
  ok: number;
  /** Where a role gets something else */
  except?: Partial<Record<Role, number>>;
  /** In open mode, when it isn't `ok` */
  open?: number;
  /** Path and body, with whatever it needs made first: requests that would really do something if they got through */
  request?: (w: World) => Promise<[string, unknown?]> | [string, unknown?];
  /** Ends sessions */
  signsOut?: boolean;
}

interface World {
  app: TestApp;
  /** The room the `host` hosts, with its host and a guest in it */
  roomId: string;
  people: Record<Role, Browser>;
  hostPerson: Person;
  hostId: string;
}

const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0903747:1:2",
  imdbId: "tt0903747",
  season: 1,
  episode: 2,
  title: "The Show",
  episodeTitle: "Two",
  poster: null,
  bingeGroup: null,
};

// --- What the requests act on, made new for every request ---

let made = 0;
const unique = (what: string) => `${what}${++made}`;
const withAccounts = (w: World) => w.app.ctx.auth.authRequired;

/** Another room of the host, without its slash */
async function spareRoom(w: World) {
  return (await w.app.createRoom(w.people.host)).slice(1);
}

async function spareGuest(w: World) {
  const room = await spareRoom(w);
  const person = await w.app.connect(await w.app.guest("/" + room), "/" + room);
  return { room, clientId: person.clientId };
}

/** An account nobody uses (open mode has no others) */
async function spareUser(w: World) {
  return withAccounts(w) ? (await w.app.member(unique("user"))).userId : "x";
}

async function invite(w: World) {
  return withAccounts(w)
    ? (await w.people.owner.post("/admin/invites")).json
    : { id: 1, token: "x" };
}

async function resetToken(w: World) {
  const id = await spareUser(w);
  const reply = await w.people.owner.post(`/admin/users/${id}/reset`);
  return reply.json.token ?? "x";
}

/** Something the host watched in their room */
async function historyId(w: World) {
  w.hostPerson.emit("CMD:host", `https://example.com/${unique("film")}.mp4`);
  w.hostPerson.emit("CMD:seek", 100);
  await w.app.settle();
  return (await w.people.host.get("/history")).json[0].id as number;
}

/** The host's place in a show */
async function series(w: World) {
  const url = `https://example.com/${unique("show")}.mkv`;
  w.hostPerson.emit("CMD:host", url);
  w.hostPerson.emit("CMD:videoMeta", { url, meta: META });
  w.hostPerson.emit("CMD:seek", 100);
  await w.app.settle();
  return encodeURIComponent("meta:tt0903747");
}

const title = () => ({
  type: "movie",
  catalogId: "tt" + String(++made).padStart(7, "0"),
  title: "Heat",
});

/** A title on the host's Watch later list */
async function saved(w: World) {
  const reply = await w.people.host.post("/watchlist", { item: title() });
  return reply.json.id as string;
}

const TABLE: Record<string, Route> = {
  "GET /ping": { guard: "public", ok: 200 },
  "GET /session": { guard: "public", ok: 200 },
  "POST /login": {
    guard: "public",
    ok: 204,
    request: () => ["/login", { username: "host", password: MEMBER_PASSWORD }],
  },
  "POST /logout": { guard: "public", ok: 204, signsOut: true },
  "GET /invites/:token": {
    guard: "public",
    ok: 200,
    open: 404,
    request: async (w) => [`/invites/${(await invite(w)).token}`],
  },
  "POST /invites/:token/accept": {
    guard: "public",
    ok: 200,
    open: 409,
    request: async (w) => [
      `/invites/${(await invite(w)).token}/accept`,
      { username: unique("invited"), password: MEMBER_PASSWORD },
    ],
  },
  "GET /passwordReset/:token": {
    guard: "public",
    ok: 200,
    open: 404,
    request: async (w) => [`/passwordReset/${await resetToken(w)}`],
  },
  "POST /passwordReset/:token": {
    guard: "public",
    ok: 200,
    open: 404,
    request: async (w) => [
      `/passwordReset/${await resetToken(w)}`,
      { password: "another-password" },
    ],
  },
  "GET /rooms/:roomId/info": {
    guard: "public",
    ok: 200,
    request: (w) => [`/rooms${w.roomId}/info`],
  },
  "POST /rooms/:roomId/join": {
    guard: "public",
    ok: 200,
    except: { kickedGuest: 403, kickedMember: 403 },
    request: (w) => [
      `/rooms${w.roomId}/join`,
      { password: w.app.room(w.roomId).access.password },
    ],
  },

  // --- What the room page uses ---
  "GET /iceServers": { guard: "member", ok: 200 },
  "GET /subtitle/:hash": {
    guard: "member",
    ok: 404,
    request: () => [`/subtitle/${"a".repeat(64)}`],
  },
  "POST /subtitle": { guard: "member", ok: 400 },
  "GET /downloadSubtitles": { guard: "member", ok: 503 },
  "GET /searchSubtitles": { guard: "member", ok: 503 },
  "GET /searchSubtitles/status": { guard: "member", ok: 200 },
  "GET /youtube": { guard: "member", ok: 400 },
  "GET /youtubePlaylist/:playlistId": {
    guard: "member",
    ok: 200,
    request: () => ["/youtubePlaylist/PLx"],
  },
  "GET /generateName": { guard: "member", ok: 200 },
  "GET /proxy/*splat": {
    guard: "member",
    ok: 400,
    request: () => ["/proxy/index.m3u8?host=localhost"],
  },
  "GET /addon/status": { guard: "member", ok: 200 },
  "GET /addon/search": { guard: "member", ok: 400 },
  "GET /addon/meta/:type/:id": {
    guard: "member",
    ok: 400,
    request: () => ["/addon/meta/movie/nope"],
  },
  "GET /addon/seasons/:type/:id": {
    guard: "member",
    ok: 400,
    request: () => ["/addon/seasons/movie/nope"],
  },
  "GET /addon/streams/:type/:id": {
    guard: "member",
    ok: 503,
    request: () => ["/addon/streams/movie/tt0111161"],
  },
  "GET /addon/subtitles/:type/:id": {
    guard: "member",
    ok: 400,
    request: () => ["/addon/subtitles/movie/nope"],
  },
  "GET /addon/next/:type/:id": {
    guard: "member",
    ok: 400,
    request: () => ["/addon/next/movie/nope"],
  },

  // --- Accounts ---
  "GET /account": { guard: "account", ok: 200, open: 409 },
  "POST /account/password": {
    guard: "account",
    ok: 204,
    // The platform owner's is ADMIN_PASSWORD
    except: { owner: 409 },
    open: 409,
    request: () => [
      "/account/password",
      { currentPassword: MEMBER_PASSWORD, newPassword: MEMBER_PASSWORD },
    ],
    signsOut: true,
  },
  "POST /account/signOutOthers": {
    guard: "account",
    ok: 204,
    open: 409,
    signsOut: true,
  },
  "GET /rooms/mine": { guard: "account", ok: 200 },
  "POST /createRoom": { guard: "account", ok: 200 },
  "GET /explore": { guard: "account", ok: 200 },
  "GET /explore/row/:id": {
    guard: "account",
    ok: 400,
    request: () => ["/explore/row/nope"],
  },
  "GET /explore/like/:kind/:id": {
    guard: "account",
    ok: 400,
    request: () => ["/explore/like/nope/x"],
  },
  "GET /history": { guard: "account", ok: 200 },
  "DELETE /history/:id": {
    guard: "own",
    ok: 204,
    request: async (w) => [`/history/${await historyId(w)}`],
  },
  "POST /history/:id/resume": {
    guard: "own",
    ok: 200,
    request: async (w) => [`/history/${await historyId(w)}/resume`],
  },
  "GET /history/series": { guard: "account", ok: 200 },
  "DELETE /history/series/:seriesId": {
    guard: "own",
    ok: 204,
    request: async (w) => [`/history/series/${await series(w)}`],
  },
  "POST /history/series/:seriesId/resume": {
    guard: "own",
    ok: 200,
    request: async (w) => [`/history/series/${await series(w)}/resume`],
  },
  "GET /watchlist": { guard: "account", ok: 200 },
  "POST /watchlist": {
    guard: "account",
    ok: 200,
    request: () => ["/watchlist", { item: title() }],
  },
  "DELETE /watchlist/:id": {
    guard: "own",
    ok: 204,
    request: async (w) => [`/watchlist/${await saved(w)}`],
  },
  "POST /watchlist/:id/open": {
    guard: "own",
    ok: 200,
    request: async (w) => [`/watchlist/${await saved(w)}/open`],
  },

  // --- The room's host ---
  "DELETE /rooms/:roomId": {
    guard: "host",
    ok: 204,
    request: async (w) => [`/rooms/${await spareRoom(w)}`],
  },
  "GET /rooms/:roomId/download": {
    guard: "host",
    // Nothing that can be downloaded is playing
    ok: 409,
    request: (w) => [`/rooms${w.roomId}/download`],
  },

  // --- The platform owner ---
  "GET /admin/overview": { guard: "owner", ok: 200 },
  "GET /admin/users": { guard: "owner", ok: 200 },
  "PATCH /admin/users/:id": {
    guard: "owner",
    ok: 200,
    open: 404,
    request: async (w) => [
      `/admin/users/${await spareUser(w)}`,
      { disabled: true },
    ],
  },
  "POST /admin/users/:id/signout": {
    guard: "owner",
    ok: 200,
    open: 404,
    request: async (w) => [`/admin/users/${await spareUser(w)}/signout`],
  },
  "DELETE /admin/users/:id": {
    guard: "owner",
    ok: 200,
    open: 404,
    request: async (w) => [`/admin/users/${await spareUser(w)}`],
  },
  "POST /admin/users/:id/reset": {
    guard: "owner",
    ok: 200,
    open: 404,
    request: async (w) => [`/admin/users/${await spareUser(w)}/reset`],
  },
  "GET /admin/invites": { guard: "owner", ok: 200 },
  "POST /admin/invites": { guard: "owner", ok: 200, open: 409 },
  "DELETE /admin/invites/:id": {
    guard: "owner",
    ok: 204,
    open: 404,
    request: async (w) => [`/admin/invites/${(await invite(w)).id}`],
  },
  "GET /admin/rooms": { guard: "owner", ok: 200 },
  "DELETE /admin/rooms/:roomId": {
    guard: "owner",
    ok: 204,
    request: async (w) => [`/admin/rooms/${await spareRoom(w)}`],
  },
  "POST /admin/rooms/delete": {
    guard: "owner",
    ok: 200,
    request: async (w) => [
      "/admin/rooms/delete",
      { roomIds: [await spareRoom(w)] },
    ],
  },
  "POST /admin/rooms/:roomId/pin": {
    guard: "owner",
    ok: 200,
    request: async (w) => [
      `/admin/rooms/${await spareRoom(w)}/pin`,
      { pinned: true },
    ],
  },
  "POST /admin/rooms/:roomId/kick": {
    guard: "owner",
    ok: 204,
    request: async (w) => {
      const { room, clientId } = await spareGuest(w);
      return [`/admin/rooms/${room}/kick`, { clientId }];
    },
  },
  "POST /admin/rooms/:roomId/password": {
    guard: "owner",
    ok: 200,
    request: async (w) => [
      `/admin/rooms/${await spareRoom(w)}/password`,
      { enabled: false },
    ],
  },
  "POST /admin/rooms/:roomId/host": {
    guard: "owner",
    ok: 200,
    open: 404,
    request: async (w) => [
      `/admin/rooms/${await spareRoom(w)}/host`,
      { userId: "owner" },
    ],
  },
  "GET /admin/usage": { guard: "owner", ok: 200 },
  "GET /admin/usage/summary": { guard: "owner", ok: 200 },
  "GET /admin/usage/room/:roomId": {
    guard: "owner",
    ok: 200,
    request: (w) => [`/admin/usage/room${w.roomId}`],
  },
  "GET /admin/usage/user/:id": {
    guard: "owner",
    ok: 200,
    request: (w) => [`/admin/usage/user/${w.hostId}`],
  },
  "GET /admin/activity": { guard: "owner", ok: 200 },
  "GET /admin/activity/failures": { guard: "owner", ok: 200 },
  "GET /admin/health": { guard: "owner", ok: 200 },
  "POST /admin/health/test/:id": {
    guard: "owner",
    ok: 200,
    // Not set up, so nothing is contacted
    request: () => ["/admin/health/test/turn"],
  },
};

/** What a role should get from a route */
function expected(route: Route, role: Role): number {
  const { guard, ok } = route;
  const special = route.except?.[role];
  if (special !== undefined) {
    return special;
  }
  if (guard === "public") {
    return ok;
  }
  // Somebody else's things look like they don't exist
  const others = guard === "own" ? 404 : 403;
  switch (role) {
    case "signedOut":
    case "loggedOut":
    case "disabled":
    case "kickedGuest":
      return 401;
    case "guest":
    case "otherGuest":
      return guard === "member" ? ok : 401;
    case "member":
    case "kickedMember":
      return guard === "member" || guard === "account" ? ok : others;
    case "host":
      return guard === "owner" ? others : ok;
    case "owner":
      return guard === "own" ? others : ok;
  }
}

/** Every route of the app, "GET /path", and the middleware that could answer requests besides them */
function routesOf(app: TestApp) {
  const routes: string[] = [];
  const middleware: string[] = [];
  const walk = (stack: any[]) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          routes.push(`${method.toUpperCase()} ${layer.route.path}`);
        }
      } else if (layer.handle.stack) {
        // Mounted under a path, its routes would be listed without it
        expect(layer.slash).toBe(true);
        walk(layer.handle.stack);
      } else {
        // Express tells error handlers by their four parameters
        const name = layer.handle.length === 4 ? "error handler" : layer.name;
        middleware.push(name + (layer.slash ? "" : " (under a path)"));
      }
    }
  };
  walk((app.ctx.app as any).router.stack);
  return { routes, middleware };
}

async function joinRoom(w: World) {
  w.hostPerson = await w.app.connect(w.people.host, w.roomId);
  await w.app.connect(await w.app.guest(w.roomId), w.roomId);
}

/** So one role's requests never count against another's rate limits */
function separateAddresses(w: World) {
  ROLES.forEach((role, i) => (w.people[role].ip = `203.0.113.${i + 1}`));
}

/** New sessions for everyone whose session a request ended */
async function signBackIn(w: World) {
  const { app, people } = w;
  people.owner = await app.owner();
  people.host = await app.signIn("host");
  people.member = await app.signIn("member");
  people.kickedMember = await app.signIn("kicked");
  separateAddresses(w);
  if (!w.hostPerson.socket.connected) {
    await joinRoom(w);
  }
}

/** Another browser with the same cookies, so nothing a request sets or clears stays with the role */
function copyOf(w: World, role: Role) {
  const { cookies, ip } = w.people[role];
  const copy = w.app.browser(ip);
  cookies.forEach((value, name) => copy.cookies.set(name, value));
  return copy;
}

async function world(): Promise<World> {
  const app = await startApp({
    clock: true,
    config: { MAX_ROOMS_PER_USER: 0 },
  });
  const host = await app.member("host");
  const owner = await app.owner();
  const roomId = await app.createRoom(host);
  const kickedMember = await app.member("kicked");
  const kickedGuest = await app.guest(roomId);
  const people = {
    host,
    owner,
    kickedMember,
    kickedGuest,
    guest: await app.guest(roomId),
    otherGuest: await app.guest(await app.createRoom(owner)),
    member: await app.member("member"),
    signedOut: app.browser(),
    loggedOut: await app.signIn("member"),
    disabled: await app.member("disabled"),
  };
  const w = { app, roomId, hostId: host.userId, people } as unknown as World;
  await copyOf(w, "loggedOut").post("/logout");
  await owner.patch(`/admin/users/${people.disabled.userId}`, {
    disabled: true,
  });
  await joinRoom(w);
  for (const browser of [kickedMember, kickedGuest]) {
    const { clientId } = await app.connect(browser, roomId);
    w.hostPerson.emit("CMD:kickUser", { userToBeKicked: clientId });
    await app.settle();
  }
  separateAddresses(w);
  return w;
}

const ERRORS: Record<number, unknown> = {
  401: { error: "unauthorized" },
  403: { error: "forbidden" },
  404: { error: "not_found" },
};

function quiet() {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
}

describe("with accounts", () => {
  let w: World;
  beforeAll(async () => {
    quiet();
    w = await world();
  });
  afterAll(async () => {
    await stopApps();
    vi.restoreAllMocks();
  });

  it("every route of the app is in the table, and nothing else answers", () => {
    const { routes, middleware } = routesOf(w.app);
    expect(routes.toSorted()).toEqual(Object.keys(TABLE).toSorted());
    expect(middleware).toEqual([
      "jsonParser",
      "rawParser",
      // A body they couldn't read
      "error handler",
      "compression",
      // /addon/*
      "requireMember (under a path)",
      "serveStatic",
      // Missing build files, and the page itself for every other path
      "<anonymous> (under a path)",
      "<anonymous> (under a path)",
      // What any route throws
      "error handler",
    ]);
  });

  it.each(Object.entries(TABLE))("%s", async (name, route) => {
    const [method, pattern] = name.split(" ");
    const { app } = w;
    const request = () => route.request?.(w) ?? [pattern];
    const refused = ROLES.filter((role) => expected(route, role) !== route.ok);

    if (refused.length) {
      const [path, body] = await request();
      await app.settle();
      const before = app.everything();
      for (const person of app.people) {
        person.clear();
      }
      for (const role of refused) {
        const reply = await copyOf(w, role).request(method, path, body);
        const status = expected(route, role);
        expect(reply.status, role).toBe(status);
        expect(reply.json, role).toEqual(
          route.except?.[role] ? { error: expect.any(String) } : ERRORS[status],
        );
      }
      await app.settle();
      expect(app.everything()).toEqual(before);
      expect(app.people.flatMap((p) => p.heard())).toEqual([]);
    }

    for (const role of ROLES.filter((r) => !refused.includes(r))) {
      const [path, body] = await request();
      const reply = await copyOf(w, role).request(method, path, body);
      expect(reply.status, `${role}: ${reply.text}`).toBe(route.ok);
      if (route.signsOut) {
        await signBackIn(w);
      }
    }
  });

  it("says why to someone who was kicked, or whose account is disabled", async () => {
    const { password } = w.app.room(w.roomId).access;
    for (const role of ["kickedGuest", "kickedMember"] as const) {
      const reply = await copyOf(w, role).post(`/rooms${w.roomId}/join`, {
        password,
      });
      expect(reply.json).toEqual({ error: "kicked" });
    }
    const { userId } = await w.app.member("dora");
    await w.people.owner.patch(`/admin/users/${userId}`, { disabled: true });
    const login = { username: "dora", password: MEMBER_PASSWORD };
    const reply = await w.app.browser().post("/login", login);
    expect(reply.status).toBe(403);
    expect(reply.json).toEqual({ error: "account_disabled" });
  });
});

describe("in open mode, where everyone is the platform owner", () => {
  let w: World;
  beforeAll(async () => {
    quiet();
    const app = await startApp({ clock: true, config: { ADMIN_PASSWORD: "" } });
    const anyone = app.browser();
    const roomId = await app.createRoom(anyone);
    w = {
      app,
      roomId,
      hostId: "owner",
      people: { host: anyone, owner: anyone } as World["people"],
      hostPerson: await app.connect(anyone, roomId),
    };
  });
  afterAll(async () => {
    await stopApps();
    vi.restoreAllMocks();
  });

  it.each(Object.entries(TABLE))("%s", async (name, route) => {
    const [method, pattern] = name.split(" ");
    const [path, body] = (await route.request?.(w)) ?? [pattern];
    const reply = await w.app.browser().request(method, path, body);
    expect(reply.status, reply.text).toBe(route.open ?? route.ok);
    if (route.open === 409) {
      expect(reply.json).toEqual({ error: "open_mode" });
    }
  });

  it("nobody needs a room's password, and everyone controls every room", async () => {
    const info = await w.app.browser().get(`/rooms${w.roomId}/info`);
    expect(info.json).toMatchObject({ passwordRequired: false });
    const person = await w.app.connect(w.app.browser(), w.roomId);
    expect(person.last("REC:roomHost")).toEqual({
      isHost: true,
      canControl: true,
    });
  });
});

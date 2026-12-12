import { apiFetch } from "./api";

export interface SessionInfo {
  /** Signed in with an account (always true while auth is off) */
  authenticated: boolean;
  authRequired: boolean;
  /** The signed-in account (in open mode, a synthetic platform owner); null for anonymous visitors */
  user?: SessionUser | null;
  /** Rooms (ids without the slash) this browser is a guest of; only without an account */
  guestRooms?: string[];
}

function parseUser(raw: any): SessionUser | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.username !== "string") {
    return null;
  }
  return {
    id: raw.id,
    username: raw.username,
    platformOwner: raw.platformOwner === true,
  };
}

/** An older server, or a 404: no auth, everyone may do everything */
const OPEN_SESSION: SessionInfo = {
  authenticated: true,
  authRequired: false,
  user: { id: "owner", username: "owner", platformOwner: true },
  guestRooms: [],
};

/**
 * GET /session. A 404 (or a non-JSON page) means the server predates password auth, so treat auth as not required.
 * Throws on network errors and unexpected responses.
 */
export async function fetchSession(): Promise<SessionInfo> {
  const response = await apiFetch("/session", undefined, {
    ignoreUnauthorized: true,
  });
  if (response.status === 404) {
    return OPEN_SESSION;
  }
  if (!response.ok) {
    throw new Error(`Unexpected /session response: ${response.status}`);
  }
  let data: any;
  try {
    data = await response.json();
  } catch {
    // e.g. an older server's SPA fallback answering with index.html: it has no auth
    return OPEN_SESSION;
  }
  return {
    authenticated: Boolean(data?.authenticated),
    authRequired: Boolean(data?.authRequired),
    user: parseUser(data?.user),
    guestRooms: Array.isArray(data?.guestRooms)
      ? data.guestRooms.filter((r: unknown) => typeof r === "string")
      : [],
  };
}

export type LoginResult =
  "ok" | "invalid_credentials" | "disabled" | "rate_limited" | "error";

export interface LoginOutcome {
  result: LoginResult;
  /** Seconds until another attempt is allowed (only for "rate_limited") */
  retryAfterSec?: number;
}

/** Default wait when a 429 doesn't say how long (the server's window is 10 minutes). */
export const DEFAULT_RETRY_AFTER_SEC = 60;

/** Reads the wait from a 429: the JSON `retryAfter`, else the Retry-After header, else a default. */
async function readRetryAfter(response: Response): Promise<number> {
  let fromBody: unknown;
  try {
    fromBody = (await response.json())?.retryAfter;
  } catch {
    // Not JSON
  }
  const candidates = [fromBody, response.headers.get("Retry-After")];
  for (const value of candidates) {
    const n = Number(value);
    if (value != null && value !== "" && Number.isFinite(n) && n > 0) {
      return Math.ceil(n);
    }
  }
  return DEFAULT_RETRY_AFTER_SEC;
}

/** POST /login with details (the rate-limit wait). On success the server sets an httpOnly session cookie. */
export async function loginWithDetails(
  username: string,
  password: string,
): Promise<LoginOutcome> {
  let response: Response;
  try {
    response = await apiFetch(
      "/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      },
      { ignoreUnauthorized: true },
    );
  } catch {
    return { result: "error" };
  }
  if (response.ok) {
    return { result: "ok" };
  }
  if (response.status === 401) {
    return { result: "invalid_credentials" };
  }
  if (response.status === 403) {
    return { result: "disabled" };
  }
  if (response.status === 429) {
    return {
      result: "rate_limited",
      retryAfterSec: await readRetryAfter(response),
    };
  }
  return { result: "error" };
}

/** POST /login. On success the server sets an httpOnly session cookie. */
export async function login(
  username: string,
  password: string,
): Promise<LoginResult> {
  return (await loginWithDetails(username, password)).result;
}

/** POST /logout. Errors are ignored: the caller shows the login screen either way. */
export async function logout(): Promise<void> {
  try {
    await apiFetch("/logout", { method: "POST" }, { ignoreUnauthorized: true });
  } catch (e) {
    console.warn(e);
  }
}

/** Why a guest is back on the room password screen */
export type RoomAccessLossReason = "kicked" | "passwordChanged" | "expired";

// The session as far as the client knows it. What's shown also depends on the route (see authView).
export type AuthState =
  | { status: "loading" }
  | {
      status: "ready";
      authRequired: boolean;
      /** The signed-in account (always set while auth is off) */
      user: SessionUser | null;
      /** Rooms this browser is a guest of (ids without the slash) */
      guestRooms: string[];
      /** Show the login even on a room page (a session ended, or "I have an account") */
      forceLogin: boolean;
      /** The last room this guest lost access to, and why (shown on the room password screen) */
      lost: { roomId: string; reason: RoomAccessLossReason } | null;
    }
  | { status: "error" };

export type AuthEvent =
  | { type: "session"; session: SessionInfo }
  | { type: "sessionError" }
  /** Logged in (or an invite created the account): GET /session again for the account */
  | { type: "loginSuccess" }
  /** A 401 or a refused socket. `roomId` is the room page we're on, if any. */
  | { type: "unauthorized"; roomId: string | null }
  | { type: "roomJoined"; roomId: string }
  | { type: "roomAccessLost"; roomId: string; reason: RoomAccessLossReason }
  | { type: "showLogin"; show: boolean }
  | { type: "logout" }
  | { type: "retry" };

export const initialAuthState: AuthState = { status: "loading" };

const without = (list: string[], item: string) =>
  list.includes(item) ? list.filter((x) => x !== item) : list;

export function authReducer(state: AuthState, event: AuthEvent): AuthState {
  switch (event.type) {
    case "session": {
      const { authRequired, authenticated, guestRooms, user } = event.session;
      return {
        status: "ready",
        authRequired,
        user:
          authenticated || !authRequired ? (user ?? OPEN_SESSION.user!) : null,
        guestRooms: guestRooms ?? [],
        forceLogin: false,
        lost: null,
      };
    }
    case "loginSuccess":
      // Fetch the session again, which brings the account
      return { status: "loading" };
    case "sessionError":
      return { status: "error" };
    case "retry":
      return { status: "loading" };
  }
  if (state.status !== "ready") {
    return state;
  }
  switch (event.type) {
    case "unauthorized":
      if (state.user) {
        // The session ended (or the server now requires accounts): back to the login
        return {
          ...state,
          authRequired: true,
          user: null,
          forceLogin: true,
        };
      }
      if (event.roomId && state.guestRooms.includes(event.roomId)) {
        return {
          ...state,
          guestRooms: without(state.guestRooms, event.roomId),
          lost: { roomId: event.roomId, reason: "expired" },
        };
      }
      return state;
    case "roomJoined":
      return {
        ...state,
        guestRooms: [...without(state.guestRooms, event.roomId), event.roomId],
        lost: state.lost?.roomId === event.roomId ? null : state.lost,
      };
    case "roomAccessLost":
      if (state.user) {
        return state;
      }
      return {
        ...state,
        guestRooms: without(state.guestRooms, event.roomId),
        lost: { roomId: event.roomId, reason: event.reason },
      };
    case "showLogin":
      return state.forceLogin === event.show
        ? state
        : { ...state, forceLogin: event.show };
    case "logout":
      return { ...state, user: null, forceLogin: true };
  }
}

/** What to render for the current route: the app (with an account or as a guest), the login, or a room's password screen */
export type AuthView =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "app"; role: "account" | "guest" }
  | { kind: "login"; roomId: string | null }
  | { kind: "roomJoin"; roomId: string; lost: RoomAccessLossReason | null };

/** `roomId` is the room of the current /watch/:roomId page, null on any other page. */
export function authView(state: AuthState, roomId: string | null): AuthView {
  if (state.status !== "ready") {
    return { kind: state.status };
  }
  if (state.user) {
    return { kind: "app", role: "account" };
  }
  if (roomId && !state.forceLogin) {
    if (state.guestRooms.includes(roomId)) {
      return { kind: "app", role: "guest" };
    }
    return {
      kind: "roomJoin",
      roomId,
      lost: state.lost?.roomId === roomId ? state.lost.reason : null,
    };
  }
  // Home, /create etc. need an account
  return { kind: "login", roomId };
}

// --- Room guests ---

export interface RoomInfo {
  title: string;
  passwordRequired: boolean;
  /** When the room plans to watch (public, like the title) */
  schedule?: RoomSchedule | null;
}

/** A schedule from the server, or null when it's missing or malformed */
export function parseSchedule(raw: unknown): RoomSchedule | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const { at, note } = raw as { at?: unknown; note?: unknown };
  if (typeof at !== "number" || !Number.isFinite(at)) {
    return null;
  }
  return typeof note === "string" && note ? { at, note } : { at };
}

/** GET /rooms/:roomId/info: the join screen's heading. Null for an unknown room; throws on other errors. */
export async function fetchRoomInfo(roomId: string): Promise<RoomInfo | null> {
  const response = await apiFetch(
    `/rooms/${encodeURIComponent(roomId)}/info`,
    undefined,
    { ignoreUnauthorized: true },
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`room info ${response.status}`);
  }
  const data = await response.json();
  return {
    title: typeof data?.title === "string" ? data.title : "",
    passwordRequired: Boolean(data?.passwordRequired),
    schedule: parseSchedule(data?.schedule),
  };
}

export type JoinResult =
  "ok" | "invalid_password" | "rate_limited" | "kicked" | "not_found" | "error";

/** POST /rooms/:roomId/join. On success the server sets an httpOnly guest cookie for that room. */
export async function joinRoom(
  roomId: string,
  password?: string,
): Promise<{ result: JoinResult; retryAfterSec?: number }> {
  let response: Response;
  try {
    response = await apiFetch(
      `/rooms/${encodeURIComponent(roomId)}/join`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(password === undefined ? {} : { password }),
      },
      { ignoreUnauthorized: true },
    );
  } catch {
    return { result: "error" };
  }
  if (response.ok) {
    return { result: "ok" };
  }
  switch (response.status) {
    case 401:
      return { result: "invalid_password" };
    case 403:
      return { result: "kicked" };
    case 404:
      return { result: "not_found" };
    case 429:
      return {
        result: "rate_limited",
        retryAfterSec: await readRetryAfter(response),
      };
  }
  return { result: "error" };
}

// --- Invites (accounts are created only through invite links) ---

export type InviteCheck = "valid" | "used" | "expired" | "not_found" | "error";

/** GET /invites/:token: whether the invite link still works */
export async function checkInvite(token: string): Promise<InviteCheck> {
  try {
    const response = await apiFetch(
      `/invites/${encodeURIComponent(token)}`,
      undefined,
      { ignoreUnauthorized: true },
    );
    if (response.ok) {
      return "valid";
    }
    const error = (await response.json().catch(() => null))?.error;
    if (error === "invite_used") {
      return "used";
    }
    if (error === "invite_expired") {
      return "expired";
    }
    return response.status === 404 ? "not_found" : "error";
  } catch {
    return "error";
  }
}

export type InviteAcceptResult =
  | "ok"
  | "invalid_username"
  | "invalid_password"
  | "username_taken"
  | "used"
  | "expired"
  | "not_found"
  | "rate_limited"
  | "error";

/** POST /invites/:token/accept: creates the account and signs it in (httpOnly session cookie) */
export async function acceptInvite(
  token: string,
  username: string,
  password: string,
): Promise<InviteAcceptResult> {
  let response: Response;
  try {
    response = await apiFetch(
      `/invites/${encodeURIComponent(token)}/accept`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      },
      { ignoreUnauthorized: true },
    );
  } catch {
    return "error";
  }
  if (response.ok) {
    return "ok";
  }
  if (response.status === 429) {
    return "rate_limited";
  }
  const error = (await response.json().catch(() => null))?.error;
  switch (error) {
    case "invalid_username":
    case "invalid_password":
    case "username_taken":
      return error;
    case "invite_used":
      return "used";
    case "invite_expired":
      return "expired";
    case "invite_not_found":
      return "not_found";
  }
  return "error";
}

/** Platform owner: POST /admin/invites. Returns the link to share (built for this page's origin). */
export async function createInviteLink(
  origin: string = window.location.origin,
  opts: { note?: string; expiresInDays?: number } = {},
): Promise<{ url: string; expiresAt: number }> {
  const hasOpts = opts.note !== undefined || opts.expiresInDays !== undefined;
  const response = await apiFetch(
    "/admin/invites",
    hasOpts
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(opts),
        }
      : { method: "POST" },
  );
  if (!response.ok) {
    throw new Error(`Couldn't create an invite (${response.status})`);
  }
  const data = (await response.json()) as { token: string; expiresAt: number };
  return { url: `${origin}/invite/${data.token}`, expiresAt: data.expiresAt };
}

/** Usernames: 3–32 of letters, digits, _ . - (mirrors server/utils/users.ts) */
export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const PASSWORD_MIN = 8;

/**
 * Reads a room password from a "#pw=..." link fragment (the fragment never reaches the server) and removes it from
 * the address bar, so it doesn't linger in history or get copied along. Undefined when there is none.
 */
export function takePasswordFromHash(
  loc: Pick<Location, "hash" | "pathname" | "search"> = window.location,
  history: Pick<History, "replaceState" | "state"> = window.history,
): string | undefined {
  if (!loc.hash.startsWith("#")) {
    return undefined;
  }
  const params = new URLSearchParams(loc.hash.slice(1));
  const pw = params.get("pw");
  if (pw === null) {
    return undefined;
  }
  params.delete("pw");
  const rest = params.toString();
  history.replaceState(
    history.state,
    "",
    loc.pathname + loc.search + (rest ? "#" + rest : ""),
  );
  return pw || undefined;
}

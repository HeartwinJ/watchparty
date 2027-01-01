// The whole client (every page, the login, the router) against a small stand-in for the server that remembers who is
// signed in, which rooms exist and their passwords, and which invite and reset links still work. Answers follow
// docs/api.md.
import { act, render, waitFor } from "@testing-library/react";
import { notifications } from "@mantine/notifications";
import { expect, vi } from "vitest";
import { WatchParty } from "../WatchParty";
import { getOrCreateClientId } from "../utils/utils";
import { installMatchMedia, installMediaDevices } from "./browserFakes";
import {
  installHttp,
  status,
  type FakeRequest,
  type Handler,
} from "./fakeHttp";
import { resetSockets, sockets } from "./fakeSocket";
import { hostState } from "./roomHarness";

interface Account {
  username: string;
  password: string;
  platformOwner?: boolean;
  disabled?: boolean;
}
interface Room {
  title?: string;
  /** null: open to anyone with the link */
  password: string | null;
  /** Its host's username */
  host?: string;
}

export const user = (a: Account): SessionUser => ({
  id: `id-${a.username}`,
  username: a.username,
  platformOwner: Boolean(a.platformOwner),
});
export const OWNER: Account = {
  username: "olga",
  password: "olga-password",
  platformOwner: true,
};
export const MEMBER: Account = { username: "sam", password: "sams-password" };

const link = (state: string | undefined) => state ?? "not_found";

export async function openApp(
  path: string,
  opts: {
    /** Signed in as (an entry of `accounts`) */
    as?: Account | null;
    open?: boolean;
    accounts?: Account[];
    rooms?: Record<string, Room>;
    /** Rooms this browser already joined as a guest */
    guestOf?: string[];
    /** Invite and reset links by token: "valid", "used" or "expired" */
    invites?: Record<string, string>;
    resets?: Record<string, string>;
    http?: Record<string, Handler>;
  } = {},
) {
  const server = {
    accounts: opts.accounts ?? [OWNER, MEMBER],
    me: opts.as ?? null,
    rooms: new Map(Object.entries(opts.rooms ?? {})),
    guestOf: new Set(opts.guestOf ?? []),
    invites: { ...opts.invites },
    resets: { ...opts.resets },
  };
  const signedIn =
    (answer: (req: FakeRequest) => unknown) => (req: FakeRequest) =>
      opts.open || server.me
        ? answer(req)
        : status(401, { error: "unauthorized" });
  const roomOf = (id: string) => server.rooms.get(id);
  const http = installHttp({
    "GET /session": () => ({
      authRequired: !opts.open,
      authenticated: Boolean(opts.open || server.me),
      user: opts.open
        ? { id: "owner", username: "owner", platformOwner: true }
        : server.me && user(server.me),
      guestRooms: [...server.guestOf],
    }),
    "POST /login": ({ body }) => {
      const found = server.accounts.find(
        (a) => a.username === body.username && a.password === body.password,
      );
      if (!found) {
        return status(401, { error: "invalid_credentials" });
      }
      if (found.disabled) {
        return status(403, { error: "account_disabled" });
      }
      server.me = found;
      return { ok: true };
    },
    "POST /logout": () => {
      server.me = null;
      return { ok: true };
    },
    "GET /rooms/:id/info": ({ params }) => {
      const room = roomOf(params.id);
      return room
        ? {
            title: room.title ?? "",
            passwordRequired: room.password !== null,
            schedule: null,
          }
        : status(404, { error: "not_found" });
    },
    "POST /rooms/:id/join": ({ params, body }) => {
      const room = roomOf(params.id);
      if (!room) {
        return status(404, { error: "not_found" });
      }
      if (room.password !== null && room.password !== body.password) {
        return status(401, { error: "invalid_password" });
      }
      server.guestOf.add(params.id);
      return { ok: true };
    },
    "GET /invites/:token": ({ params }) => {
      const state = link(server.invites[params.token]);
      return state === "valid"
        ? { ok: true }
        : status(404, { error: `invite_${state}` });
    },
    "POST /invites/:token/accept": ({ params, body }) => {
      if (server.accounts.some((a) => a.username === body.username)) {
        return status(409, { error: "username_taken" });
      }
      const account = { username: body.username, password: body.password };
      server.accounts = [...server.accounts, account];
      server.invites[params.token] = "used";
      server.me = account;
      return { ok: true };
    },
    "GET /passwordReset/:token": ({ params }) => {
      const state = link(server.resets[params.token]);
      return state === "valid"
        ? { username: MEMBER.username }
        : status(404, { state });
    },
    "POST /passwordReset/:token": ({ params, body }) => {
      server.accounts = server.accounts.map((a) =>
        a.username === MEMBER.username ? { ...a, password: body.password } : a,
      );
      server.resets[params.token] = "used";
      return { ok: true };
    },
    "POST /createRoom": signedIn(() => {
      const id = `new-room-${server.rooms.size + 1}`;
      server.rooms.set(id, { password: "fresh", host: server.me?.username });
      return { name: `/${id}` };
    }),
    "GET /generateName": () => new Response("Quiet Heron"),
    "GET /rooms/mine": signedIn(() => {
      const hosted = [...server.rooms]
        .filter(([, r]) => r.host === server.me?.username)
        .map(([roomId, r]) => ({ roomId, title: r.title ?? "" }));
      return { hosted, joined: [], hostedTotal: hosted.length, limit: null };
    }),
    "GET /explore": signedIn(() => ({ hero: [], rows: [] })),
    "GET /history": signedIn(() => []),
    "GET /history/series": signedIn(() => []),
    "GET /watchlist": signedIn(() => []),
    "GET /addon/status": { streams: false },
    "GET /iceServers": [],
    ...opts.http,
  });
  resetSockets();
  installMediaDevices();
  installMatchMedia();
  notifications.clean();
  document.body.innerHTML = "";
  window.history.pushState(null, "", path);
  const view = render(<WatchParty />);

  const id = () => window.location.pathname.split("/")[2];
  return {
    ...view,
    server,
    http,
    /** The newest socket once the room page opened it */
    socket: async () => {
      await waitFor(() => expect(sockets.at(-1)).toBeTruthy());
      return sockets.at(-1)!;
    },
    /** The server lets the newest socket in, with this browser's role in the room */
    connect: async (host: Partial<HostState> = {}) => {
      await waitFor(() => expect(sockets.at(-1)?.connected).toBe(false));
      const s = sockets.at(-1)!;
      const room = roomOf(id());
      const isHost = Boolean(server.me && room?.host === server.me.username);
      const canControl = Boolean(
        opts.open || isHost || server.me?.platformOwner,
      );
      await act(async () => {
        s.receive("connect");
        s.receive("REC:host", hostState(host));
        s.receive("REC:nameMap", {});
        s.receive("chatinit", []);
        s.receive("playlist", []);
        s.receive("REC:roomAccess", {
          enabled: room?.password != null,
          ...(canControl ? { password: room?.password } : {}),
        });
        s.receive("REC:roomHost", { isHost, canControl });
        s.receive("REC:callState", { members: [] });
        s.receive("roster", [{ id: getOrCreateClientId() }]);
      });
      return s;
    },
  };
}

/** happy-dom never fires these; the room page asks for both */
export const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
};

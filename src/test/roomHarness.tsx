// The room page's client against a fake server: the real useRoom (and with `openRoomPage` the real App) over a fake
// socket, a fake HTTP side, a browser-like <video> and fake devices. Connecting sends what server/room.ts sends each
// role, in its order.
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { expect, vi } from "vitest";
import type React from "react";
import { App } from "../components/App/App";
import { AuthContext } from "../components/AuthGate/AuthGate";
import { useRoom, type Room } from "../components/App/hooks/useRoom";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "../components/App/socketEvents";
import { createInitialRoomState } from "../components/App/roomState";
import { getOrCreateClientId } from "../utils/utils";
import { fakeVideo, installMediaDevices } from "./browserFakes";
import { installHttp, type Handler } from "./fakeHttp";
import { resetSockets, sockets } from "./fakeSocket";

/**
 * Who's looking: "host" and "platformOwner" (not the host) have the room controls, "member" is another account,
 * "guest" is anonymous, "ghost" is the platform owner inspecting the room, "open" is anyone while auth is off.
 */
export type Role =
  "host" | "platformOwner" | "member" | "guest" | "ghost" | "open";

export const ROOM = "brave-otter";
export const PASSWORD = "otter-maple-42";
export const MOVIE = "https://media.example.com/movie.mp4";

export const hostState = (patch: Partial<HostState> = {}): HostState => ({
  video: "",
  videoTS: 0,
  subtitle: "",
  paused: false,
  playbackRate: 1,
  loop: false,
  subtitleOffset: 0,
  subtitleScale: 1,
  ...patch,
});

const platform = (role: Role) =>
  role === "platformOwner" || role === "ghost" || role === "open";
const controls = (role: Role) => role === "host" || platform(role);

export interface OpenOptions {
  role?: Role;
  roomId?: string;
  /** REC:host on connecting */
  host?: Partial<HostState>;
  /** The others in the room (ids; "bob" is called Bob) */
  others?: string[];
  http?: Record<string, Handler>;
  /** false: stop before the socket connects */
  connect?: boolean;
}

const named = (id: string) => id[0].toUpperCase() + id.slice(1);

function wrapper(role: Role, roomAccessLost: () => void, login: () => void) {
  const guest = role === "guest";
  const value = {
    authRequired: role !== "open",
    role: guest ? ("guest" as const) : ("account" as const),
    user: guest
      ? null
      : role === "open"
        ? { id: "owner", username: "owner", platformOwner: true }
        : { id: "u1", username: "sam", platformOwner: platform(role) },
    logout: async () => {},
    login,
    roomAccessLost,
  };
  return ({ children }: { children: React.ReactNode }) => (
    <MantineProvider env="test">
      <Notifications />
      <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    </MantineProvider>
  );
}

async function start<T extends { unmount: () => void }>(
  opts: OpenOptions,
  mount: (wrapper: React.ComponentType<{ children: React.ReactNode }>) => T,
  beforeSocket?: (mounted: T) => Promise<unknown>,
) {
  const { role = "host", others = ["bob"] } = opts;
  resetSockets();
  notifications.clean();
  const devices = installMediaDevices();
  const http = installHttp({
    "GET /generateName": () => new Response("Quiet Heron"),
    "GET /ping": () => new Response("pong"),
    "GET /rooms/mine": { hosted: [], joined: [], hostedTotal: 0, limit: null },
    "GET /addon/status": { streams: false },
    "GET /iceServers": [{ urls: "stun:stun.example.com:3478" }],
    // Media the client looks into before playing: unreadable, so the <video> gets the link itself
    "GET https://media.example.com/*": () =>
      new Response(null, { status: 404 }),
    ...opts.http,
  });
  const roomAccessLost = vi.fn();
  const login = vi.fn();
  const mounted = mount(wrapper(role, roomAccessLost, login));
  await beforeSocket?.(mounted);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = () => sockets.at(-1)!;
  const me = getOrCreateClientId();
  const receive = (
    event:
      keyof ServerToClientEvents | "connect" | "disconnect" | "connect_error",
    ...args: unknown[]
  ) =>
    act(async () => {
      if (!socket().listens(event)) {
        // useRoomSocket subscribes to SERVER_EVENTS only: the real client would drop this silently
        throw new Error(`The client doesn't listen to ${event}`);
      }
      socket().receive(event, ...args);
    });
  /** Connects (again) like the server answers a connection of this role */
  const connect = (host: Partial<HostState> = opts.host ?? {}, as = role) =>
    act(async () => {
      const s = socket();
      const initial = createInitialRoomState();
      const people = as === "ghost" ? others : [me, ...others];
      s.receive("connect");
      if (as === "ghost") {
        s.receive("REC:ghost", { active: true });
      }
      s.receive("REC:host", hostState(host));
      s.receive("REC:nameMap", {
        ...Object.fromEntries(others.map((id) => [id, named(id)])),
      });
      s.receive("REC:pictureMap", {});
      s.receive("REC:tsMap", {});
      s.receive("chatinit", []);
      s.receive("playlist", []);
      s.receive("REC:videoMeta", null);
      s.receive("REC:roomSettings", initial.roomSettings);
      s.receive(
        "REC:roomAccess",
        controls(as)
          ? { enabled: true, password: PASSWORD }
          : { enabled: true },
      );
      s.receive("REC:roomHost", {
        isHost: as === "host",
        canControl: controls(as),
      });
      s.receive("REC:sponsorSegments", null);
      s.receive("REC:episodeSegments", null);
      s.receive("REC:schedule", null);
      if (as !== "ghost") {
        if (as !== "guest") {
          s.receive("REC:watchlist", []);
        }
        s.receive("REC:callState", { members: [] });
      }
      s.receive(
        "roster",
        people.map((id) => ({ id })),
      );
    });
  if (opts.connect !== false) {
    await connect();
  }
  return {
    ...mounted,
    socket,
    http,
    devices,
    me,
    receive,
    connect,
    /** The connection drops and socket.io keeps trying */
    drop: (reason = "transport close") => receive("disconnect", reason),
    roomAccessLost,
    login,
    /** What reached the server as `event` (argument lists) */
    sent: (event: keyof ClientToServerEvents) => socket().emits(event),
    clearSent: () => {
      socket().emitted.length = 0;
    },
  };
}

/** The real useRoom without the page around it */
export async function openRoom(
  opts: OpenOptions & {
    /** Runs when the page is there but its socket isn't (hold `autoplay.allowed` back) */
    early?: (room: Room) => unknown;
  } = {},
) {
  document.body.innerHTML = '<video id="leftVideo"></video>';
  const video = fakeVideo(
    document.getElementById("leftVideo") as HTMLVideoElement,
  );
  const { early } = opts;
  const ctx = await start(
    opts,
    (Wrapper) =>
      renderHook(({ roomId }) => useRoom(roomId), {
        wrapper: Wrapper,
        initialProps: { roomId: opts.roomId ?? ROOM },
      }),
    early &&
      ((mounted) =>
        act(async () => {
          await early(mounted.result.current);
        })),
  );
  const room = (): Room => ctx.result.current;
  return {
    ...ctx,
    video,
    room,
    state: () => room().state,
    /** Runs something a person did in the room */
    does: (fn: (room: Room) => unknown) =>
      act(async () => {
        await fn(room());
      }),
    /** The room plays `url` and it has loaded here */
    play: async (host: Partial<HostState> = {}, duration?: number) => {
      const state = hostState({ video: MOVIE, ...host });
      await act(async () => ctx.socket().receive("REC:host", state));
      await waitFor(() => expect(video.el.src).toBe(state.video));
      await act(async () => video.ready(duration));
    },
  };
}
export type OpenRoom = Awaited<ReturnType<typeof openRoom>>;

/** The whole room page (App) */
export async function openRoomPage(
  opts: OpenOptions & { askName?: boolean } = {},
) {
  if (!opts.askName) {
    // Guests are asked for a name once per device
    window.localStorage.setItem("watchparty-name-confirmed", "1");
  }
  document.body.innerHTML = "";
  const roomId = opts.roomId ?? ROOM;
  window.history.replaceState(null, "", `/watch/${roomId}`);
  return start(opts, (Wrapper) =>
    render(<App urlRoomId={roomId} />, { wrapper: Wrapper }),
  );
}

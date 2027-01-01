// Rendering room UI pieces without a socket: `fakeRoom()` builds a `Room` whose commands and actions are mocks and
// whose state is a real `createInitialRoomState()` plus overrides; `renderUi()` wraps in Mantine, auth and RoomUi.
import {
  Children,
  cloneElement,
  isValidElement,
  useLayoutEffect,
  useReducer,
} from "react";
import { act, render } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { vi, type Mock } from "vitest";
import type React from "react";
import { AuthContext } from "../components/AuthGate/AuthGate";
import { RoomUiProvider } from "../components/App/ui/RoomUi";
import { CallVideo } from "../components/App/call/videoStreams";
import type { Room } from "../components/App/hooks/useRoom";
import {
  createInitialRoomState,
  type RoomState,
} from "../components/App/roomState";
import { ROOM_KEYS } from "./roomKeys";

/** Names test tools look up on any object (matchers, pretty-printing, promises, React) */
const PROBES =
  /^(then|toJSON|asymmetricMatch|nodeType|tagName|constructor|@@.*|\$\$typeof|_.*|\d+)$/;

/** One vi.fn() per name in `names`; using any other name throws, so a typo or a renamed command can't pass */
export function mockActions(
  what: string,
  names: readonly string[],
): Record<string, Mock> {
  const fns: Record<string, Mock> = {};
  for (const name of names) {
    fns[name] = vi.fn();
  }
  return new Proxy(fns, {
    get(target, key) {
      if (typeof key === "symbol" || key in target || PROBES.test(key)) {
        return Reflect.get(target, key);
      }
      throw new Error(
        `room.${what} has no "${key}" (see src/test/roomKeys.ts)`,
      );
    },
  });
}

/** Every function property of T is also a Mock of itself */
type Mocked<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? T[K] & Mock<(...args: A) => R>
    : T[K];
};

export type FakeRoom = Room & {
  cmd: Mocked<Room["cmd"]>;
  playlist: Mocked<Room["playlist"]>;
  player: Mocked<Room["player"]>;
  share: Mocked<Room["share"]>;
  subtitles: Mocked<Room["subtitles"]>;
  convert: Mocked<Room["convert"]>;
  call: Mocked<Room["call"]>;
  pick: Mocked<Room["pick"]>;
  store: { get: () => RoomState; set: Mock };
  updateName: Room["updateName"] & Mock<Room["updateName"]>;
  getMediaDisplayName: Room["getMediaDisplayName"] &
    Mock<Room["getMediaDisplayName"]>;
};

const listeners = new WeakMap<object, Set<() => void>>();

/** `store.set` re-renders what renderUi() shows, like the app's store */
export function fakeRoom(
  over: Partial<RoomState> = {},
  extra: Record<string, unknown> = {},
): FakeRoom {
  let state: RoomState = { ...createInitialRoomState(), ...over };
  const store = {
    get: () => state,
    set: vi.fn((patch: any) => {
      const changes = typeof patch === "function" ? patch(state) : patch;
      state = { ...state, ...changes };
      room.state = state;
      listeners.get(room)?.forEach((fn) => fn());
    }),
  };
  const mocks = Object.fromEntries(
    Object.entries(ROOM_KEYS).map(([what, names]) => [
      what,
      mockActions(what, names),
    ]),
  );
  const room: any = {
    state,
    store,
    clientId: "me",
    joinVisibly: vi.fn(),
    socket: undefined,
    chatRef: { current: null },
    ...mocks,
    convert: Object.assign(mocks.convert, { status: null }),
    call: Object.assign(mocks.call, { video: new CallVideo() }),
    showError: vi.fn(),
    updateName: vi.fn(),
    getMediaDisplayName: vi.fn((url: string) => url),
    ...extra,
  };
  listeners.set(room, new Set());
  return room as FakeRoom;
}

/** The fakeRoom()s among the props of `node` and its children */
function roomsIn(node: React.ReactNode, found = new Set<object>()) {
  Children.forEach(node, (child) => {
    if (isValidElement<Record<string, any>>(child)) {
      if (child.props.room && listeners.has(child.props.room)) {
        found.add(child.props.room);
      }
      roomsIn(child.props.children, found);
    }
  });
  return found;
}
/** The same elements again, each with a new `room` object as useRoom returns one per render */
function withFreshRooms(node: React.ReactNode): React.ReactNode {
  return Children.map(node, (child) => {
    if (!isValidElement<Record<string, any>>(child)) {
      return child;
    }
    const { room, children } = child.props;
    const fresh = room && listeners.has(room) ? { room: { ...room } } : {};
    return typeof children === "function" || children === undefined
      ? cloneElement(child, fresh)
      : cloneElement(child, fresh, withFreshRooms(children));
  });
}
/** Renders its children again whenever a fakeRoom() in them changes */
function Live({ children }: { children: React.ReactNode }) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    const rooms = [...roomsIn(children)];
    const notify = () => act(() => rerender());
    rooms.forEach((r) => listeners.get(r)!.add(notify));
    return () => rooms.forEach((r) => listeners.get(r)!.delete(notify));
  }, [children]);
  return <>{withFreshRooms(children)}</>;
}

/**
 * Test shorthand for who's looking at the room: "owner" = a signed-in host (room controls), "member" = signed in but
 * not the host, "guest" = anonymous. Spread into fakeRoom()'s state for the room controls (REC:roomHost).
 */
export type TestRole = "owner" | "member" | "guest";
export function hostState(role: TestRole = "owner"): Partial<RoomState> {
  return role === "owner"
    ? { roomHost: { isHost: true, canControl: true } }
    : { roomHost: { isHost: false, canControl: false } };
}

export interface RenderUiOptions {
  role?: TestRole;
  user?: SessionUser | null;
  authRequired?: boolean;
  /** Wrap in RoomUiProvider (default true) */
  roomUi?: boolean;
  logout?: () => Promise<void>;
  login?: () => void;
  roomAccessLost?: (roomId: string, reason: string) => void;
}

export function Providers({
  children,
  role = "owner",
  user = role === "guest"
    ? null
    : { id: "u1", username: "sam", platformOwner: false },
  authRequired = true,
  roomUi = true,
  logout = async () => {},
  login = () => {},
  roomAccessLost = () => {},
}: RenderUiOptions & { children: React.ReactNode }) {
  return (
    <MantineProvider env="test">
      <Notifications />
      <AuthContext.Provider
        value={
          {
            authRequired,
            role: role === "guest" ? "guest" : "account",
            user,
            logout,
            login,
            roomAccessLost,
          } as any
        }
      >
        {roomUi ? <RoomUiProvider>{children}</RoomUiProvider> : children}
      </AuthContext.Provider>
    </MantineProvider>
  );
}

/** render() inside MantineProvider (env="test": no transitions), Notifications, AuthContext and RoomUiProvider */
export function renderUi(ui: React.ReactElement, opts: RenderUiOptions = {}) {
  const result = render(ui, {
    wrapper: ({ children }) => (
      <Providers {...opts}>
        <Live>{children}</Live>
      </Providers>
    ),
  });
  return result;
}

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";
import { Button, Loader, PasswordInput, TextInput } from "@mantine/core";
import {
  IconAlertTriangle,
  IconClock,
  IconLock,
  IconUser,
  IconWifiOff,
} from "@tabler/icons-react";
import { onUnauthorized } from "../../utils/api";
import {
  authReducer,
  authView,
  fetchSession,
  initialAuthState,
  loginWithDetails,
  logout,
  takePasswordFromHash,
  type LoginResult,
  type RoomAccessLossReason,
} from "../../utils/auth";
import { matchRoute, navigate, useRoute } from "../../router";
import { StatusPage, statusStyles } from "../StatusPage/StatusPage";
import { formatCountdown, useCountdown } from "./countdown";
import { RoomJoinScreen } from "./RoomJoinScreen";
import { InvitePage } from "./InvitePage";
import { ResetPassword } from "../ResetPassword/ResetPassword";
import styles from "./AuthGate.module.css";

export { formatCountdown };

interface AuthContextValue {
  // Whether this server requires accounts (controls whether "Log out" is shown)
  authRequired: boolean;
  /**
   * Account: signed in (or auth off), can use Home, history and create rooms. Guest: anonymous, has access to this
   * one room only. Room controls depend on the room's host (REC:roomHost), not on this.
   */
  role: "account" | "guest";
  /** The signed-in account (in open mode, a synthetic platform owner); null for guests */
  user: SessionUser | null;
  logout: () => Promise<void>;
  /** Guests: show the account login (on a room page, "Back to the room" returns; logging in reopens it) */
  login: () => void;
  /** The server took this guest's access to the room away (kicked, password changed) */
  roomAccessLost: (roomId: string, reason: RoomAccessLossReason) => void;
}

export const AuthContext = createContext<AuthContextValue>({
  authRequired: false,
  role: "account",
  user: null,
  logout: async () => {},
  login: () => {},
  roomAccessLost: () => {},
});

export const useAuth = () => useContext(AuthContext);

const watchRoomId = (pathname: string) => {
  const route = matchRoute(pathname);
  return route.name === "watch" ? route.roomId : null;
};

interface LinkPassword {
  roomId: string;
  password: string;
}
/** Reads a "#pw=" room password from the address bar and removes it from there */
function readLinkPassword(): LinkPassword | null {
  const roomId = watchRoomId(window.location.pathname);
  const password = takePasswordFromHash();
  return roomId && password ? { roomId, password } : null;
}
// The one the page was opened with, read once per page load
let linkPassword: LinkPassword | null | undefined;
function takeLinkPassword() {
  if (linkPassword === undefined) {
    linkPassword = readLinkPassword();
  }
  return linkPassword;
}
/** For tests */
export function resetLinkPassword() {
  linkPassword = undefined;
}

/**
 * Checks GET /session on load. Accounts see the app; on a room page, guests of that room see the room and anyone else
 * sees the room password screen; /invite/:token and /reset/:token are open to everyone; every other page needs the login.
 */
export const AuthGate = ({ children }: { children: React.ReactNode }) => {
  const [state, dispatch] = useReducer(authReducer, initialAuthState);
  const route = useRoute();
  const roomId = route.name === "watch" ? route.roomId : null;
  // Strip "#pw=" right away, before anything else renders. `n` goes up with every link opened in this tab
  const [fromLink, setFromLink] = useState(() => ({
    link: takeLinkPassword(),
    n: 0,
  }));
  useEffect(() => {
    // An invite link pasted into a tab that's already on this room only changes the fragment: no page load
    const onHashChange = () => {
      const link = readLinkPassword();
      if (link) {
        linkPassword = link;
        setFromLink(({ n }) => ({ link, n: n + 1 }));
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (state.status !== "loading") {
      return;
    }
    let cancelled = false;
    fetchSession().then(
      (session) => !cancelled && dispatch({ type: "session", session }),
      (e) => {
        console.error(e);
        !cancelled && dispatch({ type: "sessionError" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [state.status]);

  // Back online after the offline card: try again by itself
  useEffect(() => {
    if (state.status !== "error") {
      return;
    }
    const retry = () => dispatch({ type: "retry" });
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state.status]);

  useEffect(
    () =>
      onUnauthorized(() =>
        dispatch({
          type: "unauthorized",
          roomId: watchRoomId(window.location.pathname),
        }),
      ),
    [],
  );

  const doLogout = useCallback(async () => {
    await logout();
    dispatch({ type: "logout" });
  }, []);
  const login = useCallback(
    () => dispatch({ type: "showLogin", show: true }),
    [],
  );
  const roomAccessLost = useCallback(
    (lostRoomId: string, reason: RoomAccessLossReason) =>
      dispatch({ type: "roomAccessLost", roomId: lostRoomId, reason }),
    [],
  );

  const view = authView(state, roomId);
  const authRequired = state.status === "ready" && state.authRequired;
  const role = view.kind === "app" ? view.role : "account";
  const user = state.status === "ready" ? state.user : null;
  const context = useMemo(
    () => ({
      authRequired,
      role,
      user,
      logout: doLogout,
      login,
      roomAccessLost,
    }),
    [authRequired, role, user, doLogout, login, roomAccessLost],
  );

  if (route.name === "reset") {
    // Open to everyone: it's for people who can't log in
    return <ResetPassword token={route.token} />;
  }
  if (route.name === "invite") {
    // Open to everyone: creating the account signs it in
    return (
      <InvitePage
        token={route.token}
        onDone={() => {
          navigate("/", { replace: true });
          dispatch({ type: "loginSuccess" });
        }}
      />
    );
  }

  switch (view.kind) {
    case "loading":
      return (
        <StatusPage>
          <div className={statusStyles.center} role="status">
            <Loader size="sm" />
            Connecting…
          </div>
        </StatusPage>
      );
    case "error":
      if (!navigator.onLine) {
        // The service worker opened the stored app shell without a connection
        return (
          <StatusPage
            icon={<IconWifiOff size={22} color="var(--wp-text-2)" />}
            title="You're offline"
            actions={
              <Button onClick={() => dispatch({ type: "retry" })}>Retry</Button>
            }
          >
            <p className={statusStyles.text}>
              WatchParty needs a connection to watch together. It'll pick up
              again when you're back online.
            </p>
          </StatusPage>
        );
      }
      return (
        <StatusPage
          icon={<IconAlertTriangle size={22} color="var(--wp-danger)" />}
          title="Couldn't reach the server"
          actions={
            <Button onClick={() => dispatch({ type: "retry" })}>Retry</Button>
          }
        >
          <p className={statusStyles.text}>
            Check your connection and try again.
          </p>
        </StatusPage>
      );
    case "login":
      return (
        <LoginScreen
          onSuccess={() => dispatch({ type: "loginSuccess" })}
          onUseRoomPassword={
            view.roomId
              ? () => dispatch({ type: "showLogin", show: false })
              : undefined
          }
          inRoom={
            !!view.roomId &&
            state.status === "ready" &&
            state.guestRooms.includes(view.roomId)
          }
        />
      );
    case "roomJoin":
      return (
        <RoomJoinScreen
          // A new link starts over and joins with its password
          key={`${view.roomId}/${fromLink.n}`}
          roomId={view.roomId}
          lost={view.lost}
          linkPassword={
            fromLink.link?.roomId === view.roomId
              ? fromLink.link.password
              : undefined
          }
          onJoined={() => dispatch({ type: "roomJoined", roomId: view.roomId })}
          onOwnerLogin={() => dispatch({ type: "showLogin", show: true })}
        />
      );
    case "app":
      return (
        <AuthContext.Provider value={context}>{children}</AuthContext.Provider>
      );
  }
};

const errorMessages: Record<
  Exclude<LoginResult, "ok" | "rate_limited">,
  string
> = {
  invalid_credentials: "Wrong username or password. Try again.",
  disabled: "This account is disabled. Ask the owner of this instance.",
  error: "Couldn't log in. Check your connection and try again.",
};

/** The account login form: inline errors with a shake, and a countdown after too many attempts (429). */
export const LoginScreen = ({
  onSuccess,
  onUseRoomPassword,
  inRoom = false,
}: {
  onSuccess: () => void;
  /** On a room page: go back to the room password screen (or the room itself, see inRoom) */
  onUseRoomPassword?: () => void;
  /** A guest of this room came from its ⋯ menu: the way back goes straight into the room */
  inRoom?: boolean;
}) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const secondsLeft = useCountdown(lockedUntil);
  const locked = secondsLeft > 0;
  const ready = Boolean(username.trim() && password);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || submitting || locked) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const { result, retryAfterSec } = await loginWithDetails(
      username.trim(),
      password,
    );
    setSubmitting(false);
    if (result === "ok") {
      onSuccess();
    } else if (result === "rate_limited") {
      setLockedUntil(Date.now() + (retryAfterSec ?? 60) * 1000);
    } else {
      setError(errorMessages[result]);
      setShakeKey((k) => k + 1);
    }
  };

  return (
    <StatusPage glow brand>
      <h1 className={statusStyles.title}>Welcome back</h1>
      <p className={statusStyles.text}>
        This is a private instance. Log in with your account.
      </p>
      <form className={styles.form} onSubmit={onSubmit} noValidate>
        <div
          key={shakeKey}
          className={shakeKey ? statusStyles.shake : undefined}
        >
          <TextInput
            label="Username"
            placeholder="Username"
            size="md"
            mb="sm"
            leftSection={<IconUser size={16} />}
            value={username}
            onChange={(e) => {
              setUsername(e.currentTarget.value);
              setError(null);
            }}
            disabled={locked}
            autoFocus
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
          />
          <PasswordInput
            label="Password"
            placeholder="Password"
            size="md"
            leftSection={<IconLock size={16} />}
            value={password}
            onChange={(e) => {
              setPassword(e.currentTarget.value);
              setError(null);
            }}
            error={error}
            disabled={locked}
            autoComplete="current-password"
            visibilityToggleButtonProps={{
              "aria-label": "Show or hide password",
              tabIndex: 0,
            }}
          />
        </div>
        {locked && (
          <div className={styles.alert} role="alert">
            <IconClock
              size={18}
              className={styles.alertIcon}
              aria-hidden="true"
            />
            <div>
              <b>Too many attempts</b>
              Try again in{" "}
              <span className={styles.mono}>
                {formatCountdown(secondsLeft)}
              </span>
              .
            </div>
          </div>
        )}
        <Button
          type="submit"
          size="md"
          fullWidth
          loading={submitting}
          disabled={!ready || locked}
        >
          Log in
        </Button>
        {onUseRoomPassword && (
          <div className={styles.switchRow}>
            <button
              type="button"
              className={styles.linkButton}
              onClick={onUseRoomPassword}
            >
              {inRoom
                ? "Back to the room"
                : "Have a room password? Join the room"}
            </button>
          </div>
        )}
      </form>
    </StatusPage>
  );
};

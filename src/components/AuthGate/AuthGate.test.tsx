import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";

vi.mock("../ResetPassword/ResetPassword", () => ({
  ResetPassword: ({ token }: { token: string }) => <div>reset {token}</div>,
}));
import { installHttp, status } from "../../test/fakeHttp";
import { notifyUnauthorized } from "../../utils/api";
import type { JoinResult, LoginOutcome, RoomInfo } from "../../utils/auth";
import {
  AuthGate,
  formatCountdown,
  LoginScreen,
  resetLinkPassword,
  useAuth,
} from "./AuthGate";

// What the server says; the real utils/auth.ts asks and reads the answers
const mockedSession = vi.fn<() => Promise<Record<string, unknown>>>();
const mockedLogin =
  vi.fn<(username: string, password: string) => Promise<LoginOutcome>>();
const mockedInfo = vi.fn<(roomId: string) => Promise<Partial<RoomInfo>>>();
const mockedJoin =
  vi.fn<
    (
      roomId: string,
      password?: string,
    ) => Promise<{ result: JoinResult; retryAfterSec?: number }>
  >();
const CODES: Record<string, number> = {
  invalid_credentials: 401,
  disabled: 403,
  invalid_password: 401,
  kicked: 403,
  not_found: 404,
  rate_limited: 429,
  error: 500,
};
const answer = (r: { result: string; retryAfterSec?: number }) =>
  r.result === "ok"
    ? { ok: true }
    : status(CODES[r.result], {
        error: r.result,
        retryAfter: r.retryAfterSec,
      });
beforeEach(() => {
  for (const fn of [mockedSession, mockedLogin, mockedInfo, mockedJoin]) {
    fn.mockReset();
  }
  installHttp({
    "GET /session": () => mockedSession(),
    "POST /login": async ({ body }) =>
      answer(await mockedLogin(body.username, body.password)),
    "GET /rooms/:id/info": ({ params }) => mockedInfo(params.id),
    "POST /rooms/:id/join": async ({ params, body }) =>
      answer(await mockedJoin(params.id, body.password)),
  });
});

const wrap = (ui: React.ReactNode) =>
  render(<MantineProvider>{ui}</MantineProvider>);

const typePassword = (value: string, username = "sam") => {
  fireEvent.change(screen.getByLabelText("Username", { selector: "input" }), {
    target: { value: username },
  });
  fireEvent.change(screen.getByLabelText("Password", { selector: "input" }), {
    target: { value },
  });
};

const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  });
};

const SAM = { id: "u1", username: "sam", platformOwner: false };
const signedIn = {
  authenticated: true,
  authRequired: true,
  user: SAM,
  guestRooms: [],
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
  resetLinkPassword();
});

describe("LoginScreen", () => {
  it("disables Log in until a username and password are typed", () => {
    wrap(<LoginScreen onSuccess={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Log in" });
    expect(button.hasAttribute("disabled")).toBe(true);
    typePassword("x", "  ");
    expect(button.hasAttribute("disabled")).toBe(true);
    typePassword("x");
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("calls onSuccess after a good password", async () => {
    mockedLogin.mockResolvedValue({ result: "ok" });
    const onSuccess = vi.fn();
    wrap(<LoginScreen onSuccess={onSuccess} />);
    typePassword("hunter2", " sam ");
    await submit();
    expect(mockedLogin).toHaveBeenCalledWith("sam", "hunter2");
    expect(onSuccess).toHaveBeenCalled();
  });

  it("shows an inline error for a wrong password, cleared when typing", async () => {
    mockedLogin.mockResolvedValue({ result: "invalid_credentials" });
    wrap(<LoginScreen onSuccess={vi.fn()} />);
    typePassword("nope");
    await submit();
    const message = "Wrong username or password. Try again.";
    expect(screen.getByText(message)).toBeTruthy();
    typePassword("nope2");
    expect(screen.queryByText(message)).toBeNull();
  });

  it("says when the account is disabled", async () => {
    mockedLogin.mockResolvedValue({ result: "disabled" });
    wrap(<LoginScreen onSuccess={vi.fn()} />);
    typePassword("pw");
    await submit();
    expect(screen.getByText(/This account is disabled/)).toBeTruthy();
  });

  it("locks the form with a countdown when rate limited", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    mockedLogin.mockResolvedValue({ result: "rate_limited", retryAfterSec: 3 });
    wrap(<LoginScreen onSuccess={vi.fn()} />);
    typePassword("x");
    await submit();
    expect(screen.getByRole("alert").textContent).toContain(
      "Too many attempts",
    );
    expect(screen.getByRole("alert").textContent).toContain("0:03");
    expect(
      screen.getByRole("button", { name: "Log in" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      (
        screen.getByLabelText("Password", {
          selector: "input",
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole("alert").textContent).toContain("0:02");
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Log in" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("formats the countdown", () => {
    expect(formatCountdown(42)).toBe("0:42");
    expect(formatCountdown(61)).toBe("1:01");
    expect(formatCountdown(-1)).toBe("0:00");
  });
});

describe("AuthGate", () => {
  const Child = () => {
    const { authRequired } = useAuth();
    return <div>app content {String(authRequired)}</div>;
  };

  it("shows the app when no password is required", async () => {
    mockedSession.mockResolvedValue({
      authenticated: false,
      authRequired: false,
    });
    wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
    expect(await screen.findByText("app content false")).toBeTruthy();
  });

  it("shows the password-reset page without a login", async () => {
    mockedSession.mockResolvedValue({
      authenticated: false,
      authRequired: true,
    });
    window.history.replaceState(null, "", "/reset/abc");
    wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
    expect(await screen.findByText("reset abc")).toBeTruthy();
    expect(screen.queryByText("Welcome back")).toBeNull();
  });

  it("shows the login form, then the app after logging in", async () => {
    mockedSession.mockResolvedValueOnce({
      authenticated: false,
      authRequired: true,
    });
    mockedSession.mockResolvedValueOnce(signedIn);
    mockedLogin.mockResolvedValue({ result: "ok" });
    wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
    expect(await screen.findByText("Welcome back")).toBeTruthy();
    typePassword("pw");
    await submit();
    expect(await screen.findByText("app content true")).toBeTruthy();
  });

  it("offers a retry when the server can't be reached", async () => {
    mockedSession.mockRejectedValueOnce(new Error("offline"));
    mockedSession.mockResolvedValueOnce(signedIn);
    vi.spyOn(console, "error").mockImplementation(() => {});
    wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
    expect(await screen.findByText("Couldn't reach the server")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(await screen.findByText("app content true")).toBeTruthy();
  });

  it("shows the offline card and tries again when the connection is back", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    mockedSession.mockRejectedValueOnce(new Error("offline"));
    mockedSession.mockRejectedValueOnce(new Error("offline"));
    mockedSession.mockResolvedValueOnce(signedIn);
    vi.spyOn(console, "error").mockImplementation(() => {});
    wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
    expect(await screen.findByText("You're offline")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(await screen.findByText("You're offline")).toBeTruthy();
    onLine.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText("app content true")).toBeTruthy();
  });
});

describe("AuthGate on a room page (guests)", () => {
  const Child = () => {
    const { role, roomAccessLost, login } = useAuth();
    return (
      <div>
        <span>room as {role}</span>
        <button onClick={login}>log in</button>
        <button onClick={() => roomAccessLost("brave-otter-sings", "kicked")}>
          kick me
        </button>
      </div>
    );
  };
  const renderRoom = (path = "/watch/brave-otter-sings") => {
    window.history.replaceState(null, "", path);
    resetLinkPassword();
    return wrap(
      <AuthGate>
        <Child />
      </AuthGate>,
    );
  };
  const stranger = { authenticated: false, authRequired: true, guestRooms: [] };

  it("shows the room password screen, then the room as a guest", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({
      title: "Movie night",
      passwordRequired: true,
    });
    mockedJoin.mockResolvedValueOnce({ result: "invalid_password" });
    mockedJoin.mockResolvedValueOnce({ result: "ok" });
    renderRoom();
    expect(await screen.findByText("Join Movie night")).toBeTruthy();
    const input = () =>
      screen.getByLabelText("Room password", { selector: "input" });
    fireEvent.change(input(), { target: { value: "nope" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Join room" }));
    });
    expect(await screen.findByText("Wrong password. Try again.")).toBeTruthy();
    fireEvent.change(input(), { target: { value: "otter-maple-42" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Join room" }));
    });
    expect(mockedJoin).toHaveBeenLastCalledWith(
      "brave-otter-sings",
      "otter-maple-42",
    );
    expect(await screen.findByText("room as guest")).toBeTruthy();
  });

  it("falls back to the generated name when the room has no title", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    renderRoom();
    expect(await screen.findByText("Join Brave otter sings")).toBeTruthy();
  });

  it("joins an open room without asking", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: false });
    mockedJoin.mockResolvedValue({ result: "ok" });
    renderRoom();
    expect(await screen.findByText("room as guest")).toBeTruthy();
    expect(mockedJoin).toHaveBeenCalledWith("brave-otter-sings", undefined);
  });

  it("uses a #pw= link password and strips it from the address bar", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    mockedJoin.mockResolvedValue({ result: "ok" });
    renderRoom("/watch/brave-otter-sings#pw=otter-maple-42");
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/watch/brave-otter-sings");
    expect(await screen.findByText("room as guest")).toBeTruthy();
    expect(mockedJoin).toHaveBeenCalledWith(
      "brave-otter-sings",
      "otter-maple-42",
    );
  });

  it("uses a #pw= link pasted into a tab that's already on the join screen", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    renderRoom();
    expect(await screen.findByLabelText(/Room password/)).toBeTruthy();
    const paste = async (hash: string) => {
      await act(async () => {
        window.history.replaceState(null, "", hash);
        window.dispatchEvent(new Event("hashchange"));
      });
    };
    mockedJoin.mockResolvedValueOnce({ result: "invalid_password" });
    await paste("#pw=old-password");
    expect(window.location.hash).toBe("");
    expect(
      await screen.findByText(/The password in your link didn't work/),
    ).toBeTruthy();
    // Another fragment changes nothing
    await paste("#top");
    expect(mockedJoin).toHaveBeenCalledTimes(1);

    mockedJoin.mockResolvedValueOnce({ result: "ok" });
    await paste("#pw=otter-maple-42");
    expect(window.location.hash).toBe("");
    expect(mockedJoin).toHaveBeenLastCalledWith(
      "brave-otter-sings",
      "otter-maple-42",
    );
    expect(await screen.findByText("room as guest")).toBeTruthy();
    // In the room already: only the address bar is cleaned
    await paste("#pw=otter-maple-42");
    expect(window.location.hash).toBe("");
    expect(mockedJoin).toHaveBeenCalledTimes(2);
  });

  it("says so when the link's password is wrong", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    mockedJoin.mockResolvedValue({ result: "invalid_password" });
    renderRoom("/watch/brave-otter-sings#pw=old-password");
    expect(
      await screen.findByText(/The password in your link didn't work/),
    ).toBeTruthy();
  });

  it("counts down after too many attempts", async () => {
    mockedSession.mockResolvedValue(stranger);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    mockedJoin.mockResolvedValue({ result: "rate_limited", retryAfterSec: 90 });
    renderRoom();
    fireEvent.change(
      await screen.findByLabelText("Room password", { selector: "input" }),
      { target: { value: "x" } },
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Join room" }));
    });
    expect(await screen.findByText("Too many attempts")).toBeTruthy();
    expect(screen.getByText("1:30")).toBeTruthy();
  });

  it("a guest of the room goes straight in; kicked shows the removed screen", async () => {
    mockedSession.mockResolvedValue({
      ...stranger,
      guestRooms: ["brave-otter-sings"],
    });
    renderRoom();
    expect(await screen.findByText("room as guest")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "kick me" }));
    });
    expect(
      await screen.findByText("You were removed from this room"),
    ).toBeTruthy();
    expect(mockedInfo).not.toHaveBeenCalled();
  });

  it("a guest whose access expires (401) is asked for the room password again", async () => {
    mockedSession.mockResolvedValue({
      ...stranger,
      guestRooms: ["brave-otter-sings"],
    });
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    renderRoom();
    expect(await screen.findByText("room as guest")).toBeTruthy();
    await act(async () => notifyUnauthorized());
    expect(
      await screen.findByText(/Your access to this room ended/),
    ).toBeTruthy();
  });

  it("guests get the instance login on Home", async () => {
    mockedSession.mockResolvedValue({
      ...stranger,
      guestRooms: ["brave-otter-sings"],
    });
    renderRoom("/");
    expect(await screen.findByText("Welcome back")).toBeTruthy();
  });

  it("an account whose session ends on a room page gets the login", async () => {
    mockedSession.mockResolvedValue(signedIn);
    renderRoom();
    expect(await screen.findByText("room as account")).toBeTruthy();
    await act(async () => notifyUnauthorized());
    expect(await screen.findByText("Welcome back")).toBeTruthy();
    // ...with a way back to the room password screen
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", {
          name: "Have a room password? Join the room",
        }),
      );
    });
    expect(await screen.findByText("Join Brave otter sings")).toBeTruthy();
  });

  it("a guest in the room can log in and comes back as an account", async () => {
    mockedSession.mockResolvedValueOnce({
      ...stranger,
      guestRooms: ["brave-otter-sings"],
    });
    mockedSession.mockResolvedValueOnce(signedIn);
    mockedLogin.mockResolvedValue({ result: "ok" });
    renderRoom();
    expect(await screen.findByText("room as guest")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "log in" }));
    });
    // Back to the room without a password...
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Back to the room" }));
    });
    expect(await screen.findByText("room as guest")).toBeTruthy();
    // ...or log in, which reopens the room as the account
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "log in" }));
    });
    typePassword("pw");
    await submit();
    expect(await screen.findByText("room as account")).toBeTruthy();
  });

  it("'Have an account? Log in' switches to the login", async () => {
    mockedSession.mockResolvedValueOnce(stranger);
    mockedSession.mockResolvedValueOnce(signedIn);
    mockedInfo.mockResolvedValue({ title: "", passwordRequired: true });
    mockedLogin.mockResolvedValue({ result: "ok" });
    renderRoom();
    const accountLogin = await screen.findByRole("button", {
      name: "Have an account? Log in",
    });
    await act(async () => {
      fireEvent.click(accountLogin);
    });
    typePassword("pw");
    await submit();
    expect(await screen.findByText("room as account")).toBeTruthy();
  });
});

// The install nudge and the "newer version" toast.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PwaPrompts, isStandalone } from "./PwaPrompts";
import { getPwaState, resetPwa, setRoomActivity, startPwa } from "./pwa";
import { NUDGE_DELAY_MS, NUDGE_KEY } from "./installNudge";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  stop = startPwa({ enabled: false });
});
afterEach(() => {
  act(() => notifications.clean());
  cleanup();
  stop();
  resetPwa();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const mount = () =>
  render(
    <MantineProvider env="test">
      <Notifications />
      <PwaPrompts />
    </MantineProvider>,
  );

function offerPrompt(outcome: "accepted" | "dismissed" = "accepted") {
  const event = Object.assign(new Event("beforeinstallprompt"), {
    prompt: vi.fn(async () => {}),
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe("install nudge", () => {
  it("shows after a while and installs", async () => {
    mount();
    const event = offerPrompt();
    await wait(NUDGE_DELAY_MS - 100);
    expect(screen.queryByText("Install WatchParty as an app")).toBeNull();
    await wait(100);
    expect(
      await screen.findByText("Install WatchParty as an app"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await wait(0);
    expect(event.prompt).toHaveBeenCalled();
    expect(window.localStorage.getItem(NUDGE_KEY)).toBeNull();
  });

  it("snoozes after Not now or a dismissed prompt", async () => {
    mount();
    offerPrompt("dismissed");
    await wait(NUDGE_DELAY_MS);
    fireEvent.click(await screen.findByRole("button", { name: "Install" }));
    await wait(0);
    expect(
      JSON.parse(window.localStorage.getItem(NUDGE_KEY)!).dismissedAt,
    ).toBeGreaterThan(0);
  });

  it("hides while a video plays and comes back when paused", async () => {
    mount();
    offerPrompt();
    await wait(NUDGE_DELAY_MS);
    await screen.findByText("Install WatchParty as an app");
    act(() => setRoomActivity({ playing: true, ghost: false }));
    await wait(1000);
    expect(screen.queryByText("Install WatchParty as an app")).toBeNull();
    act(() => setRoomActivity({ playing: false, ghost: false }));
    expect(
      await screen.findByText("Install WatchParty as an app"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await wait(1000);
    expect(screen.queryByText("Install WatchParty as an app")).toBeNull();
  });

  it("explains Add to Home Screen on iOS Safari", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
    mount();
    await wait(NUDGE_DELAY_MS);
    expect(await screen.findByText("Add to Home Screen")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(getPwaState().installPrompt).toBeNull();
    expect(window.localStorage.getItem(NUDGE_KEY)).toContain("dismissedAt");
  });

  it("detects an installed app", () => {
    const win = (standalone: boolean, matches: boolean) =>
      ({
        matchMedia: () => ({ matches }),
        navigator: { standalone },
      }) as unknown as Window;
    expect(isStandalone(win(false, true))).toBe(true);
    expect(isStandalone(win(true, false))).toBe(true);
    expect(isStandalone(win(false, false))).toBe(false);
    expect(isStandalone()).toBe(false);
  });
});

describe("newer version", () => {
  function detectDeploy() {
    stop();
    const reload = vi.fn();
    const win = Object.assign(new EventTarget(), {
      navigator: {},
      document: Object.assign(new EventTarget(), {
        readyState: "complete",
        visibilityState: "visible",
      }),
      localStorage: window.localStorage,
      setInterval: window.setInterval.bind(window),
      clearInterval: window.clearInterval.bind(window),
    }) as unknown as Window;
    stop = startPwa({
      enabled: true,
      buildId: "current",
      fetchVersion: async () => "next",
      reload,
      win,
    });
    act(() => {
      win.dispatchEvent(new Event("focus"));
    });
    return reload;
  }

  it("shows a persistent Reload toast and never reloads by itself", async () => {
    mount();
    const reload = detectDeploy();
    expect(
      await screen.findByText("A newer version of WatchParty is available"),
    ).toBeTruthy();
    await wait(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(
      screen.getByText("A newer version of WatchParty is available"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalled();
  });

  it("stays closed once closed", async () => {
    mount();
    detectDeploy();
    await screen.findByText("A newer version of WatchParty is available");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await wait(1000);
    expect(
      screen.queryByText("A newer version of WatchParty is available"),
    ).toBeNull();
  });
});

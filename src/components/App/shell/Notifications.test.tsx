// The notifications prompt and the per-device switch, with a fake Notification API.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

const toastMock = vi.fn();
vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toastMock(...a) }));

const { NotificationSetting, useNotificationPrompt, DENIED_HELP } =
  await import("./Notifications");
const { resetNotifyChoice } = await import("../hooks/useRoomNotifications");
const { NOTIFY_PREF_KEY } = await import("../../../utils/notifications");

const FakeNotification = {
  permission: "default" as NotificationPermission,
  requestPermission: vi.fn(async () => FakeNotification.permission),
};

beforeEach(() => {
  window.localStorage.clear();
  resetNotifyChoice();
  toastMock.mockClear();
  FakeNotification.permission = "default";
  FakeNotification.requestPermission.mockClear();
  vi.stubGlobal("Notification", FakeNotification);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const lastToast = () => toastMock.mock.calls.at(-1) as [string, any];

describe("useNotificationPrompt", () => {
  it("asks once, after connecting, and only Turn on requests permission", async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(
      ({ connected }) => useNotificationPrompt("ask", connected),
      { initialProps: { connected: false } },
    );
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(toastMock).not.toHaveBeenCalled();
    rerender({ connected: true });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    const [text, opts] = lastToast();
    expect(text).toMatch(/Get notified/);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(opts.actions.map((a: any) => a.label)).toEqual([
      "Turn on",
      "Not now",
    ]);
    FakeNotification.requestPermission.mockImplementationOnce(async () => {
      FakeNotification.permission = "denied";
      return "denied";
    });
    await act(async () => {
      await opts.actions[0].onClick();
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("on");
    // Blocked: explain how to allow it
    expect(lastToast()[0]).toBe(DENIED_HELP);
    act(() => opts.actions[1].onClick());
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("off");
    // Never twice per page
    rerender({ connected: false });
    rerender({ connected: true });
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(toastMock).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask unless the status is ask", () => {
    vi.useFakeTimers();
    renderHook(() => useNotificationPrompt("on", true));
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(toastMock).not.toHaveBeenCalled();
  });
});

describe("NotificationSetting", () => {
  const show = (status: Parameters<typeof NotificationSetting>[0]["status"]) =>
    render(
      <MantineProvider>
        <NotificationSetting status={status} />
      </MantineProvider>,
    );
  const sw = () =>
    screen.queryByRole("switch", {
      name: /Notify me/,
    }) as HTMLInputElement | null;

  it("is hidden while the room has them off", () => {
    show("off");
    expect(sw()).toBeNull();
  });

  it("turns them on and off for this device", () => {
    show("ask");
    expect(sw()!.checked).toBe(false);
    fireEvent.click(sw()!);
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("on");
    cleanup();
    show("on");
    expect(sw()!.checked).toBe(true);
    fireEvent.click(sw()!);
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("off");
  });

  it("explains a blocked permission and an unsupported browser", () => {
    show("denied");
    expect(screen.getByText(DENIED_HELP)).toBeTruthy();
    cleanup();
    show("unsupported");
    expect(screen.getByText(/can't show notifications/)).toBeTruthy();
  });
});

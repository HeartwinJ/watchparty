// Scheduled watch sessions on the room page: the host's form, everyone else's summary, Add to calendar, the top bar
// chip, the empty player's countdown and the "It's time" toast.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";

const toastMock = vi.fn();
vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toastMock(...a) }));

const { RoomSettingsModal } = await import("./RoomSettingsModal");
const { ScheduleChip, ScheduleCountdown, useScheduleAlarm, downloadIcs } =
  await import("./Schedule");
const { useRoomUi } = await import("../ui/RoomUi");
const { fakeRoom, hostState, renderUi, Providers } =
  await import("../../../test/renderRoom");
const { fromInputValues, toInputValues } =
  await import("../../../utils/schedule");
type FakeRoom = ReturnType<typeof fakeRoom>;

const HOUR = 3_600_000;
const ROOM_ID = "happy-otter-42";

const Open = ({ room }: { room: FakeRoom }) => {
  const ui = useRoomUi();
  useEffect(() => ui.openSettings(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return <RoomSettingsModal room={room} roomId={ROOM_ID} />;
};

function setup(
  role: "owner" | "guest" = "owner",
  over: Parameters<typeof fakeRoom>[0] = {},
) {
  const room = fakeRoom({ socketConnected: true, ...hostState(role), ...over });
  const r = renderUi(<Open room={room} />, { role });
  return { room, ...r };
}

beforeEach(() => {
  window.localStorage.clear();
  toastMock.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Starts with the label (a required field's label ends in an asterisk; "Time" mustn't match "…timestamps…")
const input = (label: string) =>
  screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement;

describe("the host's form", () => {
  it("schedules a time with a note", () => {
    const { room } = setup();
    const { date } = toInputValues(Date.now() + 3 * 24 * HOUR);
    fireEvent.change(input("Date"), { target: { value: date } });
    fireEvent.change(input("Time"), { target: { value: "21:00" } });
    fireEvent.change(input("Note"), { target: { value: " Movie night " } });
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(room.cmd.setSchedule).toHaveBeenCalledWith({
      at: fromInputValues(date, "21:00"),
      note: "Movie night",
    });
  });

  it("explains a time in the past and doesn't send it", () => {
    const { room } = setup();
    fireEvent.change(input("Date"), { target: { value: "2000-01-01" } });
    expect(screen.getByText("That time has already passed.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Schedule" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(room.cmd.setSchedule).not.toHaveBeenCalled();
  });

  it("shows the current schedule, updates and clears it", () => {
    const at = Date.now() + 26 * HOUR;
    const { room } = setup("owner", { schedule: { at, note: "Fri film" } });
    expect(document.body.textContent).toMatch(
      /Fri film · Starts .* · in 1 day/,
    );
    // Unchanged: nothing to update
    const update = screen.getByRole("button", {
      name: "Update",
    }) as HTMLButtonElement;
    expect(update.disabled).toBe(true);
    fireEvent.change(input("Note"), { target: { value: "" } });
    fireEvent.click(update);
    expect(room.cmd.setSchedule).toHaveBeenLastCalledWith({
      at: Math.floor(at / 60_000) * 60_000,
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(room.cmd.setSchedule).toHaveBeenLastCalledWith(null);
  });

  it("Escape in the note discards the edit; submitting an invalid time doesn't send", () => {
    const { room } = setup("owner", {
      schedule: { at: Date.now() + 26 * HOUR, note: "Fri film" },
    });
    fireEvent.change(input("Note"), { target: { value: "Other" } });
    fireEvent.keyDown(input("Note"), { key: "Escape" });
    expect(input("Note").value).toBe("Fri film");
    fireEvent.change(input("Date"), { target: { value: "" } });
    fireEvent.submit(input("Date").closest("form")!);
    expect(room.cmd.setSchedule).not.toHaveBeenCalled();
    expect(screen.getByText("Pick a date and a time.")).toBeTruthy();
  });

  it("warns instead of sending while disconnected", () => {
    const { room } = setup("owner", { socketConnected: false });
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(room.cmd.setSchedule).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith(
      expect.stringMatching(/Not connected/),
      expect.anything(),
    );
  });
});

describe("everyone else", () => {
  it("sees when it starts and can add it to a calendar, without the form", async () => {
    const at = Date.now() + 2 * HOUR;
    setup("guest", { schedule: { at, note: "Movie night" } });
    expect(screen.queryByLabelText("Date")).toBeNull();
    expect(screen.getByText(/in 2 h/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
    const google = (await screen.findByRole("menuitem", {
      name: "Google Calendar",
    })) as HTMLAnchorElement;
    const url = new URL(google.href);
    expect(url.searchParams.get("text")).toBe("Movie night");
    expect(url.searchParams.get("details")).toBe(
      `Watch together: ${window.location.origin}/watch/${ROOM_ID}`,
    );
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => "blob:x");
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("menuitem", { name: /Download .ics/ }));
    expect(create).toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1000));
    expect(revoke).toHaveBeenCalledWith("blob:x");
    create.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });

  it("sees nothing when there's no schedule", () => {
    setup("guest");
    expect(screen.queryByText("Scheduled")).toBeNull();
  });
});

describe("useNow", () => {
  it("ticks", async () => {
    vi.useFakeTimers();
    const { useNow } = await import("../../../utils/useNow");
    const { result } = renderHook(() => useNow(1000));
    const first = result.current;
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBeGreaterThan(first);
  });
});

describe("downloadIcs", () => {
  it("downloads an .ics named after the session, with the plain room link", async () => {
    const blobs: Blob[] = [];
    const create = vi.spyOn(URL, "createObjectURL").mockImplementation((b) => {
      blobs.push(b as Blob);
      return "blob:x";
    });
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const clicked: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this);
      });
    window.history.replaceState(null, "", "/watch/calm-fox#pw=secret-pass");
    downloadIcs(
      { at: Date.now() + HOUR, note: "Movie night" },
      "calm-fox",
      "Calm Fox",
    );
    expect(clicked[0].download).toBe("movie-night.ics");
    const text = await blobs[0].text();
    expect(text).toContain("SUMMARY:Movie night");
    expect(text).toContain(`URL:${window.location.origin}/watch/calm-fox`);
    expect(text).not.toContain("secret-pass");
    window.history.replaceState(null, "", "/");
    create.mockRestore();
    revoke.mockRestore();
    click.mockRestore();
  });
});

describe("ScheduleChip and ScheduleCountdown", () => {
  it("counts down in the top bar, says Now at the start and hides later", () => {
    const onClick = vi.fn();
    const at = Date.now() + HOUR + 20 * 60_000;
    const { rerender } = render(
      <Providers>
        <ScheduleChip
          schedule={{ at, note: "Movie night" }}
          roomName="Calm Fox"
          isPhone={false}
          onClick={onClick}
        />
      </Providers>,
    );
    const chip = screen.getByRole("button", {
      name: /Movie night starts in 1 h 20 min/,
    });
    expect(chip.textContent).toBe("In 1 h 20 min");
    fireEvent.click(chip);
    expect(onClick).toHaveBeenCalled();
    rerender(
      <Providers>
        <ScheduleChip
          schedule={{ at: Date.now() - 60_000 }}
          roomName="Calm Fox"
          isPhone
          onClick={onClick}
        />
      </Providers>,
    );
    expect(
      screen.getByRole("button", { name: /Calm Fox starts now/ }).textContent,
    ).toBe("Now");
    rerender(
      <Providers>
        <ScheduleChip
          schedule={{ at: Date.now() - 2 * HOUR }}
          roomName="Calm Fox"
          isPhone
          onClick={onClick}
        />
      </Providers>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows the countdown on the empty player", () => {
    const { rerender } = render(
      <ScheduleCountdown
        schedule={{ at: Date.now() + HOUR + 20 * 60_000 }}
        roomName="Calm Fox"
      />,
    );
    expect(screen.getByRole("status").textContent).toMatch(
      /^Calm Fox starts in 1 h 20 min/,
    );
    rerender(
      <ScheduleCountdown
        schedule={{ at: Date.now() - 10 * 60_000, note: "Movie night" }}
        roomName="Calm Fox"
      />,
    );
    expect(screen.getByRole("status").textContent).toMatch(
      /^Movie night started 10 min ago/,
    );
    rerender(<ScheduleCountdown schedule={null} roomName="Calm Fox" />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("useScheduleAlarm", () => {
  it("toasts “It's time” at the start, once, and not for a start that's already past", () => {
    vi.useFakeTimers();
    const room = fakeRoom({ schedule: { at: Date.now() + 5 * 60_000 } });
    renderHook(() => useScheduleAlarm(room as never, ROOM_ID));
    act(() => vi.advanceTimersByTime(4 * 60_000));
    expect(toastMock).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(60_000));
    expect(toastMock).toHaveBeenCalledWith(
      "It's time: Happy otter 42",
      expect.objectContaining({ id: "wp-schedule" }),
    );
    expect(room.store.set).toHaveBeenCalledWith({
      playerNotice: {
        text: "It's time: Happy otter 42",
        at: expect.any(Number),
      },
    });
    act(() => vi.advanceTimersByTime(HOUR));
    expect(toastMock).toHaveBeenCalledTimes(1);

    toastMock.mockClear();
    const late = fakeRoom({ schedule: { at: Date.now() - 1000, note: "x" } });
    renderHook(() => useScheduleAlarm(late as never, ROOM_ID));
    act(() => vi.advanceTimersByTime(HOUR));
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("a laptop that slept through the start says nothing hours later, but a few seconds late is fine", () => {
    vi.useFakeTimers();
    const wakesUpAfter = (ms: number) => {
      toastMock.mockClear();
      const at = Date.now() + 5 * 60_000;
      const hook = renderHook(() =>
        useScheduleAlarm(fakeRoom({ schedule: { at } }) as never, ROOM_ID),
      );
      // Asleep: the clock moves on without the timer, whose last 5 minutes only run after waking up
      vi.setSystemTime(at + ms - 5 * 60_000);
      act(() => vi.runOnlyPendingTimers());
      hook.unmount();
      return toastMock.mock.calls.length;
    };
    expect(wakesUpAfter(10_000)).toBe(1);
    expect(wakesUpAfter(3 * HOUR)).toBe(0);
  });
});

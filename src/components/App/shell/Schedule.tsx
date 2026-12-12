// Scheduled watch sessions on the room page ("Movie night, Fri 21:00"): the host's form in the room settings, what
// everyone else sees there, Add to calendar, the top bar's countdown chip, the empty player's countdown and the
// "It's time" toast. Times come from REC:schedule (absolute) and are shown in this device's timezone.
import { useEffect, useRef, useState } from "react";
import { useNow } from "../../../utils/useNow";
import { Button, Group, Menu, TextInput, Tooltip } from "@mantine/core";
import {
  IconBrandGoogle,
  IconCalendarDown,
  IconCalendarEvent,
  IconCalendarPlus,
} from "@tabler/icons-react";
import {
  buildIcs,
  defaultScheduleStart,
  describeSchedule,
  formatCountdown,
  formatScheduleWhen,
  fromInputValues,
  googleCalendarUrl,
  icsFileName,
  SCHEDULE_NOTE_MAX,
  scheduleInputError,
  scheduleRoomLink,
  scheduleStatus,
  scheduleTitle,
  toInputValues,
} from "../../../utils/schedule";
import { roomDisplayName } from "../../../utils/rooms";
import type { Room } from "../hooks/useRoom";
import { toast } from "../ui/toast";
import styles from "./Shell.module.css";

/** Downloads the session as an .ics file (made in the browser; the link never has the room password) */
export function downloadIcs(
  schedule: RoomSchedule,
  roomId: string,
  roomName: string,
) {
  const title = scheduleTitle(schedule, roomName);
  const ics = buildIcs({
    roomId,
    at: schedule.at,
    title,
    url: scheduleRoomLink(window.location.origin, roomId),
  });
  const url = URL.createObjectURL(
    new Blob([ics], { type: "text/calendar;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = icsFileName(title);
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "Add to calendar": an .ics download (Apple, Outlook, …) or Google Calendar */
export const AddToCalendar = ({
  schedule,
  roomId,
  roomName,
}: {
  schedule: RoomSchedule;
  roomId: string;
  roomName: string;
}) => {
  const google = googleCalendarUrl({
    roomId,
    at: schedule.at,
    title: scheduleTitle(schedule, roomName),
    url: scheduleRoomLink(window.location.origin, roomId),
  });
  return (
    <Menu position="bottom-start" width={230} zIndex={450} withinPortal>
      <Menu.Target>
        <Button
          variant="default"
          size="compact-sm"
          leftSection={<IconCalendarPlus size={14} />}
        >
          Add to calendar
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<IconCalendarDown size={16} />}
          onClick={() => downloadIcs(schedule, roomId, roomName)}
        >
          Download .ics file
          <div className={styles.menuHint}>
            Apple Calendar, Outlook and more
          </div>
        </Menu.Item>
        <Menu.Item
          component="a"
          href={google}
          target="_blank"
          rel="noopener noreferrer"
          leftSection={<IconBrandGoogle size={16} />}
        >
          Google Calendar
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
};

/** The scheduled time as a line: "Starts Fri 21:00 · in 2 days" (with the note) */
const ScheduleLine = ({
  schedule,
  now,
}: {
  schedule: RoomSchedule;
  now: number;
}) => (
  <div className={styles.scheduleLine}>
    <IconCalendarEvent size={16} aria-hidden="true" />
    <span>
      {schedule.note && (
        <strong className={styles.scheduleNote}>{schedule.note} · </strong>
      )}
      {describeSchedule(schedule, now)}
    </span>
  </div>
);

/** Everyone but the host: when the room plans to watch, and Add to calendar */
export const ScheduleSummary = ({
  room,
  roomId,
}: {
  room: Room;
  roomId: string;
}) => {
  const now = useNow();
  const { schedule, roomSettings } = room.state;
  if (!schedule || scheduleStatus(schedule, now) === "over") {
    return null;
  }
  return (
    <div className={styles.passwordBox}>
      <div className={styles.passwordLabel}>Scheduled</div>
      <ScheduleLine schedule={schedule} now={now} />
      <Group gap="xs">
        <AddToCalendar
          schedule={schedule}
          roomId={roomId}
          roomName={roomDisplayName(roomId, roomSettings.title)}
        />
      </Group>
    </div>
  );
};

type Draft = { date: string; time: string; note: string };

const draftFor = (schedule: RoomSchedule | null, now: number): Draft => ({
  ...toInputValues(schedule?.at ?? defaultScheduleStart(now)),
  note: schedule?.note ?? "",
});

/**
 * The host's form (room settings): date + time (native inputs, this device's timezone) and an optional note.
 * "Schedule" / "Update" sends CMD:schedule, "Clear" sends null. Follows REC:schedule while it isn't being edited.
 */
export const ScheduleSetting = ({
  room,
  roomId,
}: {
  room: Room;
  roomId: string;
}) => {
  const now = useNow();
  const { schedule, roomSettings, socketConnected } = room.state;
  const active =
    schedule && scheduleStatus(schedule, now) !== "over" ? schedule : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const shown = draft ?? draftFor(active, now);
  const at = fromInputValues(shown.date, shown.time);
  // Only complain once something was edited
  const error = draft ? scheduleInputError(at, Date.now()) : null;
  const edit = (patch: Partial<Draft>) => setDraft({ ...shown, ...patch });
  const send = (next: RoomSchedule | null) => {
    if (!socketConnected) {
      toast("Not connected to the room right now. Try again in a moment.", {
        id: "wp-room-settings",
        tone: "warning",
      });
      return;
    }
    room.cmd.setSchedule(next);
    setDraft(null);
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (at === null || scheduleInputError(at, Date.now())) {
      setDraft(shown);
      return;
    }
    const note = shown.note.trim();
    send(note ? { at, note } : { at });
  };
  const unchanged =
    !!active &&
    at !== null &&
    // The inputs have minutes, not seconds
    Math.floor(at / 60_000) === Math.floor(active.at / 60_000) &&
    shown.note.trim() === (active.note ?? "");

  return (
    <form className={styles.passwordBox} onSubmit={save}>
      <div className={styles.passwordLabel}>Schedule a watch time</div>
      <div className={styles.inviteHint}>
        Everyone who opens the link sees when it starts, in their own time zone,
        and gets a reminder in the room.
      </div>
      {active && <ScheduleLine schedule={active} now={now} />}
      <div className={styles.scheduleInputs}>
        <TextInput
          type="date"
          label="Date"
          value={shown.date}
          onChange={(e) => edit({ date: e.currentTarget.value })}
        />
        <TextInput
          type="time"
          label="Time"
          value={shown.time}
          onChange={(e) => edit({ time: e.currentTarget.value })}
        />
      </div>
      <TextInput
        label="Note (optional)"
        placeholder="Movie night"
        maxLength={SCHEDULE_NOTE_MAX}
        value={shown.note}
        data-mantine-stop-propagation={draft !== null || undefined}
        onChange={(e) => edit({ note: e.currentTarget.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape" && draft !== null) {
            e.stopPropagation();
            setDraft(null);
          }
        }}
        error={error}
      />
      <Group gap="xs" justify="space-between">
        {active ? (
          <AddToCalendar
            schedule={active}
            roomId={roomId}
            roomName={roomDisplayName(roomId, roomSettings.title)}
          />
        ) : (
          <span />
        )}
        <Group gap="xs">
          {active && (
            <Button
              variant="subtle"
              color="gray"
              size="compact-sm"
              onClick={() => send(null)}
            >
              Clear
            </Button>
          )}
          <Button
            type="submit"
            size="compact-sm"
            disabled={unchanged || (draft !== null && !!error)}
          >
            {active ? "Update" : "Schedule"}
          </Button>
        </Group>
      </Group>
    </form>
  );
};

/**
 * The top bar's chip while something else is on screen: "Movie night · in 1 h 20 min", "Now" at the start. Hidden
 * once it's long started. Opens the room settings (where Add to calendar is).
 */
export const ScheduleChip = ({
  schedule,
  roomName,
  isPhone,
  onClick,
}: {
  schedule: RoomSchedule | null;
  roomName: string;
  isPhone: boolean;
  onClick: () => void;
}) => {
  const now = useNow();
  if (!schedule) {
    return null;
  }
  const status = scheduleStatus(schedule, now);
  if (status !== "upcoming" && status !== "now") {
    return null;
  }
  const title = scheduleTitle(schedule, roomName);
  const countdown =
    status === "now" ? "now" : formatCountdown(schedule.at, now);
  const when = formatScheduleWhen(schedule.at, now);
  return (
    <Tooltip label={`${title} · ${when}`} openDelay={300}>
      <button
        type="button"
        className={styles.scheduleChip}
        data-now={status === "now" || undefined}
        onClick={onClick}
        aria-label={`${title} starts ${countdown === "now" ? "now" : countdown} (${when}). Room settings`}
      >
        <IconCalendarEvent size={14} aria-hidden="true" />
        {status === "now"
          ? "Now"
          : isPhone
            ? countdown.replace(/^in /, "")
            : countdown.replace(/^in /, "In ")}
      </button>
    </Tooltip>
  );
};

/** The empty player card's line: "Movie night starts in 1 h 20 min" + when, or "started 10 min ago" */
export const ScheduleCountdown = ({
  schedule,
  roomName,
}: {
  schedule: RoomSchedule | null;
  roomName: string;
}) => {
  const now = useNow(5_000);
  if (!schedule || scheduleStatus(schedule, now) === "over") {
    return null;
  }
  const title = scheduleTitle(schedule, roomName);
  const countdown = formatCountdown(schedule.at, now);
  return (
    <div className={styles.scheduleCountdown} role="status">
      <IconCalendarEvent size={18} aria-hidden="true" />
      <span>
        <strong>{title}</strong>{" "}
        {countdown === "now"
          ? "starts now"
          : countdown.startsWith("in ")
            ? `starts ${countdown}`
            : countdown}
        <span className={styles.scheduleWhen}>
          {formatScheduleWhen(schedule.at, now)}
        </span>
      </span>
    </div>
  );
};

/** Longest single timeout browsers honour (~24.8 days); later starts re-arm */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** At the start, only people who were in the room before it get the toast (not someone who opens it hours later) */
const ALARM_LATE_MS = 60_000;

/**
 * "It's time: Movie night" for everyone in the room at the start: a toast plus the player's on-screen notice
 * (toasts are invisible in fullscreen). Nothing plays by itself.
 */
export function useScheduleAlarm(
  room: Room,
  roomId: string,
  /** Also tell a background tab (room notifications) */
  onAlarm?: (text: string) => void,
) {
  const onAlarmRef = useRef(onAlarm);
  onAlarmRef.current = onAlarm;
  const at = room.state.schedule?.at;
  const note = room.state.schedule?.note;
  const title = room.state.roomSettings.title;
  useEffect(() => {
    if (at === undefined || at <= Date.now()) {
      return;
    }
    let timer: number | undefined;
    const arm = () => {
      const left = at - Date.now();
      if (left > 0) {
        timer = window.setTimeout(arm, Math.min(left, MAX_TIMEOUT_MS));
        return;
      }
      if (-left > ALARM_LATE_MS) {
        return;
      }
      const text = `It's time: ${scheduleTitle({ note }, roomDisplayName(roomId, title))}`;
      toast(text, { id: "wp-schedule", tone: "success", duration: 15_000 });
      room.store.set({ playerNotice: { text, at: Date.now() } });
      onAlarmRef.current?.(text);
    };
    arm();
    return () => window.clearTimeout(timer);
  }, [at, note, title, roomId, room.store]);
}

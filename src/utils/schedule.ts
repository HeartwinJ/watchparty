// Scheduled watch sessions on the client (REC:schedule, GET /rooms/:roomId/info, Home's room lists): readable times
// in this device's timezone, the countdown, the settings form's date/time inputs and the calendar exports (.ics and
// a Google Calendar link). Pure, so it's tested without a browser. Mirrors the limits in server/schedule.ts.

export const SCHEDULE_NOTE_MAX = 80;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How far ahead the host can schedule (server/schedule.ts) */
export const SCHEDULE_MAX_AHEAD_MS = 60 * DAY;
/** The server clears a schedule this long after it started */
export const SCHEDULE_EXPIRE_AFTER_MS = 6 * HOUR;
/** "It's time" counts as now for this long; the top bar shows "Now" meanwhile */
export const SCHEDULE_NOW_MS = 30 * MINUTE;
/** Calendar events last this long (nobody knows how long the room will watch) */
export const SCHEDULE_EVENT_DURATION_MS = 2 * HOUR;

export type ScheduleStatus = "upcoming" | "now" | "started" | "over";

/** Upcoming before the start, "now" for 30 min after it, then "started" until the server clears it (6 h) */
export function scheduleStatus(
  schedule: RoomSchedule | null | undefined,
  now = Date.now(),
): ScheduleStatus {
  if (!schedule) {
    return "over";
  }
  const since = now - schedule.at;
  if (since < 0) {
    return "upcoming";
  }
  if (since < SCHEDULE_NOW_MS) {
    return "now";
  }
  return since <= SCHEDULE_EXPIRE_AFTER_MS ? "started" : "over";
}

/** What the session is called: the host's note, else the room's name */
export function scheduleTitle(
  schedule: Pick<RoomSchedule, "note">,
  roomName: string,
): string {
  return schedule.note?.trim() || roomName;
}

const dayStart = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Whole calendar days from `now`'s day to `at`'s day, in local time (DST-safe) */
function dayDiff(at: number, now: number): number {
  return Math.round((dayStart(at) - dayStart(now)) / DAY);
}

/** "21:00" / "9:00 PM", in this device's timezone and locale */
export function formatClock(at: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

/**
 * When, in this device's timezone: "Today 21:00", "Tomorrow 21:00", "Yesterday 21:00", "Fri 21:00" within the next
 * week, else "Sat 19 Dec, 21:00" (with the year when it isn't this year).
 */
export function formatScheduleWhen(
  at: number,
  now = Date.now(),
  locale?: string,
): string {
  const clock = formatClock(at, locale);
  const days = dayDiff(at, now);
  if (days === 0) {
    return `Today ${clock}`;
  }
  if (days === 1) {
    return `Tomorrow ${clock}`;
  }
  if (days === -1) {
    return `Yesterday ${clock}`;
  }
  if (days > 1 && days < 7) {
    const weekday = new Intl.DateTimeFormat(locale, {
      weekday: "short",
    }).format(at);
    return `${weekday} ${clock}`;
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
  return `${date}, ${clock}`;
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** "2 h 15 min", "45 min", "3 h" */
function hoursMinutes(ms: number): string {
  const total = Math.max(1, Math.round(ms / MINUTE));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) {
    return `${m} min`;
  }
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * The countdown: "in 2 days", "in 1 day 3 h", "in 2 h 15 min", "in 5 min", "in less than a minute", then "now" for
 * the first minute and "started 10 min ago" afterwards.
 */
export function formatCountdown(at: number, now = Date.now()): string {
  const left = at - now;
  if (left <= 0) {
    const since = now - at;
    return since < MINUTE ? "now" : `started ${hoursMinutes(since)} ago`;
  }
  if (left < MINUTE) {
    return "in less than a minute";
  }
  if (left >= 2 * DAY) {
    return `in ${plural(Math.floor(left / DAY), "day")}`;
  }
  if (left >= DAY) {
    const h = Math.floor((left - DAY) / HOUR);
    return h ? `in 1 day ${h} h` : "in 1 day";
  }
  // Rounded up, so it never says "in 0 min" and reaches "in 1 min" right before the start
  const minutes = Math.ceil(left / MINUTE);
  return `in ${hoursMinutes(minutes * MINUTE)}`;
}

/** The join screen and Home: "Starts Fri 21:00 · in 2 days", or "Started 21:00 · 10 min ago" */
export function describeSchedule(
  schedule: RoomSchedule,
  now = Date.now(),
  locale?: string,
): string {
  const when = formatScheduleWhen(schedule.at, now, locale);
  const countdown = formatCountdown(schedule.at, now);
  if (schedule.at > now) {
    return `Starts ${when} · ${countdown}`;
  }
  return countdown === "now"
    ? `Starting now · ${when}`
    : `Started ${when} · ${countdown.replace(/^started /, "")}`;
}

// --- The settings form (native date and time inputs, local time) ---

const pad = (n: number) => String(n).padStart(2, "0");

/** `<input type="date">` / `<input type="time">` values for a time, in local time */
export function toInputValues(at: number): { date: string; time: string } {
  const d = new Date(at);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** The local time the date and time inputs describe, or null when they're incomplete or invalid */
export function fromInputValues(date: string, time: string): number | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const tm = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  if (!dm || !tm) {
    return null;
  }
  const [y, mo, d] = [Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])];
  const [h, mi] = [Number(tm[1]), Number(tm[2])];
  if (h > 23 || mi > 59) {
    return null;
  }
  const result = new Date(y, mo, d, h, mi, 0, 0);
  // Rejects 2026-02-31 and friends (Date would roll them over)
  if (
    result.getFullYear() !== y ||
    result.getMonth() !== mo ||
    result.getDate() !== d
  ) {
    return null;
  }
  return result.getTime();
}

/** The form's starting point: the next full hour at least an hour away */
export function defaultScheduleStart(now = Date.now()): number {
  const d = new Date(now + HOUR);
  d.setMinutes(0, 0, 0);
  if (d.getTime() - now < HOUR) {
    d.setHours(d.getHours() + 1);
  }
  return d.getTime();
}

/** Why the form can't be saved (the server checks the same), or null when it can */
export function scheduleInputError(
  at: number | null,
  now = Date.now(),
): string | null {
  if (at === null) {
    return "Pick a date and a time.";
  }
  if (at <= now) {
    return "That time has already passed.";
  }
  if (at > now + SCHEDULE_MAX_AHEAD_MS) {
    return "Pick a time at most 60 days ahead.";
  }
  return null;
}

// --- Calendar exports ---

/**
 * The room's plain link. Built from the room id only, so it never carries the room password (`#pw=`) or anything
 * else from the address bar.
 */
export function scheduleRoomLink(origin: string, roomId: string): string {
  return `${origin.replace(/\/+$/, "")}/watch/${encodeURIComponent(roomId)}`;
}

/** 20261218T200000Z */
export function icsTime(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** RFC 5545 TEXT escaping */
function icsText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Folds a content line at 75 octets (continuation lines start with a space), never inside a character */
function foldLine(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = enc.encode(ch).length;
    const limit = out.length ? 74 : 75;
    if (bytes + size > limit) {
      out.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join("\r\n ");
}

export type ScheduleEvent = {
  roomId: string;
  at: number;
  /** The note, or the room's name */
  title: string;
  /** The room link (scheduleRoomLink) */
  url: string;
  durationMs?: number;
};

/** An iCalendar file with one event (UTC times, 2 h long, the room link as URL and description) */
export function buildIcs(event: ScheduleEvent, now = Date.now()): string {
  const end = event.at + (event.durationMs ?? SCHEDULE_EVENT_DURATION_MS);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//watchparty//scheduled session//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    // Stable per room and start, so re-importing updates the same event
    `UID:${event.roomId.replace(/[^A-Za-z0-9-]/g, "")}-${icsTime(event.at)}@watchparty`,
    `DTSTAMP:${icsTime(now)}`,
    `DTSTART:${icsTime(event.at)}`,
    `DTEND:${icsTime(end)}`,
    `SUMMARY:${icsText(event.title)}`,
    `DESCRIPTION:${icsText(`Watch together: ${event.url}`)}`,
    `URL:${event.url}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

/** A Google Calendar "add event" link for the same event */
export function googleCalendarUrl(event: ScheduleEvent): string {
  const end = event.at + (event.durationMs ?? SCHEDULE_EVENT_DURATION_MS);
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${icsTime(event.at)}/${icsTime(end)}`,
    details: `Watch together: ${event.url}`,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

/** "movie-night.ics" */
export function icsFileName(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "watch-party"}.ics`;
}

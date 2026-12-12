import { describe, expect, it } from "vitest";
import {
  buildIcs,
  defaultScheduleStart,
  describeSchedule,
  formatCountdown,
  formatScheduleWhen,
  fromInputValues,
  googleCalendarUrl,
  icsFileName,
  icsTime,
  scheduleInputError,
  scheduleRoomLink,
  scheduleStatus,
  scheduleTitle,
  toInputValues,
} from "./schedule";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Local times, so the tests pass in any timezone: Sat 12 Dec 2026, 15:30
const NOW = new Date(2026, 11, 12, 15, 30).getTime();
const at = (d: number, h: number, m = 0) =>
  new Date(2026, 11, d, h, m).getTime();

describe("formatScheduleWhen", () => {
  it("says today, tomorrow, the weekday or the date", () => {
    expect(formatScheduleWhen(at(12, 21), NOW, "en-GB")).toBe("Today 21:00");
    expect(formatScheduleWhen(at(13, 9, 5), NOW, "en-GB")).toBe(
      "Tomorrow 9:05",
    );
    expect(formatScheduleWhen(at(11, 21), NOW, "en-GB")).toBe(
      "Yesterday 21:00",
    );
    expect(formatScheduleWhen(at(18, 21), NOW, "en-GB")).toBe("Fri 21:00");
    expect(formatScheduleWhen(at(19, 21), NOW, "en-GB")).toBe(
      "Sat 19 Dec, 21:00",
    );
    expect(
      formatScheduleWhen(new Date(2027, 0, 8, 20).getTime(), NOW, "en-GB"),
    ).toBe("Fri, 8 Jan 2027, 20:00");
  });

  it("follows the locale's clock", () => {
    expect(formatScheduleWhen(at(12, 21), NOW, "en-US")).toBe("Today 9:00 PM");
  });
});

describe("formatCountdown", () => {
  it("counts down in days, hours and minutes", () => {
    expect(formatCountdown(NOW + 3 * DAY + 5 * HOUR, NOW)).toBe("in 3 days");
    expect(formatCountdown(NOW + 2 * DAY, NOW)).toBe("in 2 days");
    expect(formatCountdown(NOW + DAY + 3 * HOUR + 10 * MIN, NOW)).toBe(
      "in 1 day 3 h",
    );
    expect(formatCountdown(NOW + DAY + 10 * MIN, NOW)).toBe("in 1 day");
    expect(formatCountdown(NOW + 2 * HOUR + 15 * MIN, NOW)).toBe(
      "in 2 h 15 min",
    );
    expect(formatCountdown(NOW + 2 * HOUR, NOW)).toBe("in 2 h");
    expect(formatCountdown(NOW + 4 * MIN + 1000, NOW)).toBe("in 5 min");
    expect(formatCountdown(NOW + 30_000, NOW)).toBe("in less than a minute");
  });

  it("says now, then how long ago it started", () => {
    expect(formatCountdown(NOW, NOW)).toBe("now");
    expect(formatCountdown(NOW - 30_000, NOW)).toBe("now");
    expect(formatCountdown(NOW - 10 * MIN, NOW)).toBe("started 10 min ago");
    expect(formatCountdown(NOW - 2 * HOUR, NOW)).toBe("started 2 h ago");
  });
});

describe("describeSchedule and scheduleStatus", () => {
  it("describes upcoming and started sessions", () => {
    expect(describeSchedule({ at: at(14, 21) }, NOW, "en-GB")).toBe(
      "Starts Mon 21:00 · in 2 days",
    );
    expect(describeSchedule({ at: NOW }, NOW, "en-GB")).toBe(
      "Starting now · Today 15:30",
    );
    expect(describeSchedule({ at: NOW - 20 * MIN }, NOW, "en-GB")).toBe(
      "Started Today 15:10 · 20 min ago",
    );
  });

  it("knows upcoming, now, started and over", () => {
    expect(scheduleStatus(null, NOW)).toBe("over");
    expect(scheduleStatus({ at: NOW + 1 }, NOW)).toBe("upcoming");
    expect(scheduleStatus({ at: NOW - 29 * MIN }, NOW)).toBe("now");
    expect(scheduleStatus({ at: NOW - 2 * HOUR }, NOW)).toBe("started");
    expect(scheduleStatus({ at: NOW - 7 * HOUR }, NOW)).toBe("over");
  });

  it("uses the note, else the room's name", () => {
    expect(scheduleTitle({ note: "Movie night" }, "Calm Fox")).toBe(
      "Movie night",
    );
    expect(scheduleTitle({ note: "  " }, "Calm Fox")).toBe("Calm Fox");
    expect(scheduleTitle({}, "Calm Fox")).toBe("Calm Fox");
  });
});

describe("the form's inputs", () => {
  it("round-trips local date and time values", () => {
    const t = at(18, 21, 5);
    expect(toInputValues(t)).toEqual({ date: "2026-12-18", time: "21:05" });
    expect(fromInputValues("2026-12-18", "21:05")).toBe(t);
    expect(fromInputValues("2026-12-18", "21:05:00")).toBe(t);
  });

  it("rejects incomplete or impossible values", () => {
    expect(fromInputValues("", "21:00")).toBeNull();
    expect(fromInputValues("2026-12-18", "")).toBeNull();
    expect(fromInputValues("2026-02-31", "21:00")).toBeNull();
    expect(fromInputValues("2026-12-18", "25:00")).toBeNull();
    expect(fromInputValues("2026-12-18", "21:61")).toBeNull();
  });

  it("starts at the next full hour at least an hour away", () => {
    expect(defaultScheduleStart(NOW)).toBe(at(12, 17));
    expect(defaultScheduleStart(at(12, 16))).toBe(at(12, 17));
  });

  it("explains what's wrong", () => {
    expect(scheduleInputError(null, NOW)).toMatch(/date and a time/);
    expect(scheduleInputError(NOW - 1, NOW)).toMatch(/already passed/);
    expect(scheduleInputError(NOW + 61 * DAY, NOW)).toMatch(/60 days/);
    expect(scheduleInputError(NOW + HOUR, NOW)).toBeNull();
  });
});

describe("calendar exports", () => {
  const start = Date.UTC(2026, 11, 18, 20, 0, 0);
  const event = {
    roomId: "calm-fox",
    at: start,
    title: "Movie night; popcorn, snacks",
    url: scheduleRoomLink("https://watch.example.com/", "calm-fox"),
  };

  it("links to the room without a password", () => {
    expect(event.url).toBe("https://watch.example.com/watch/calm-fox");
    expect(scheduleRoomLink("https://x.example", "a b#pw=1")).toBe(
      "https://x.example/watch/a%20b%23pw%3D1",
    );
  });

  it("builds an .ics event in UTC, 2 h long", () => {
    expect(icsTime(start + 999)).toBe("20261218T200000Z");
    const ics = buildIcs(event, Date.UTC(2026, 11, 12, 10, 0, 0));
    const lines = ics.split("\r\n");
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(lines).toContain("UID:calm-fox-20261218T200000Z@watchparty");
    expect(lines).toContain("DTSTAMP:20261212T100000Z");
    expect(lines).toContain("DTSTART:20261218T200000Z");
    expect(lines).toContain("DTEND:20261218T220000Z");
    expect(lines).toContain("SUMMARY:Movie night\\; popcorn\\, snacks");
    expect(lines).toContain("URL:https://watch.example.com/watch/calm-fox");
    expect(ics).not.toContain("#pw");
  });

  it("folds long lines at 75 octets", () => {
    const ics = buildIcs({ ...event, title: "é".repeat(100) }, start);
    const enc = new TextEncoder();
    for (const line of ics.split("\r\n")) {
      expect(enc.encode(line).length).toBeLessThanOrEqual(75);
    }
    // Unfolded, it's the whole title again
    expect(ics.replace(/\r\n /g, "")).toContain(`SUMMARY:${"é".repeat(100)}`);
  });

  it("builds a Google Calendar link", () => {
    const url = new URL(googleCalendarUrl(event));
    expect(url.origin).toBe("https://calendar.google.com");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.searchParams.get("text")).toBe(event.title);
    expect(url.searchParams.get("dates")).toBe(
      "20261218T200000Z/20261218T220000Z",
    );
    expect(url.searchParams.get("details")).toBe(
      "Watch together: https://watch.example.com/watch/calm-fox",
    );
  });

  it("names the file after the session", () => {
    expect(icsFileName("Movie night!")).toBe("movie-night.ics");
    expect(icsFileName("🎬")).toBe("watch-party.ics");
  });
});

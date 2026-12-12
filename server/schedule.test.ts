import { describe, expect, it } from "vitest";
import {
  isScheduleExpired,
  normalizeStoredSchedule,
  parseScheduleCommand,
  sameSchedule,
  SCHEDULE_ERROR,
  SCHEDULE_EXPIRE_AFTER_MS,
  SCHEDULE_MAX_AHEAD_MS,
} from "./schedule.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

describe("parseScheduleCommand", () => {
  it("clears with null", () => {
    expect(parseScheduleCommand(null, NOW)).toEqual({
      ok: true,
      schedule: null,
    });
  });

  it("accepts a future time with a sanitized note, rounded to the second", () => {
    expect(
      parseScheduleCommand(
        { at: NOW + HOUR + 999, note: "  Movie‮\n night  " },
        NOW,
      ),
    ).toEqual({ ok: true, schedule: { at: NOW + HOUR, note: "Movie night" } });
    expect(parseScheduleCommand({ at: NOW + HOUR, note: "   " }, NOW)).toEqual({
      ok: true,
      schedule: { at: NOW + HOUR },
    });
    expect(parseScheduleCommand({ at: NOW + HOUR, note: null }, NOW)).toEqual({
      ok: true,
      schedule: { at: NOW + HOUR },
    });
  });

  it("cuts the note to 80 characters", () => {
    const r = parseScheduleCommand(
      { at: NOW + HOUR, note: "x".repeat(200) },
      NOW,
    );
    expect(r.ok && r.schedule?.note).toBe("x".repeat(80));
  });

  it("refuses times in the past, too far ahead, and bad payloads", () => {
    const bad = { ok: false, error: SCHEDULE_ERROR };
    for (const raw of [
      undefined,
      "tomorrow",
      [NOW + HOUR],
      {},
      { at: "1800000000000" },
      { at: Number.NaN },
      { at: Infinity },
      { at: NOW },
      { at: NOW - HOUR },
      { at: NOW + SCHEDULE_MAX_AHEAD_MS + 1000 },
      { at: NOW + HOUR, note: 42 },
    ]) {
      expect(parseScheduleCommand(raw, NOW)).toEqual(bad);
    }
    expect(
      parseScheduleCommand({ at: NOW + SCHEDULE_MAX_AHEAD_MS }, NOW).ok,
    ).toBe(true);
  });
});

describe("expiry and stored schedules", () => {
  it("expires 6 h after the start", () => {
    const s = { at: NOW };
    expect(isScheduleExpired(null, NOW)).toBe(false);
    expect(isScheduleExpired(s, NOW + SCHEDULE_EXPIRE_AFTER_MS)).toBe(false);
    expect(isScheduleExpired(s, NOW + SCHEDULE_EXPIRE_AFTER_MS + 1)).toBe(true);
  });

  it("reads stored data, keeping a recent past start but dropping expired or invalid ones", () => {
    expect(
      normalizeStoredSchedule({ at: NOW - HOUR, note: "Fri" }, NOW),
    ).toEqual({ at: NOW - HOUR, note: "Fri" });
    expect(normalizeStoredSchedule({ at: NOW + HOUR, note: "" }, NOW)).toEqual({
      at: NOW + HOUR,
    });
    expect(normalizeStoredSchedule({ at: NOW - 7 * HOUR }, NOW)).toBeNull();
    for (const raw of [undefined, null, 5, [], { at: "x" }, { at: -1 }]) {
      expect(normalizeStoredSchedule(raw, NOW)).toBeNull();
    }
  });

  it("compares schedules by value", () => {
    expect(sameSchedule(null, null)).toBe(true);
    expect(sameSchedule({ at: 1 }, { at: 1 })).toBe(true);
    expect(sameSchedule({ at: 1, note: "a" }, { at: 1 })).toBe(false);
    expect(sameSchedule({ at: 1 }, null)).toBe(false);
  });
});

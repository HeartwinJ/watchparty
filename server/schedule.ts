// Scheduled watch sessions ("Movie night, Fri 21:00"): the room's `schedule` (CMD:schedule / REC:schedule).
// Pure validation and expiry, so it can be unit tested without a socket. Times are absolute (ms since the epoch);
// every client shows them in its own timezone.
import { normalizeLine } from "./roomSettings.ts";

export const SCHEDULE_NOTE_MAX = 80;
/** How far ahead a session can be scheduled */
export const SCHEDULE_MAX_AHEAD_MS = 60 * 24 * 60 * 60 * 1000;
/** A schedule is cleared this long after its start time */
export const SCHEDULE_EXPIRE_AFTER_MS = 6 * 60 * 60 * 1000;

export const SCHEDULE_ERROR =
  "Pick a time in the future, at most 60 days ahead.";

export type ScheduleCommandResult =
  { ok: true; schedule: RoomSchedule | null } | { ok: false; error: string };

/** A note: one line, ≤ 80 characters; empty → undefined */
export function normalizeScheduleNote(raw: unknown): string | undefined {
  return normalizeLine(raw, SCHEDULE_NOTE_MAX) || undefined;
}

/**
 * Validates an untrusted CMD:schedule payload: `null` clears it, `{at, note?}` sets it. `at` (rounded down to the
 * second) must be in the future and at most 60 days ahead.
 */
export function parseScheduleCommand(
  raw: unknown,
  now = Date.now(),
): ScheduleCommandResult {
  if (raw === null) {
    return { ok: true, schedule: null };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: SCHEDULE_ERROR };
  }
  const data = raw as { at?: unknown; note?: unknown };
  if (typeof data.at !== "number" || !Number.isFinite(data.at)) {
    return { ok: false, error: SCHEDULE_ERROR };
  }
  const at = Math.floor(data.at / 1000) * 1000;
  if (at <= now || at > now + SCHEDULE_MAX_AHEAD_MS) {
    return { ok: false, error: SCHEDULE_ERROR };
  }
  if (
    data.note !== undefined &&
    data.note !== null &&
    typeof data.note !== "string"
  ) {
    return { ok: false, error: SCHEDULE_ERROR };
  }
  const note = normalizeScheduleNote(data.note);
  return { ok: true, schedule: note ? { at, note } : { at } };
}

/** Whether a schedule is over (its start was more than 6 h ago) */
export function isScheduleExpired(
  schedule: RoomSchedule | null,
  now = Date.now(),
): boolean {
  return !!schedule && now > schedule.at + SCHEDULE_EXPIRE_AFTER_MS;
}

/**
 * A schedule from stored (or otherwise untrusted) data: null when missing, invalid or expired. Unlike
 * parseScheduleCommand, a start in the past is fine until it expires.
 */
export function normalizeStoredSchedule(
  raw: unknown,
  now = Date.now(),
): RoomSchedule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const data = raw as { at?: unknown; note?: unknown };
  if (
    typeof data.at !== "number" ||
    !Number.isFinite(data.at) ||
    data.at <= 0
  ) {
    return null;
  }
  const note = normalizeScheduleNote(data.note);
  const schedule: RoomSchedule = note ? { at: data.at, note } : { at: data.at };
  return isScheduleExpired(schedule, now) ? null : schedule;
}

export function sameSchedule(
  a: RoomSchedule | null,
  b: RoomSchedule | null,
): boolean {
  return a === b || (!!a && !!b && a.at === b.at && a.note === b.note);
}

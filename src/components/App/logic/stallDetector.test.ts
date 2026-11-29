import { describe, expect, it } from "vitest";
import {
  FROZEN_MS,
  STALL_POLL_MS,
  StallDetector,
  WAITING_DELAY_MS,
  type StallSample,
} from "./stallDetector";

const base: StallSample = {
  shouldPlay: true,
  waiting: false,
  noData: false,
  time: 10,
  watchTime: true,
};

/** Feeds samples every STALL_POLL_MS; `time(t)` gives currentTime at ms t; returns when it first said buffering */
function run(
  d: StallDetector,
  untilMs: number,
  sample: (t: number) => Partial<StallSample>,
  start = 0,
) {
  let first: number | null = null;
  let last = false;
  for (let t = start; t <= untilMs; t += STALL_POLL_MS) {
    last = d.update({ ...base, ...sample(t) }, t);
    if (last && first === null) {
      first = t;
    }
  }
  return { first, last };
}

describe("StallDetector", () => {
  it("never reports smooth playback", () => {
    const d = new StallDetector();
    expect(run(d, 10_000, (t) => ({ time: 10 + t / 1000 })).first).toBeNull();
  });

  it("also not at a very low speed", () => {
    const d = new StallDetector();
    expect(
      run(d, 10_000, (t) => ({ time: 10 + (t / 1000) * 0.0625 })).first,
    ).toBeNull();
  });

  it("reports a frozen playhead without any event from the browser", () => {
    const d = new StallDetector();
    // Plays for 2 s, then freezes at 12 s
    const { first, last } = run(d, 5000, (t) => ({
      time: 10 + Math.min(t, 2000) / 1000,
    }));
    expect(last).toBe(true);
    expect(first).toBeGreaterThanOrEqual(2000 + FROZEN_MS);
    expect(first).toBeLessThanOrEqual(2000 + FROZEN_MS + STALL_POLL_MS);
  });

  it("clears as soon as the playhead moves again", () => {
    const d = new StallDetector();
    run(d, 2000, () => ({ time: 10 }));
    expect(d.update({ ...base, time: 10 }, 2250)).toBe(true);
    expect(d.update({ ...base, time: 10.2 }, 2500)).toBe(false);
  });

  it("reports `waiting` / no data after the delay, and a hiccup not at all", () => {
    const d = new StallDetector();
    // Waiting while the clock still creeps (so only the event counts)
    const { first } = run(d, 2000, (t) => ({ waiting: true, time: 10 + t }));
    expect(first).toBeGreaterThanOrEqual(WAITING_DELAY_MS);
    expect(first).toBeLessThan(WAITING_DELAY_MS + STALL_POLL_MS);
    const e = new StallDetector();
    expect(e.update({ ...base, noData: true, time: 1 }, 0)).toBe(false);
    expect(e.update({ ...base, noData: false, time: 1.25 }, 250)).toBe(false);
    expect(e.update({ ...base, noData: true, time: 1.5 }, 500)).toBe(false);
    expect(
      e.update({ ...base, noData: true, time: 1.75 }, 500 + WAITING_DELAY_MS),
    ).toBe(true);
  });

  it("ignores the frozen clock when it doesn't count", () => {
    const d = new StallDetector();
    expect(
      run(d, 5000, () => ({ time: 10, watchTime: false })).first,
    ).toBeNull();
  });

  it("a seek restarts the frozen clock; one to an unbuffered spot counts once it stays put", () => {
    const d = new StallDetector();
    run(d, 1000, (t) => ({ time: 10 + t / 1000 }));
    // Seek to 400 s and nothing plays there
    const { first } = run(d, 3000, () => ({ time: 400 }), 1250);
    expect(first).toBeGreaterThanOrEqual(1250 + FROZEN_MS);
    expect(first).toBeLessThan(1250 + FROZEN_MS + STALL_POLL_MS);
  });

  it("resets while it shouldn't play (paused, ended), so resuming doesn't count the pause", () => {
    const d = new StallDetector();
    run(d, 400, () => ({ time: 10 }));
    expect(
      run(d, 5000, () => ({ time: 10, shouldPlay: false }), 500).first,
    ).toBeNull();
    // Just resumed: starts counting from here
    expect(d.update({ ...base, time: 10 }, 5250)).toBe(false);
    expect(d.update({ ...base, waiting: true, time: 10 }, 5500)).toBe(false);
    expect(d.update({ ...base, time: 10.1 }, 5750)).toBe(false);
  });
});

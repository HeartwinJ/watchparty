import { describe, expect, it } from "vitest";
import { shouldAutoAdvance, swipeDirection, wrapIndex } from "./carousel";

describe("the hero carousel", () => {
  it("wraps around both ways", () => {
    expect(wrapIndex(5, 5)).toBe(0);
    expect(wrapIndex(-1, 5)).toBe(4);
    expect(wrapIndex(3, 0)).toBe(0);
  });

  it("moves on by itself only when nothing stops it", () => {
    const base = {
      count: 5,
      paused: false,
      reducedMotion: false,
      hidden: false,
    };
    expect(shouldAutoAdvance(base)).toBe(true);
    expect(shouldAutoAdvance({ ...base, count: 1 })).toBe(false);
    expect(shouldAutoAdvance({ ...base, paused: true })).toBe(false);
    expect(shouldAutoAdvance({ ...base, reducedMotion: true })).toBe(false);
    expect(shouldAutoAdvance({ ...base, hidden: true })).toBe(false);
  });

  it("reads swipes, not taps or scrolls", () => {
    expect(swipeDirection(-80, 5)).toBe(1);
    expect(swipeDirection(80, 5)).toBe(-1);
    expect(swipeDirection(10, 0)).toBe(0);
    expect(swipeDirection(-60, 80)).toBe(0);
  });
});

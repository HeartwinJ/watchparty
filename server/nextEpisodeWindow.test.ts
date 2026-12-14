import { describe, expect, it } from "vitest";
import {
  CREDITS_WINDOW_MAX_S,
  CREDITS_WINDOW_MIN_S,
  nextEpisodeWindow,
} from "./nextEpisodeWindow.ts";
import {
  NEXT_EPISODE_OFFSET_MAX,
  NEXT_EPISODE_OFFSET_MIN,
} from "./roomSettings.ts";

const credits = (start: number, id = "introdb:credits") => ({
  id,
  kind: "credits" as const,
  start,
  end: 600,
});
const intro = {
  id: "introdb:intro",
  kind: "intro" as const,
  start: 30,
  end: 90,
};

describe("nextEpisodeWindow", () => {
  it("starts the card when the credits start", () => {
    expect(
      nextEpisodeWindow({
        offset: 25,
        duration: 600,
        segments: [intro, credits(570)],
      }),
    ).toBe(30);
  });

  it("rounds up", () => {
    expect(
      nextEpisodeWindow({
        offset: 25,
        duration: 600.4,
        segments: [credits(560)],
      }),
    ).toBe(41);
  });

  it("uses the offset without credits or segments", () => {
    expect(
      nextEpisodeWindow({ offset: 25, duration: 600, segments: [intro] }),
    ).toBe(25);
    expect(nextEpisodeWindow({ offset: 40, duration: 600, segments: [] })).toBe(
      40,
    );
    expect(
      nextEpisodeWindow({ offset: 40, duration: 600, segments: null }),
    ).toBe(40);
  });

  it("uses the offset while the duration is unknown", () => {
    for (const duration of [null, undefined, 0, -5, Number.NaN, Infinity]) {
      expect(
        nextEpisodeWindow({ offset: 25, duration, segments: [credits(570)] }),
      ).toBe(25);
    }
  });

  it("uses the last credits segment", () => {
    expect(
      nextEpisodeWindow({
        offset: 25,
        duration: 600,
        segments: [credits(580, "b"), credits(500, "a")],
      }),
    ).toBe(20);
  });

  it("ignores credits outside 5–300 s before the end (bad data)", () => {
    const at = (start: number) =>
      nextEpisodeWindow({
        offset: 25,
        duration: 1200,
        segments: [credits(start)],
      });
    expect(at(1197)).toBe(25); // 3 s
    expect(at(1195)).toBe(5);
    expect(at(900)).toBe(300);
    expect(at(899)).toBe(25); // 301 s
    expect(at(1300)).toBe(25); // after the end (another release)
  });

  it("matches the setting's range", () => {
    expect(CREDITS_WINDOW_MIN_S).toBe(NEXT_EPISODE_OFFSET_MIN);
    expect(CREDITS_WINDOW_MAX_S).toBe(NEXT_EPISODE_OFFSET_MAX);
  });
});

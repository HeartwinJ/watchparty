import { describe, expect, it } from "vitest";
import {
  applyRoomSettingsPatch,
  createSettingsLimiter,
  DEFAULT_ROOM_SETTINGS,
  diffRoomSettings,
  normalizeNextEpisodeOffset,
  normalizeRoomSettings,
  normalizeRoomTitle,
  parseRoomSettingsPatch,
} from "./roomSettings.ts";

describe("normalizeRoomTitle", () => {
  it("trims, collapses whitespace and strips control characters", () => {
    expect(normalizeRoomTitle("  Movie   night \n")).toBe("Movie night");
    expect(normalizeRoomTitle("a\u0000b\u0007c\u001b[31m")).toBe("a b c [31m");
    expect(normalizeRoomTitle("left\u202Eright")).toBe("left right");
    expect(normalizeRoomTitle("   ")).toBe("");
  });

  it("limits to 60 characters without splitting emoji", () => {
    expect(normalizeRoomTitle("x".repeat(100))).toBe("x".repeat(60));
    const emoji = "🍿".repeat(70);
    const out = normalizeRoomTitle(emoji)!;
    expect(Array.from(out)).toHaveLength(60);
    expect(out).toBe("🍿".repeat(60));
  });

  it("rejects non-strings", () => {
    expect(normalizeRoomTitle(42)).toBeUndefined();
    expect(normalizeRoomTitle(null)).toBeUndefined();
  });
});

describe("normalizeNextEpisodeOffset", () => {
  it("clamps to 5–300 and rounds to whole seconds", () => {
    expect(normalizeNextEpisodeOffset(30)).toBe(30);
    expect(normalizeNextEpisodeOffset(0)).toBe(5);
    expect(normalizeNextEpisodeOffset(-10)).toBe(5);
    expect(normalizeNextEpisodeOffset(500)).toBe(300);
    expect(normalizeNextEpisodeOffset(29.6)).toBe(30);
  });

  it("rejects non-numbers", () => {
    expect(normalizeNextEpisodeOffset("30")).toBeUndefined();
    expect(normalizeNextEpisodeOffset(NaN)).toBeUndefined();
    expect(normalizeNextEpisodeOffset(Infinity)).toBeUndefined();
  });
});

describe("parseRoomSettingsPatch", () => {
  it("keeps valid keys and drops unknown or mistyped ones", () => {
    expect(
      parseRoomSettingsPatch({
        title: " Hi ",
        readyCheck: "yes",
        nextEpisodeOffset: 400,
        __proto__: { readyCheck: true },
        extra: 1,
      }),
    ).toEqual({ title: "Hi", nextEpisodeOffset: 300 });
    expect(parseRoomSettingsPatch({ readyCheck: true })).toEqual({
      readyCheck: true,
    });
    expect(
      parseRoomSettingsPatch({ autoSyncSubtitles: true, readyCheck: 0 }),
    ).toEqual({ autoSyncSubtitles: true });
    expect(parseRoomSettingsPatch({ autoSyncSubtitles: "on" })).toBeUndefined();
  });

  it("accepts notifications only as a boolean", () => {
    expect(parseRoomSettingsPatch({ notifications: true })).toEqual({
      notifications: true,
    });
    expect(parseRoomSettingsPatch({ notifications: false })).toEqual({
      notifications: false,
    });
    expect(parseRoomSettingsPatch({ notifications: "on" })).toBeUndefined();
    expect(parseRoomSettingsPatch({ notifications: 1 })).toBeUndefined();
    // Old rooms (no key) get it off
    expect(normalizeRoomSettings({ title: "x" }).notifications).toBe(false);
    expect(
      diffRoomSettings(DEFAULT_ROOM_SETTINGS, {
        ...DEFAULT_ROOM_SETTINGS,
        notifications: true,
      }),
    ).toEqual(["notifications"]);
  });

  it("takes skip intro as a switch plus fallback seconds in 0–600", () => {
    expect(parseRoomSettingsPatch({ skipIntro: true })).toEqual({
      skipIntro: true,
    });
    expect(parseRoomSettingsPatch({ skipIntroFallback: 89.6 })).toEqual({
      skipIntroFallback: 90,
    });
    expect(parseRoomSettingsPatch({ skipIntroFallback: 5000 })).toEqual({
      skipIntroFallback: 600,
    });
    expect(parseRoomSettingsPatch({ skipIntroFallback: -3 })).toEqual({
      skipIntroFallback: 0,
    });
    expect(parseRoomSettingsPatch({ skipIntro: "90" })).toBeUndefined();
    expect(parseRoomSettingsPatch({ skipIntro: NaN })).toBeUndefined();
    expect(parseRoomSettingsPatch({ skipIntroFallback: "9" })).toBeUndefined();
  });

  it("migrates the old numeric skip intro", () => {
    expect(parseRoomSettingsPatch({ skipIntro: 90 })).toEqual({
      skipIntro: true,
      skipIntroFallback: 90,
    });
    expect(parseRoomSettingsPatch({ skipIntro: 89.6 })).toEqual({
      skipIntro: true,
      skipIntroFallback: 90,
    });
    expect(parseRoomSettingsPatch({ skipIntro: 0 })).toEqual({
      skipIntro: false,
      skipIntroFallback: 0,
    });
    expect(parseRoomSettingsPatch({ skipIntro: 5000 })).toEqual({
      skipIntro: true,
      skipIntroFallback: 600,
    });
    // An explicit fallback wins over the old number
    expect(
      parseRoomSettingsPatch({ skipIntro: 30, skipIntroFallback: 10 }),
    ).toEqual({ skipIntro: true, skipIntroFallback: 10 });
    expect(normalizeRoomSettings({ skipIntro: 45 })).toMatchObject({
      skipIntro: true,
      skipIntroFallback: 45,
    });
    expect(normalizeRoomSettings({ skipIntro: 0 })).toMatchObject({
      skipIntro: false,
      skipIntroFallback: 0,
    });
  });

  it("returns undefined when nothing valid is left", () => {
    expect(parseRoomSettingsPatch(null)).toBeUndefined();
    expect(parseRoomSettingsPatch("title")).toBeUndefined();
    expect(parseRoomSettingsPatch([])).toBeUndefined();
    expect(parseRoomSettingsPatch({ readyCheck: 1 })).toBeUndefined();
  });
});

describe("normalizeRoomSettings", () => {
  it("gives the default for old rooms and fills gaps", () => {
    expect(normalizeRoomSettings(undefined)).toEqual(DEFAULT_ROOM_SETTINGS);
    expect(DEFAULT_ROOM_SETTINGS).toEqual({
      title: "",
      readyCheck: true,
      nextEpisodeOffset: 25,
      autoSyncSubtitles: false,
      skipIntro: false,
      skipIntroFallback: 0,
      sponsorBlock: ["sponsor", "selfpromo", "interaction"],
      notifications: false,
    });
    expect(normalizeRoomSettings({ title: "Friday", junk: true })).toEqual({
      title: "Friday",
      readyCheck: true,
      nextEpisodeOffset: 25,
      autoSyncSubtitles: false,
      skipIntro: false,
      skipIntroFallback: 0,
      sponsorBlock: ["sponsor", "selfpromo", "interaction"],
      notifications: false,
    });
  });
});

describe("applyRoomSettingsPatch / diffRoomSettings", () => {
  it("reports only keys that changed", () => {
    const current = { ...DEFAULT_ROOM_SETTINGS };
    const noop = applyRoomSettingsPatch(current, {
      title: "",
      readyCheck: true,
    });
    expect(noop.changed).toEqual([]);
    expect(noop.settings).toBe(current);

    const res = applyRoomSettingsPatch(current, {
      title: "",
      nextEpisodeOffset: 30,
    });
    expect(res.changed).toEqual(["nextEpisodeOffset"]);
    expect(res.settings).toEqual({ ...current, nextEpisodeOffset: 30 });
    expect(diffRoomSettings(current, res.settings)).toEqual([
      "nextEpisodeOffset",
    ]);
  });
});

describe("sponsorBlock setting", () => {
  it("parses categories and compares them by value", () => {
    expect(
      parseRoomSettingsPatch({ sponsorBlock: ["intro", "sponsor", "x"] }),
    ).toEqual({ sponsorBlock: ["sponsor", "intro"] });
    expect(parseRoomSettingsPatch({ sponsorBlock: "sponsor" })).toBe(undefined);
    const current = { ...DEFAULT_ROOM_SETTINGS };
    const same = applyRoomSettingsPatch(current, {
      sponsorBlock: ["sponsor", "selfpromo", "interaction"],
      notifications: false,
    });
    expect(same.changed).toEqual([]);
    const off = applyRoomSettingsPatch(current, { sponsorBlock: [] });
    expect(off.changed).toEqual(["sponsorBlock"]);
    expect(
      applyRoomSettingsPatch(current, { sponsorBlock: ["sponsor"] }).changed,
    ).toEqual(["sponsorBlock"]);
  });
});

describe("createSettingsLimiter", () => {
  it("allows a burst, then waits for the window", () => {
    const limiter = createSettingsLimiter({ max: 3, windowMs: 1000 });
    expect(limiter.allow(0)).toBe(true);
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(2)).toBe(true);
    expect(limiter.allow(3)).toBe(false);
    expect(limiter.allow(1001)).toBe(true);
  });
});

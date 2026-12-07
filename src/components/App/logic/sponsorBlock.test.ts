import { describe, expect, it } from "vitest";
import {
  activeSponsorSegments,
  describeSponsorCategories,
  sponsorSegmentAt,
  sponsorSkipText,
} from "./sponsorBlock";

const V = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const segments: SponsorSegment[] = [
  { uuid: "s1", category: "sponsor", start: 10, end: 40 },
  { uuid: "i1", category: "intro", start: 0, end: 5 },
  { uuid: "s2", category: "sponsor", start: 100, end: 130 },
];
const info: SponsorSegmentsInfo = { video: V, segments, unskipped: ["s2"] };

describe("activeSponsorSegments", () => {
  it("keeps enabled categories of the current video that nobody chose to watch", () => {
    expect(activeSponsorSegments(info, ["sponsor"], V)).toEqual([segments[0]]);
    expect(activeSponsorSegments(info, ["sponsor", "intro"], V)).toEqual([
      segments[0],
      segments[1],
    ]);
    expect(activeSponsorSegments(info, [], V)).toEqual([]);
    expect(activeSponsorSegments(info, undefined, V)).toEqual([]);
    expect(activeSponsorSegments(info, ["sponsor"], "other")).toEqual([]);
    expect(activeSponsorSegments(null, ["sponsor"], V)).toEqual([]);
  });
});

describe("sponsorSegmentAt", () => {
  it("finds the segment we're in, unless it's nearly over", () => {
    expect(sponsorSegmentAt(segments, 10)?.uuid).toBe("s1");
    expect(sponsorSegmentAt(segments, 39)?.uuid).toBe("s1");
    expect(sponsorSegmentAt(segments, 39.5)).toBeUndefined();
    expect(sponsorSegmentAt(segments, 9.9)).toBeUndefined();
    expect(sponsorSegmentAt(segments, NaN)).toBeUndefined();
  });
});

describe("texts", () => {
  it("names the skip and its length", () => {
    expect(
      sponsorSkipText({ uuid: "a", category: "sponsor", start: 10, end: 42.4 }),
    ).toBe("Skipped sponsor (0:32)");
    expect(
      sponsorSkipText({ uuid: "a", category: "outro", start: 0, end: 75 }),
    ).toBe("Skipped endcard (1:15)");
  });

  it("summarizes the categories", () => {
    expect(describeSponsorCategories([])).toBe("off");
    expect(describeSponsorCategories(undefined)).toBe("off");
    expect(describeSponsorCategories(["sponsor"])).toBe("sponsors");
    expect(describeSponsorCategories(["intro", "sponsor"])).toBe(
      "sponsors and intros",
    );
    expect(
      describeSponsorCategories([
        "sponsor",
        "selfpromo",
        "interaction",
        "intro",
      ]),
    ).toBe("sponsors, self-promotion and 2 more");
  });
});

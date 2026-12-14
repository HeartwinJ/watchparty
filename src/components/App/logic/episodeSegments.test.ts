import { describe, expect, it } from "vitest";
import {
  autoSkipEpisodeSegments,
  episodeSegmentsFor,
  episodeSkipText,
  skipButtonLabel,
  skipButtonSegments,
} from "./episodeSegments";
import { segmentAt, segmentLength } from "./segments";

const V = "https://example.com/ep.mkv";
const recap: EpisodeSegment = { id: "r", kind: "recap", start: 0, end: 40 };
const intro: EpisodeSegment = { id: "i", kind: "intro", start: 60, end: 120 };
const credits: EpisodeSegment = {
  id: "c",
  kind: "credits",
  start: 1300,
  end: 1400,
};
const info = (unskipped: string[] = []): EpisodeSegmentsInfo => ({
  video: V,
  segments: [recap, intro, credits],
  unskipped,
});

describe("episode segments", () => {
  it("only for the current video", () => {
    expect(episodeSegmentsFor(info(), V)).toHaveLength(3);
    expect(episodeSegmentsFor(info(), "other")).toEqual([]);
    expect(episodeSegmentsFor(null, V)).toEqual([]);
  });

  it("auto skips intros only while Skip intro is on, not the ones someone chose to watch", () => {
    expect(autoSkipEpisodeSegments(info(), true, V)).toEqual([intro]);
    expect(autoSkipEpisodeSegments(info(), false, V)).toEqual([]);
    expect(autoSkipEpisodeSegments(info(["i"]), true, V)).toEqual([]);
    expect(autoSkipEpisodeSegments(info(), true, "other")).toEqual([]);
  });

  it("offers a button for recaps and the intros the room doesn't skip, never credits", () => {
    expect(skipButtonSegments(info(), true, V)).toEqual([recap]);
    expect(skipButtonSegments(info(), false, V)).toEqual([recap, intro]);
    expect(skipButtonSegments(info(["i"]), true, V)).toEqual([recap, intro]);
    expect(skipButtonSegments(null, false, V)).toEqual([]);
  });

  it("names things", () => {
    expect(skipButtonLabel("intro")).toBe("Skip intro");
    expect(skipButtonLabel("recap")).toBe("Skip recap");
    expect(episodeSkipText({ ...intro, manual: false })).toBe(
      "Skipped intro (1:00)",
    );
    expect(episodeSkipText({ ...recap, manual: true })).toBe(
      "Skipped recap (0:40)",
    );
  });
});

describe("segments", () => {
  it("finds the segment we're in, unless it's nearly over", () => {
    expect(segmentAt([intro], 59)).toBeUndefined();
    expect(segmentAt([intro], 60)).toBe(intro);
    expect(segmentAt([intro], 119)).toBe(intro);
    expect(segmentAt([intro], 119.5)).toBeUndefined();
    expect(segmentAt([intro], NaN)).toBeUndefined();
  });

  it("formats a length", () => {
    expect(segmentLength({ start: 0, end: 0.2 })).toBe("0:01");
    expect(segmentLength({ start: 10, end: 100 })).toBe("1:30");
  });
});

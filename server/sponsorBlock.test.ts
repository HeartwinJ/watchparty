import { describe, expect, it, vi } from "vitest";
import {
  createSponsorBlock,
  normalizeSponsorCategories,
  parseSponsorSegments,
  parseSponsorSkipCommand,
  SPONSOR_SKIP_COOLDOWN_MS,
  SPONSORBLOCK_URL,
  sponsorBlockUrl,
  sponsorHashPrefix,
  SponsorSkipTracker,
} from "./sponsorBlock.ts";

const VIDEO = "dQw4w9WgXcQ";
const answer = (segments: unknown[], videoID = VIDEO) => [
  { videoID: "other00000a", segments: [] },
  { videoID, segments },
];
const seg = (over: Record<string, unknown> = {}) => ({
  category: "sponsor",
  actionType: "skip",
  segment: [10, 40],
  UUID: "abc123",
  videoDuration: 300,
  ...over,
});

describe("sponsorBlockUrl", () => {
  it("defaults to the public server, trims slashes and can be turned off", () => {
    expect(sponsorBlockUrl("")).toBe(SPONSORBLOCK_URL);
    expect(sponsorBlockUrl(undefined)).toBe(SPONSORBLOCK_URL);
    expect(sponsorBlockUrl("http://sb.lan:8080/")).toBe("http://sb.lan:8080");
    for (const off of ["off", "OFF", "false", "0", "no", "none", "disabled"]) {
      expect(sponsorBlockUrl(off)).toBeNull();
    }
  });
});

describe("normalizeSponsorCategories", () => {
  it("keeps known categories once, in the settings' order", () => {
    expect(
      normalizeSponsorCategories(["outro", "sponsor", "bogus", "sponsor", 3]),
    ).toEqual(["sponsor", "outro"]);
    expect(normalizeSponsorCategories([])).toEqual([]);
    expect(normalizeSponsorCategories("sponsor")).toBeUndefined();
    expect(normalizeSponsorCategories(new Array(51).fill("sponsor"))).toBe(
      undefined,
    );
  });
});

describe("parseSponsorSegments", () => {
  it("picks the video's skip segments, validated and sorted", () => {
    const parsed = parseSponsorSegments(
      answer([
        seg({ UUID: "late", segment: [100, 120.12345], category: "outro" }),
        seg(),
        seg({ UUID: "abc123" }), // duplicate
        seg({ UUID: "mute", actionType: "mute" }),
        seg({ UUID: "poi", category: "poi_highlight" }),
        seg({ UUID: "short", segment: [5, 5.5] }),
        seg({ UUID: "neg", segment: [-1, 5] }),
        seg({ UUID: "bad uuid!" }),
        seg({ UUID: "nan", segment: [1, "x"] }),
        seg({ UUID: "three", segment: [1, 2, 3] }),
        null,
      ]),
      VIDEO,
    );
    expect(parsed).toEqual([
      { uuid: "abc123", category: "sponsor", start: 10, end: 40 },
      { uuid: "late", category: "outro", start: 100, end: 120.123 },
    ]);
  });

  it("is empty for other videos and junk", () => {
    expect(parseSponsorSegments(answer([seg()], "zzzzzzzzzzz"), VIDEO)).toEqual(
      [],
    );
    expect(parseSponsorSegments({}, VIDEO)).toEqual([]);
    expect(parseSponsorSegments([{ videoID: VIDEO }], VIDEO)).toEqual([]);
  });
});

describe("createSponsorBlock", () => {
  const ok = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });

  it("asks by hash prefix only, and caches", async () => {
    const fetchFn = vi.fn(async () => ok(answer([seg()])));
    const sb = createSponsorBlock({ baseUrl: "https://sb.example/", fetchFn });
    expect(await sb.segments(VIDEO)).toHaveLength(1);
    expect(await sb.segments(VIDEO)).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const url = String((fetchFn.mock.calls[0] as unknown[])[0]);
    expect(url).toMatch(
      new RegExp(
        `^https://sb\\.example/api/skipSegments/${sponsorHashPrefix(VIDEO)}\\?`,
      ),
    );
    expect(url).not.toContain(VIDEO);
    expect(sponsorHashPrefix(VIDEO)).toMatch(/^[0-9a-f]{4}$/);
  });

  it("treats 404 as no segments and doesn't cache other failures", async () => {
    let status = 404;
    const fetchFn = vi.fn(async () => new Response("", { status }));
    const sb = createSponsorBlock({ baseUrl: "https://sb.example", fetchFn });
    expect(await sb.segments(VIDEO)).toEqual([]);
    status = 500;
    const other = "aaaaaaaaaaa";
    await expect(sb.segments(other)).rejects.toThrow("sponsorblock");
    await expect(sb.segments(other)).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("never fetches for ids that aren't YouTube ids", async () => {
    const fetchFn = vi.fn();
    const sb = createSponsorBlock({ baseUrl: "https://sb.example", fetchFn });
    expect(await sb.segments("../../x")).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("parseSponsorSkipCommand", () => {
  it("accepts skip and undo", () => {
    expect(parseSponsorSkipCommand({ uuid: "a" })).toEqual({
      action: "skip",
      uuid: "a",
    });
    expect(parseSponsorSkipCommand({ action: "undo", uuid: "a" })).toEqual({
      action: "undo",
      uuid: "a",
    });
    expect(parseSponsorSkipCommand({ action: "x", uuid: "a" })).toBeUndefined();
    expect(parseSponsorSkipCommand({ uuid: 1 })).toBeUndefined();
    expect(parseSponsorSkipCommand({ uuid: "a".repeat(101) })).toBeUndefined();
    expect(parseSponsorSkipCommand(null)).toBeUndefined();
  });
});

describe("SponsorSkipTracker", () => {
  const segments: SponsorSegment[] = [
    { uuid: "s1", category: "sponsor", start: 10, end: 40 },
    { uuid: "o1", category: "outro", start: 200, end: 230 },
  ];

  it("only loads segments for the current video", () => {
    const t = new SponsorSkipTracker();
    t.reset("v1");
    expect(t.snapshot()).toBeNull();
    expect(t.load("v0", segments)).toBe(false);
    expect(t.loaded).toBe(false);
    expect(t.load("v1", segments)).toBe(true);
    expect(t.snapshot()).toEqual({ video: "v1", segments, unskipped: [] });
    t.reset("v2");
    expect(t.snapshot()).toBeNull();
  });

  it("skips enabled segments once per cooldown, never after an undo", () => {
    const t = new SponsorSkipTracker();
    t.reset("v1");
    t.load("v1", segments);
    expect(t.skip("o1", ["sponsor"], 0)).toBeNull();
    expect(t.skip("nope", ["sponsor"], 0)).toBeNull();
    expect(t.skip("s1", ["sponsor"], 1000)).toEqual(segments[0]);
    expect(t.skip("s1", ["sponsor"], 2000)).toBeNull();
    expect(t.skip("s1", ["sponsor"], 1000 + SPONSOR_SKIP_COOLDOWN_MS)).toEqual(
      segments[0],
    );
    expect(t.undo("s1")).toEqual(segments[0]);
    expect(t.undo("nope")).toBeNull();
    expect(t.skip("s1", ["sponsor"], 1e9)).toBeNull();
    expect(t.snapshot()?.unskipped).toEqual(["s1"]);
  });
});

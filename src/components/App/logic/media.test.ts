import { describe, expect, it } from "vitest";
import {
  classifyMedia,
  findSharer,
  getAttachedDisplayName,
  getMediaDisplayName,
  hasDuration,
  isWebRTCShare,
  shortUrlTitle,
  urlFileName,
  usesYouTube,
} from "./media";

describe("classifyMedia", () => {
  it.each([
    [undefined, "none"],
    ["", "none"],
    ["https://www.youtube.com/watch?v=abc", "youtube"],
    ["https://youtu.be/abc", "youtube"],
    ["screenshare://someone", "screenshare"],
    ["fileshare://someone", "fileshare"],
    ["https://example.com/live/manifest.mpd", "dash"],
    ["https://example.com/stream.m3u8", "hls"],
    ["https://example.com/movie.mp4", "direct"],
    ["https://example.com/movie.mkv?token=1", "direct"],
    ["https://example.com/x.mpegts", "other"],
    ["https://www.reddit.com/r/videos/comments/1", "other"],
    ["magnet:?xt=urn:btih:abc", "other"],
  ] as const)("classifies %s as %s", (url, kind) => {
    expect(classifyMedia(url)).toBe(kind);
  });
});

describe("predicates", () => {
  it("usesYouTube / hasDuration / isWebRTCShare", () => {
    expect(usesYouTube("https://youtu.be/x")).toBe(true);
    expect(usesYouTube("https://example.com/a.mp4")).toBe(false);
    expect(hasDuration("https://example.com/a.mp4")).toBe(true);
    expect(hasDuration("screenshare://a")).toBe(false);
    expect(isWebRTCShare("screenshare://a")).toBe(true);
    expect(isWebRTCShare("fileshare://a")).toBe(true);
    expect(isWebRTCShare("https://example.com/a.mp4")).toBe(false);
  });

  it("findSharer returns the participant sharing", () => {
    expect(findSharer([{ id: "a" }, { id: "b", isScreenShare: true }])).toEqual(
      {
        id: "b",
        isScreenShare: true,
      },
    );
    expect(findSharer([{ id: "a" }])).toBeUndefined();
  });
});

describe("getMediaDisplayName", () => {
  const ctx = {
    participants: [{ id: "u1", isScreenShare: true }],
    nameMap: { u1: "Alex" },
  };

  it("returns empty for no input", () => {
    expect(getMediaDisplayName(undefined, ctx)).toBe("");
    expect(getMediaDisplayName("", ctx)).toBe("");
  });

  it("names screen and file shares after the sharer", () => {
    expect(getMediaDisplayName("screenshare://u1", ctx)).toBe("Alex's screen");
    expect(getMediaDisplayName("fileshare://u1", ctx)).toBe("Alex's file");
  });

  it("takes the sharer from the URL when the roster hasn't caught up", () => {
    const lagging = { ...ctx, participants: [], nameMap: { u2: "Sam" } };
    expect(getMediaDisplayName("screenshare://u2", lagging)).toBe(
      "Sam's screen",
    );
    expect(getMediaDisplayName("fileshare://u2@x", lagging)).toBe("Sam's file");
  });

  it("never shows undefined for an unknown sharer", () => {
    const empty = { ...ctx, participants: [], nameMap: {} };
    expect(getMediaDisplayName("screenshare://gone", empty)).toBe(
      "a shared screen",
    );
    expect(getMediaDisplayName("fileshare://gone", empty)).toBe(
      "a shared file",
    );
  });

  it("uses the displayName of proxied URLs", () => {
    expect(
      getMediaDisplayName(
        "https://host/proxy?url=x&displayName=My%20Movie",
        ctx,
      ),
    ).toBe("My Movie");
    expect(getMediaDisplayName("https://host/proxy?url=x", ctx)).toBe("host");
  });

  it("shows links as their short title, never the address", () => {
    expect(getMediaDisplayName("https://example.com/a.mp4?t=1", ctx)).toBe(
      "a.mp4",
    );
    expect(getMediaDisplayName("https://youtu.be/xyz?si=1", ctx)).toBe(
      "YouTube · xyz",
    );
  });
});

const TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_dBjftJeZ4CVP-mB92K27";

describe("urlFileName", () => {
  it.each([
    ["https://u:p@cdn.example.com/tok/My%20Movie.mp4?sig=1#x", "My Movie.mp4"],
    ["https://example.com/tok/stream.m3u8", "stream.m3u8"],
    ["https://example.com/a.mp4/", "a.mp4"],
    // No scheme
    ["user:pass@example.com/tok/a.mp4?sig=1", "a.mp4"],
    ["folder/My%20Show.S01E02.mkv?dl=1", "My Show.S01E02.mkv"],
    // Encoded folders, as some storage links have
    ["https://example.com/o/tok%2Fsub%2Fa.mp4?alt=media", "a.mp4"],
    ["https://proxy.example.com/https%3A%2F%2Fu%3Ap%40h%2Fa.mp4", "a.mp4"],
    // A broken encoding is kept as it is
    ["https://example.com/tok/100%25%zz.mkv", "100%25%zz.mkv"],
    // Long names made of words
    [
      "https://example.com/The_Lord_of_the_Rings_The_Fellowship_of_the_Ring.mkv",
      "The_Lord_of_the_Rings_The_Fellowship_of_the_Ring.mkv",
    ],
  ])("%s → %s", (url, name) => {
    expect(urlFileName(url)).toBe(name);
  });

  it.each([
    "https://example.com/",
    "https://example.com",
    "https://example.com/stream/SECRET",
    `https://example.com/${TOKEN}.mp4`,
    `https://example.com/${"a1".repeat(30)}.mp4`,
    `https://example.com/${"a ".repeat(120)}.mp4`,
    "https://example.com/a.mp4%3Fsig%3Dx.mp4",
    "https://example.com/tok%252Fa.mp4",
    "https://proxy.example.com/https%3A%2F%2Fu%3Ap%40h.com",
    "https://example.com/tok%2Fa%zz.mp4",
    "https://exa mple.com/a.mp4",
  ])("finds no usable name in %s", (url) => {
    expect(urlFileName(url)).toBeUndefined();
  });
});

describe("shortUrlTitle", () => {
  it.each([
    ["https://u:p@files.example.com/tok/a.mp4?sig=1#x", "a.mp4"],
    [
      "https://u:p@files.example.com:8443/tok/SECRET?sig=1",
      "files.example.com",
    ],
    ["user:pass@example.com", "example.com"],
    ["https://exa mple.com/tok?sig=1", "Link"],
    ["not a url", "not a url"],
    ["https://www.youtube.com/watch?v=abc&list=x", "YouTube · abc"],
    ["https://www.youtube.com/", "YouTube video"],
  ])("%s → %s", (url, title) => {
    expect(shortUrlTitle(url)).toBe(title);
  });
});

describe("getAttachedDisplayName edge cases", () => {
  it("ignores fragments without a name, empty names and broken encoding", () => {
    expect(
      getAttachedDisplayName("https://v.example.com/a.mp4"),
    ).toBeUndefined();
    expect(
      getAttachedDisplayName("https://v.example.com/a.mp4#t=10"),
    ).toBeUndefined();
    expect(
      getAttachedDisplayName("https://v.example.com/a.mp4#wp-name="),
    ).toBeUndefined();
    expect(
      getAttachedDisplayName("https://v.example.com/a.mp4#wp-name=%E0%A4%A"),
    ).toBeUndefined();
    expect(
      getAttachedDisplayName(
        "https://v.example.com/a.mp4#t=1&wp-name=Show%20%C2%B7%20S01E02",
      ),
    ).toBe("Show · S01E02");
  });

  it("names a file share after the roster's sharer when the URL's id is unknown", () => {
    expect(
      getMediaDisplayName("fileshare://", {
        participants: [{ id: "u9", isScreenShare: true } as User],
        nameMap: { u9: "Kim" },
      }),
    ).toBe("Kim's file");
  });
});

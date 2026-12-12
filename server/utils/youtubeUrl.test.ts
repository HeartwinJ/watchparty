import { describe, expect, it } from "vitest";
import {
  canonicalYouTubeUrl,
  isYouTubeUrl,
  youTubeVideoId,
  youTubePlaylistId,
  isYouTubeListOrPage,
} from "./youtubeUrl.ts";

const ID = "dQw4w9WgXcQ";
const CANONICAL = `https://www.youtube.com/watch?v=${ID}`;

describe("youTubeVideoId", () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?list=PL1&v=${ID}&t=42s`,
    `https://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?v=${ID}&feature=share`,
    `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `http://www.youtube.com/watch?v=${ID}`,
    `https://WWW.YouTube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abc&t=30`,
    `https://youtu.be/${ID}/`,
    `https://youtube.com/shorts/${ID}?si=abc`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}?si=abc`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/v/${ID}`,
    `  https://youtu.be/${ID}  `,
  ])("finds the id in %s", (url) => {
    expect(youTubeVideoId(url)).toBe(ID);
  });

  it.each([
    "https://example.com/v.mp4",
    `https://example.com/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com.evil.example/watch?v=${ID}`,
    "https://www.youtube.com/@somechannel",
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/watch?v=tooshort",
    "https://youtu.be/",
    `ftp://youtube.com/watch?v=${ID}`,
    "not a url",
    "",
  ])("has no id for %s", (url) => {
    expect(youTubeVideoId(url)).toBeUndefined();
  });
});

describe("isYouTubeUrl", () => {
  it("accepts every YouTube host, also for pages that aren't a video", () => {
    for (const url of [
      CANONICAL,
      `https://m.youtube.com/watch?v=${ID}`,
      `https://music.youtube.com/watch?v=${ID}`,
      `https://youtube.com/shorts/${ID}`,
      `http://youtu.be/${ID}`,
      "https://www.youtube.com/@somechannel",
    ]) {
      expect(isYouTubeUrl(url)).toBe(true);
    }
  });

  it("rejects other links", () => {
    for (const url of [
      "https://example.com/youtube",
      "https://example.com/v.mp4",
      `https://youtube.com.evil.example/watch?v=${ID}`,
      "screenshare://abc",
      "",
    ]) {
      expect(isYouTubeUrl(url)).toBe(false);
    }
  });
});

describe("canonicalYouTubeUrl", () => {
  it("rewrites YouTube video links to one form", () => {
    expect(canonicalYouTubeUrl(`https://m.youtube.com/watch?v=${ID}`)).toBe(
      CANONICAL,
    );
    expect(canonicalYouTubeUrl(`https://youtube.com/shorts/${ID}?si=x`)).toBe(
      CANONICAL,
    );
    expect(canonicalYouTubeUrl(`https://youtu.be/${ID}?t=30`)).toBe(CANONICAL);
    expect(canonicalYouTubeUrl(CANONICAL)).toBe(CANONICAL);
  });

  it("leaves everything else untouched", () => {
    for (const url of [
      "https://example.com/v.mp4#wp-name=Movie",
      "https://www.youtube.com/playlist?list=PL123",
      "screenshare://abc",
      "",
    ]) {
      expect(canonicalYouTubeUrl(url)).toBe(url);
    }
  });
});

describe("youTubePlaylistId", () => {
  it("reads list= from playlist and watch links on YouTube hosts", () => {
    expect(
      youTubePlaylistId("https://www.youtube.com/playlist?list=PLabc_-123"),
    ).toBe("PLabc_-123");
    expect(
      youTubePlaylistId(
        "https://music.youtube.com/watch?v=aaaaaaaaaaa&list=OLAK5uy_x",
      ),
    ).toBe("OLAK5uy_x");
    expect(
      youTubePlaylistId("https://www.youtube.com/watch?v=aaaaaaaaaaa"),
    ).toBe(undefined);
    expect(youTubePlaylistId("https://example.com/?list=PLabc")).toBe(
      undefined,
    );
    expect(
      youTubePlaylistId("https://www.youtube.com/playlist?list=bad%20id"),
    ).toBe(undefined);
  });
});

describe("isYouTubeListOrPage", () => {
  it("is true for playlists and YouTube pages that aren't a video", () => {
    expect(
      isYouTubeListOrPage("https://www.youtube.com/playlist?list=PLabc"),
    ).toBe(true);
    expect(
      isYouTubeListOrPage(
        "https://www.youtube.com/watch?v=aaaaaaaaaaa&list=PLabc",
      ),
    ).toBe(true);
    expect(isYouTubeListOrPage("https://www.youtube.com/@channel")).toBe(true);
    expect(
      isYouTubeListOrPage("https://www.youtube.com/watch?v=aaaaaaaaaaa"),
    ).toBe(false);
    expect(isYouTubeListOrPage("https://example.com/a.mp4")).toBe(false);
  });
});

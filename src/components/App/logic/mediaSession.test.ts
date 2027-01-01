import { describe, expect, it } from "vitest";
import {
  nextTrackKind,
  positionNeedsUpdate,
  sessionActions,
  sessionMetadata,
  sessionPosition,
} from "./mediaSession";
import { withDisplayName } from "./media";

const AIO =
  "https://aio.example.com/api/v1/debrid/playback/eyFAKEBLOB/file.mkv";
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt1:2:4",
  imdbId: "tt1",
  season: 2,
  episode: 4,
  title: "Example Show",
  episodeTitle: "Four",
  poster: "https://images.example.com/poster.jpg",
  bingeGroup: null,
};
const base = { videoMeta: null, displayName: "", roomName: "Brave otter" };

describe("sessionMetadata", () => {
  it("is null when nothing plays", () => {
    expect(sessionMetadata({ ...base, roomMedia: "" })).toBeNull();
  });

  it("uses the title, the episode line, the room name and the poster", () => {
    expect(
      sessionMetadata({
        ...base,
        roomMedia: withDisplayName(AIO, "Example Show · S02E04"),
        videoMeta: META,
      }),
    ).toEqual({
      title: "Example Show",
      artist: "S02E04 · Four",
      album: "Brave otter",
      artwork: [{ src: META.poster }],
    });
  });

  it("a movie has no episode line; only web posters are artwork", () => {
    const m = sessionMetadata({
      ...base,
      roomMedia: AIO,
      videoMeta: {
        ...META,
        type: "movie",
        season: null,
        episode: null,
        episodeTitle: null,
        poster: "javascript:alert(1)",
      },
    });
    expect(m).toMatchObject({ title: "Example Show", artist: "", artwork: [] });
  });

  it("falls back to the attached name, then the file name, never the URL", () => {
    expect(
      sessionMetadata({
        ...base,
        roomMedia: withDisplayName(AIO, "Named"),
        displayName: "Named",
      })?.title,
    ).toBe("Named");
    const plain = sessionMetadata({
      ...base,
      roomMedia: AIO,
      displayName: AIO,
    });
    expect(plain?.title).toBe("file.mkv");
    expect(JSON.stringify(plain)).not.toContain("aio.example.com");
    // A display name that is itself a URL is replaced by the link's host
    expect(
      sessionMetadata({
        ...base,
        roomMedia: "https://cdn.example.com/",
        displayName: "https://other.example.com/x",
      })?.title,
    ).toBe("cdn.example.com");
    // ... and one that contains a URL by the kind
    expect(
      sessionMetadata({
        ...base,
        roomMedia: "https://cdn.example.com/watch?id=1",
        displayName: "see https://x.example.com",
      })?.title,
    ).toBe("Video");
  });

  it("names shares and YouTube without URLs", () => {
    expect(
      sessionMetadata({ ...base, roomMedia: "screenshare://abc" })?.title,
    ).toBe("Screen share");
    expect(
      sessionMetadata({ ...base, roomMedia: "fileshare://abc" })?.title,
    ).toBe("Shared file");
    const yt = "https://www.youtube.com/watch?v=abc123";
    expect(
      sessionMetadata({ ...base, roomMedia: yt, displayName: yt })?.title,
    ).toBe("YouTube · abc123");
  });
});

describe("nextTrackKind", () => {
  it("prefers the offered next episode, then the queue", () => {
    expect(nextTrackKind({ playlistLength: 2, nextEpisodeOffered: true })).toBe(
      "nextEpisode",
    );
    expect(
      nextTrackKind({ playlistLength: 1, nextEpisodeOffered: false }),
    ).toBe("queue");
    expect(
      nextTrackKind({ playlistLength: 0, nextEpisodeOffered: false }),
    ).toBeNull();
  });
});

describe("sessionActions", () => {
  const opts = {
    roomMedia: "https://cdn.example.com/a.mp4",
    ghost: false,
    hasDuration: true,
    next: null,
  };
  it("offers play, pause and seeking for a video", () => {
    expect(sessionActions(opts)).toEqual([
      "play",
      "pause",
      "seekbackward",
      "seekforward",
      "seekto",
    ]);
  });
  it("adds next only when something is next", () => {
    expect(sessionActions({ ...opts, next: "queue" })).toContain("nexttrack");
  });
  it("nothing for ghosts or without media", () => {
    expect(sessionActions({ ...opts, ghost: true, next: "queue" })).toEqual([]);
    expect(sessionActions({ ...opts, roomMedia: "" })).toEqual([]);
  });
  it("no seeking for shares or media without a duration", () => {
    expect(
      sessionActions({
        ...opts,
        roomMedia: "fileshare://a",
        hasDuration: false,
      }),
    ).toEqual(["play", "pause"]);
    expect(sessionActions({ ...opts, hasDuration: false })).toEqual([
      "play",
      "pause",
    ]);
  });
});

describe("sessionPosition", () => {
  it("is null without a finite duration (live, loading)", () => {
    expect(
      sessionPosition({ duration: Infinity, position: 5, rate: 1 }),
    ).toBeNull();
    expect(sessionPosition({ duration: NaN, position: 5, rate: 1 })).toBeNull();
    expect(sessionPosition({ duration: 0, position: 0, rate: 1 })).toBeNull();
  });
  it("clamps the position and the rate", () => {
    expect(sessionPosition({ duration: 100, position: 120, rate: 0 })).toEqual({
      duration: 100,
      position: 100,
      playbackRate: 1,
    });
    expect(
      sessionPosition({ duration: 100, position: NaN, rate: 1.5 }),
    ).toEqual({ duration: 100, position: 0, playbackRate: 1.5 });
    expect(
      sessionPosition({ duration: 100, position: -3, rate: NaN })?.position,
    ).toBe(0);
  });
});

describe("positionNeedsUpdate", () => {
  const s = { duration: 100, position: 10, playbackRate: 1 };
  it("sends the first one and changes to or from nothing", () => {
    expect(positionNeedsUpdate(null, null, 0, false)).toBe(true);
    expect(
      positionNeedsUpdate(
        { state: null, at: 0, playing: false },
        null,
        0,
        false,
      ),
    ).toBe(false);
    expect(
      positionNeedsUpdate({ state: null, at: 0, playing: false }, s, 0, false),
    ).toBe(true);
    expect(
      positionNeedsUpdate({ state: s, at: 0, playing: false }, null, 0, false),
    ).toBe(true);
  });
  it("skips positions the OS extrapolates itself", () => {
    const last = { state: s, at: 0, playing: true };
    expect(
      positionNeedsUpdate(last, { ...s, position: 15.2 }, 5000, true),
    ).toBe(false);
    // A seek
    expect(positionNeedsUpdate(last, { ...s, position: 40 }, 5000, true)).toBe(
      true,
    );
    // Paused: the position must stay put
    expect(
      positionNeedsUpdate(
        { state: s, at: 0, playing: false },
        { ...s, position: 10.5 },
        5000,
        false,
      ),
    ).toBe(false);
  });
  it("sends a new rate, duration or play state", () => {
    const last = { state: s, at: 0, playing: true };
    expect(positionNeedsUpdate(last, { ...s, playbackRate: 2 }, 0, true)).toBe(
      true,
    );
    expect(positionNeedsUpdate(last, { ...s, duration: 200 }, 0, true)).toBe(
      true,
    );
    expect(positionNeedsUpdate(last, s, 0, false)).toBe(true);
  });
});

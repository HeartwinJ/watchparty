import { describe, expect, it } from "vitest";
import {
  describeChatCommand,
  describeScheduleChange,
  isPersonlessLine,
} from "./formatChat";

const settings = (change: object) =>
  describeChatCommand("roomSettings", JSON.stringify(change));

describe("describeChatCommand roomSettings", () => {
  it("describes each setting", () => {
    expect(settings({ title: "Friday movies" })).toBe(
      "renamed the room to “Friday movies”",
    );
    expect(settings({ title: "" })).toBe("reset the room name");
    expect(settings({ readyCheck: true })).toBe("turned the ready check on");
    expect(settings({ readyCheck: false })).toBe("turned the ready check off");
    expect(settings({ notifications: true })).toBe("turned notifications on");
    expect(settings({ notifications: false })).toBe("turned notifications off");
    expect(settings({ nextEpisodeOffset: 30 })).toBe(
      "set the next-episode card to 30s before the end",
    );
    expect(settings({ autoSyncSubtitles: true })).toBe(
      "turned subtitle auto-sync on",
    );
    expect(settings({ autoSyncSubtitles: false })).toBe(
      "turned subtitle auto-sync off",
    );
    expect(settings({ skipIntro: 90 })).toBe("set skip intro to 1:30");
    expect(settings({ skipIntro: 15 })).toBe("set skip intro to 0:15");
    expect(settings({ skipIntro: 0 })).toBe("turned off skip intro");
    expect(settings({ skipIntro: true })).toBe(
      "turned on skipping intros automatically",
    );
    expect(settings({ skipIntro: false })).toBe(
      "turned off skipping intros automatically",
    );
    expect(settings({ skipIntroFallback: 90 })).toBe(
      "set videos without intro timestamps to start at 1:30",
    );
    expect(settings({ skipIntroFallback: 0 })).toBe(
      "set videos without intro timestamps to start at the beginning",
    );
    expect(settings({ sponsorBlock: [] })).toBe("turned off SponsorBlock");
    expect(settings({ sponsorBlock: ["sponsor", "intro"] })).toBe(
      "set SponsorBlock to skip sponsors and intros",
    );
  });

  it("describes subtitle timings with a time scale", () => {
    expect(
      describeChatCommand(
        "subtitleOffset",
        JSON.stringify({ offset: 2.35, scale: 0.959041 }),
      ),
    ).toBe("set subtitles +2.35 s · speed 0.959 (23.976→25 fps) for everyone");
    expect(describeChatCommand("subtitleOffset", "1.5")).toBe(
      "set subtitles +1.5 s for everyone",
    );
    expect(describeChatCommand("subtitleOffset", "0")).toBe(
      "reset the subtitle offset",
    );
    expect(
      describeChatCommand(
        "subtitleAutoSync",
        JSON.stringify({ offset: -1, scale: 1.041667 }),
      ),
    ).toBe(
      "auto-synced the subtitles: −1.0 s · speed 1.042 (25→24 fps) for everyone",
    );
    expect(describeChatCommand("subtitleOffset", "{oops")).toBeUndefined();
    expect(describeChatCommand("subtitleOffset", "")).toBeUndefined();
  });

  it("describes the room's subtitle auto-sync", () => {
    expect(describeChatCommand("subtitleAutoSync", "2.35")).toBe(
      "auto-synced the subtitles: +2.35 s for everyone",
    );
    expect(describeChatCommand("subtitleAutoSync", "0")).toBe(
      "auto-synced the subtitles (already in sync)",
    );
    expect(describeChatCommand("subtitleAutoSync", "x")).toBeUndefined();
  });

  it("returns undefined for unknown or broken payloads", () => {
    expect(describeChatCommand("roomSettings", "not json")).toBeUndefined();
    expect(describeChatCommand("roomSettings", undefined)).toBeUndefined();
    expect(describeChatCommand("roomSettings", "null")).toBeUndefined();
    expect(settings({ somethingNew: 1 })).toBeUndefined();
  });
});

describe("describeChatCommand hostTransfer", () => {
  it("names the new host", () => {
    const names: Record<string, string> = { c2: "Alex" };
    expect(
      describeChatCommand("hostTransfer", "c2", undefined, (id) => names[id]),
    ).toBe("made Alex the host");
    expect(describeChatCommand("hostTransfer", "gone")).toBe(
      "made someone the host",
    );
  });
});

describe("describeChatCommand roomPassword", () => {
  it("never shows the password, only what changed", () => {
    expect(describeChatCommand("roomPassword", "changed")).toBe(
      "changed the room password",
    );
    expect(describeChatCommand("roomPassword", "on")).toBe(
      "turned on the room password",
    );
    expect(describeChatCommand("roomPassword", "off")).toBe(
      "turned off the room password",
    );
    expect(
      describeChatCommand("roomPassword", "otter-maple-42"),
    ).toBeUndefined();
  });
});

describe("describeChatCommand nowPlaying", () => {
  const line = (data: object, mediaName?: (url?: string) => string) =>
    describeChatCommand("nowPlaying", JSON.stringify(data), mediaName);

  it("says what started and why", () => {
    expect(line({ via: "queue", title: "Spring" })).toBe(
      "Now playing Spring (from the queue)",
    );
    expect(line({ via: "nextEpisode", title: "Example Show · S01E03" })).toBe(
      "Now playing Example Show · S01E03 (next episode)",
    );
    expect(line({ via: "home", title: "Heat" })).toBe(
      "Now playing Heat (started from Home)",
    );
  });

  it("names a bare URL like a host line", () => {
    expect(
      line({ via: "queue", url: "https://example.com/a.mp4" }, () => "a.mp4"),
    ).toBe("Now playing a.mp4 (from the queue)");
  });

  it("copes with broken payloads", () => {
    expect(describeChatCommand("nowPlaying", "nope")).toBeUndefined();
    expect(line({ via: "queue" })).toBe(
      "Now playing the next video (from the queue)",
    );
  });

  it("has no person", () => {
    expect(isPersonlessLine({ id: "" })).toBe(true);
    expect(isPersonlessLine({ id: "a" })).toBe(false);
  });
});

describe("describeChatCommand host for shares", () => {
  it("says the sharer started sharing, without a name lookup", () => {
    const name = () => "undefined's screen";
    expect(describeChatCommand("host", "screenshare://abc", name)).toBe(
      "started sharing their screen",
    );
    expect(describeChatCommand("host", "fileshare://abc", name)).toBe(
      "started sharing a file",
    );
  });
});

describe("describeChatCommand playback", () => {
  const name = (u?: string) => `<${u}>`;
  it("describes video changes, the queue and playback", () => {
    expect(describeChatCommand("host", "https://a.example/x.mp4", name)).toBe(
      "changed the video to <https://a.example/x.mp4>",
    );
    expect(describeChatCommand("host", "", name)).toBe("stopped the video");
    expect(describeChatCommand("playlistAdd", "u", name)).toBe(
      "added <u> to the queue",
    );
    expect(
      describeChatCommand(
        "playlistAddMany",
        JSON.stringify({ count: 12, title: "Road trip" }),
      ),
    ).toBe("added 12 videos from Road trip to the queue");
    expect(
      describeChatCommand(
        "playlistAddMany",
        JSON.stringify({ count: 1, title: "" }),
      ),
    ).toBe("added 1 video to the queue");
    expect(describeChatCommand("playlistAddMany", "{}")).toBeUndefined();
    expect(describeChatCommand("playlistAddMany", "nope")).toBeUndefined();
    expect(describeChatCommand("seek", "75")).toBe("jumped to 01:15");
    expect(describeChatCommand("play", "0")).toBe("started the video at 00:00");
    expect(describeChatCommand("pause", "3600")).toBe(
      "paused the video at 1:00:00",
    );
    expect(describeChatCommand("playbackRate", "1.5")).toBe(
      "set the speed to 1.5×",
    );
    expect(describeChatCommand("playbackRate", "0")).toBe(
      "set the speed to auto",
    );
    // The default name is the URL itself
    expect(describeChatCommand("playlistAdd", "u")).toBe(
      "added u to the queue",
    );
    // Watch later: the saved title as is (never a URL)
    expect(describeChatCommand("watchlistAdd", "Heat", name)).toBe(
      "saved Heat for later",
    );
    expect(describeChatCommand("something-new", "x")).toBeUndefined();
  });

  it("describes subtitle offsets and resets", () => {
    expect(describeChatCommand("subtitleOffset", "0")).toBe(
      "reset the subtitle offset",
    );
    expect(describeChatCommand("subtitleOffset", "")).toBeUndefined();
    expect(describeChatCommand("subtitleOffset", "{broken")).toBeUndefined();
    expect(
      describeChatCommand("subtitleOffset", JSON.stringify({ offset: "x" })),
    ).toBeUndefined();
    expect(describeChatCommand("subtitleAutoSync", "0")).toBe(
      "auto-synced the subtitles (already in sync)",
    );
    expect(describeChatCommand("subtitleAutoSync", "nope")).toBeUndefined();
  });
});

describe("describeChatCommand schedule", () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = new Date(2026, 11, 18, 21, 0).getTime();
  it("describes setting, changing and clearing the watch time in local time", () => {
    expect(
      describeScheduleChange(
        JSON.stringify({ at, note: "Movie night" }),
        now,
        "en-GB",
      ),
    ).toBe("scheduled “Movie night” for Fri 21:00");
    expect(describeScheduleChange(JSON.stringify({ at }), now, "en-GB")).toBe(
      "scheduled the room for Fri 21:00",
    );
    expect(describeChatCommand("schedule", "")).toBe(
      "cleared the scheduled time",
    );
    expect(describeChatCommand("schedule", "{bad")).toBeUndefined();
    expect(describeChatCommand("schedule", '{"at":"x"}')).toBeUndefined();
    expect(describeChatCommand("schedule", JSON.stringify({ at }))).toMatch(
      /^scheduled the room for /,
    );
  });
});

describe("describeChatCommand episodeSkip", () => {
  it("says what was skipped with the button", () => {
    expect(describeChatCommand("episodeSkip", "intro")).toBe(
      "skipped the intro",
    );
    expect(describeChatCommand("episodeSkip", "recap")).toBe(
      "skipped the recap",
    );
  });
});

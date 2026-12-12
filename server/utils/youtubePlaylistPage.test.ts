import { describe, expect, it } from "vitest";
import { lockup, playlistPageHtml, vid } from "../test/youtubePage.ts";
import {
  parseClockDuration,
  parsePlaylistPage,
} from "./youtubePlaylistPage.ts";

describe("parseClockDuration", () => {
  it("reads m:ss and h:mm:ss badges", () => {
    expect(parseClockDuration("3:55")).toBe(235);
    expect(parseClockDuration("1:02:03")).toBe(3723);
    expect(parseClockDuration("LIVE")).toBe(0);
    expect(parseClockDuration(undefined)).toBe(0);
  });
});

describe("parsePlaylistPage", () => {
  it("reads the title and the main list's videos in order", () => {
    const page = parsePlaylistPage(
      playlistPageHtml("Road trip", [
        lockup(vid("a"), "First", "1:00"),
        lockup(vid("b"), "Second"),
        lockup(vid("a"), "First again"),
        { lockupViewModel: { contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST" } },
        lockup("bad", "Not an id"),
      ]),
    );
    expect(page).toEqual({
      title: "Road trip",
      items: [
        {
          url: `https://www.youtube.com/watch?v=${vid("a")}`,
          name: "First",
          img: `https://i.ytimg.com/vi/${vid("a")}/mqdefault.jpg`,
          channel: "Chan",
          duration: 60,
          type: "youtube",
        },
        expect.objectContaining({ name: "Second", duration: 235 }),
      ],
    });
  });

  it("reads the older playlistVideoRenderer rows and skips unplayable ones", () => {
    const page = parsePlaylistPage(
      playlistPageHtml("", [
        {
          playlistVideoRenderer: {
            videoId: vid("c"),
            title: { runs: [{ text: "Old layout" }] },
            shortBylineText: { runs: [{ text: "Someone" }] },
            lengthSeconds: "90",
          },
        },
        {
          playlistVideoRenderer: {
            videoId: vid("d"),
            title: { simpleText: "" },
          },
        },
        {
          playlistVideoRenderer: {
            videoId: vid("e"),
            isPlayable: false,
          },
        },
      ]),
    );
    expect(page?.items).toEqual([
      expect.objectContaining({
        name: "Old layout",
        channel: "Someone",
        duration: 90,
      }),
      expect.objectContaining({
        name: "YouTube video",
        channel: "",
        duration: 0,
      }),
    ]);
    expect(page?.title).toBe("");
  });

  it("gives null for pages without videos or data", () => {
    expect(parsePlaylistPage("<html></html>")).toBeNull();
    expect(
      parsePlaylistPage("<script>var ytInitialData = {not json};</script>"),
    ).toBeNull();
    expect(parsePlaylistPage(playlistPageHtml("Empty", []))).toBeNull();
    // A title that isn't a string
    const html = playlistPageHtml("x", [lockup(vid("a"))]).replace(
      '"title":"x"',
      '"title":5',
    );
    expect(parsePlaylistPage(html)?.title).toBe("");
  });
});

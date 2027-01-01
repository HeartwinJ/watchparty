import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serverPath } from "../../../utils/api";
import type { RoomState } from "../roomState";
import { useAutoSubtitles } from "./useAutoSubtitles";

const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000002:1:2",
  imdbId: "tt0000002",
  season: 1,
  episode: 2,
  title: "Example Show",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("useAutoSubtitles", () => {
  it("a late answer for the previous episode doesn't replace this one's subtitles", async () => {
    const answers: ((lang: string) => void)[] = [];
    vi.stubGlobal(
      "fetch",
      () =>
        new Promise((resolve) =>
          answers.push((lang) =>
            resolve(
              Response.json([
                { id: lang, lang, label: lang, url: `https://s/${lang}.srt` },
              ]),
            ),
          ),
        ),
    );
    let state: Partial<RoomState> = {};
    const store: Parameters<typeof useAutoSubtitles>[1] = {
      set: (patch) =>
        void (state = { ...state, ...(patch as Partial<RoomState>) }),
    };
    const { rerender } = renderHook(({ m }) => useAutoSubtitles(m, store), {
      initialProps: { m: meta },
    });
    const next = "tt0000002:1:3";
    rerender({ m: { ...meta, id: next, episode: 3 } });
    answers[1]("new");
    await waitFor(() => expect(state.subtitleTracksFor).toBe(next));
    answers[0]("old");
    await new Promise((resolve) => setTimeout(resolve));
    expect(state.subtitleTracksFor).toBe(next);
    expect(state.subtitleTracks?.map((t) => t.label)).toEqual(["new"]);
  });

  it("lists the title's subtitles as auto tracks, and clears them without metadata", async () => {
    const fetch = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify([
            {
              id: "9",
              lang: "en",
              label: "English",
              url: "https://subs.example.com/9.srt",
            },
          ]),
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const store = { set: vi.fn() };
    const { rerender } = renderHook(({ m }) => useAutoSubtitles(m, store), {
      initialProps: { m: meta as VideoMeta | null },
    });
    await waitFor(() =>
      expect(store.set).toHaveBeenCalledWith({
        subtitleTracks: [
          {
            id: "auto-9",
            label: "English",
            lang: "en",
            url: "https://subs.example.com/9.srt",
            detail: "OpenSubtitles",
            source: "auto",
          },
        ],
        subtitleTracksFor: "tt0000002:1:2",
      }),
    );
    expect(String(fetch.mock.calls[0][0])).toBe(
      serverPath + "/addon/subtitles/series/tt0000002%3A1%3A2",
    );
    store.set.mockClear();
    rerender({ m: null });
    expect(store.set).toHaveBeenCalledWith({
      subtitleTracks: undefined,
      subtitleTracksFor: undefined,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

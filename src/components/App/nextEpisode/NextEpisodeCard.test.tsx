import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { NextEpisodeCard, NextEpisodeView } from "./NextEpisodeCard";
import { fakeRoom, renderUi } from "../../../test/renderRoom";
import { renderWithPlayerRoom } from "../../../test/playerRoom";

const meta: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0000001:1:3",
  imdbId: "tt0000001",
  season: 1,
  episode: 3,
  title: "Example Show",
  episodeTitle: "Third",
  poster: null,
  bingeGroup: null,
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const MEDIA = "https://example.com/show-s01e02.mp4";

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

describe("NextEpisodeView", () => {
  it("shows the episode, a live countdown and the actions", () => {
    vi.useFakeTimers();
    let time = 1180;
    const onPlayNow = vi.fn();
    const onCancel = vi.fn();
    render(
      <MantineProvider env="test">
        <NextEpisodeView
          next={{ meta, thumbnail: "https://images.example/t.jpg" }}
          startAt={1200}
          window={25}
          getTime={() => time}
          onPlayNow={onPlayNow}
          onCancel={onCancel}
        />
      </MantineProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Up next · S01E03 · Third",
    );
    expect(screen.getByText("Starts in 20 s")).toBeTruthy();
    time = 1195.5;
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText("Starts in 5 s")).toBeTruthy();
    time = 1200;
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText("Starting…")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Play now/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onPlayNow).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("region", { name: "Up next" }).querySelector("img")?.src,
    ).toBe("https://images.example/t.jpg");
  });
});

describe("NextEpisodeCard", () => {
  const VIDEO = "https://cdn.example.com/ep2.mkv";
  const progress = (episodeSegments: EpisodeSegmentsInfo | null) => {
    const room = fakeRoom({
      roomMedia: VIDEO,
      episodeSegments,
      nextEpisode: {
        ...{ state: "offered", next: { meta, thumbnail: null } },
        ...{ startAt: 1200, at: 1 },
      } as never,
    });
    room.player.current.mockReturnValue({
      getCurrentTime: () => 1140,
    } as never);
    renderUi(<NextEpisodeCard room={room} />);
    const bar = screen
      .getByRole("region", { name: "Up next" })
      .querySelector<HTMLElement>("[aria-hidden]");
    const value = bar?.style.transform;
    cleanup();
    return value;
  };

  it("counts down from the credits when the episode has them", () => {
    // 60 s left: a full bar in the 25 s setting's window, half of the 120 s of credits
    expect(progress(null)).toBe("scaleX(1)");
    expect(
      progress({
        video: VIDEO,
        unskipped: [],
        segments: [
          { id: "introdb:credits", kind: "credits", start: 1080, end: 1200 },
        ],
      }),
    ).toBe("scaleX(0.5)");
  });
});

describe("NextEpisodeCard", () => {
  const next: NextEpisodeInfo = {
    meta: {
      source: "aiostreams",
      type: "series",
      id: "tt0000001:1:3",
      imdbId: "tt0000001",
      season: 1,
      episode: 3,
      title: "Example Show",
      episodeTitle: "Third",
      poster: null,
      bingeGroup: null,
    },
    thumbnail: null,
  } as NextEpisodeInfo;

  it("shows the offer with a countdown from this player's time; Play now / Cancel ask the room", () => {
    const r = renderWithPlayerRoom((room) => <NextEpisodeCard room={room} />, {
      state: {
        roomMedia: MEDIA,
        nextEpisode: { state: "offered", next, startAt: 620, at: 0 },
      },
      media: { time: 600, duration: 620 },
    });
    expect(screen.getByText("Starts in 20 s")).toBeTruthy();
    r.media.time = 615;
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByText("Starts in 5 s")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Play now" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(r.socket.emits("CMD:nextEpisode")).toEqual([
      [{ action: "playNow" }],
      [{ action: "cancel" }],
    ]);
  });

  it("renders nothing without an offer or without media", () => {
    const r = renderWithPlayerRoom((room) => <NextEpisodeCard room={room} />, {
      state: {
        roomMedia: "",
        nextEpisode: { state: "offered", next, startAt: 620, at: 0 },
      },
    });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    r.setState({
      roomMedia: MEDIA,
      nextEpisode: { state: "none", at: 0 },
    });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
  });
});

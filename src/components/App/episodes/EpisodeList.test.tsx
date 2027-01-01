// The episode list in the player's drawer, opened from the real ControlBar over a fake player and socket.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as addons from "../../../api/addons";
import type { Episode, Meta } from "../../../api/addons";
import {
  renderWithPlayerRoom,
  type RenderPlayerOptions,
} from "../../../test/playerRoom";
import * as history from "../../../utils/history";
import type { Room } from "../hooks/useRoom";
import { clearPickerCache } from "../picker/useLoad";
import { ControlBar, type MenuName } from "../player/ControlBar";
import { usePlaybackState } from "../player/usePlaybackState";
import { useSubtitleStyle } from "../player/useSubtitleStyle";
import { useTextTracks } from "../player/useTextTracks";
import * as toasts from "../ui/toast";
import { useRoomUi } from "../ui/RoomUi";
import {
  failureText,
  listedEpisode,
  metaForEpisode,
  rowStatuses,
  seasonLabels,
  seasonOf,
} from "./logic";

const ep = (season: number, episode: number, over: Partial<Episode> = {}) => ({
  id: `tt1:${season}:${episode}`,
  season,
  episode,
  title: `Title ${season}-${episode}`,
  released: "2020-01-01T00:00:00.000Z",
  thumbnail: null,
  ...over,
});
const META = {
  id: "tt1",
  type: "series",
  name: "The Show",
  seasons: [
    { season: 1, episodes: [ep(1, 1), ep(1, 2), ep(1, 3), ep(1, 4)] },
    {
      season: 2,
      episodes: [
        ep(2, 1, { title: null }),
        ep(2, 2, { released: "2999-01-01T00:00:00.000Z" }),
      ],
    },
    { season: 0, episodes: [ep(0, 1)] },
  ],
} as unknown as Meta;
const current: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt1:1:3",
  imdbId: "tt1",
  season: 1,
  episode: 3,
  title: "The Show",
  episodeTitle: "Title 1-3",
  poster: null,
  bingeGroup: "grp",
};
const progress = (episode: number, finished: boolean) =>
  ({
    seriesId: "meta:tt1",
    season: 1,
    episode,
    finished,
  }) as SeriesProgressItem;
const people = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}` })) as User[];

function Bar({ room }: { room: Room }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<MenuName | null>(null);
  const playback = usePlaybackState(room);
  const tracks = useTextTracks(room);
  const [style, setStyle] = useSubtitleStyle();
  const ui = useRoomUi();
  return (
    <div ref={setContainer}>
      <video id="leftVideo" />
      <output data-testid="picker">
        {ui.pickerTarget?.kind === "streams" && ui.pickerTarget.videoMeta.id}
      </output>
      <ControlBar
        room={room}
        playback={playback}
        menu={menu}
        setMenu={setMenu}
        container={container}
        fullscreen={false}
        phone={false}
        showMiniSync={false}
        tracks={tracks}
        subtitleStyle={style}
        setSubtitleStyle={setStyle}
        onTogglePlay={() => {}}
        onHoverChange={() => {}}
      />
    </div>
  );
}

function setup(opts: RenderPlayerOptions = {}) {
  return renderWithPlayerRoom((room) => <Bar room={room} />, {
    ...opts,
    state: {
      roomMedia: "https://example.com/e3.mp4",
      videoMeta: current,
      socketConnected: true,
      participants: people(1),
      ...opts.state,
    },
  });
}
const btn = (name: string | RegExp) => screen.getByRole("button", { name });
const openList = async () => {
  fireEvent.click(btn("Episodes"));
  await screen.findByText("1. Title 1-1");
};
const reply = (r: ReturnType<typeof setup>, result: EpisodePlayResult) =>
  r.setState({ episodePlay: { ...result, at: Date.now() } });

let getMeta: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clearPickerCache();
  getMeta = vi.spyOn(addons, "getMeta").mockResolvedValue(META);
  vi.spyOn(history, "fetchSeriesProgress").mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("episode list logic", () => {
  it("lists episodes of shows only, and never for ghosts", () => {
    expect(listedEpisode({ videoMeta: current, ghost: false })).toBe(current);
    expect(listedEpisode({ videoMeta: current, ghost: true })).toBeNull();
    expect(listedEpisode({ videoMeta: null, ghost: false })).toBeNull();
    expect(
      listedEpisode({
        videoMeta: { ...current, type: "movie", episode: null },
        ghost: false,
      }),
    ).toBeNull();
  });

  it("opens on the current season, else the first regular one", () => {
    expect(seasonOf(META, { id: "tt1:2:1" })).toBe(2);
    expect(seasonOf(META, { id: "tt1:9:9" })).toBe(1);
    expect(seasonOf({ seasons: [META.seasons[2]] }, { id: "x" })).toBe(0);
    expect(seasonOf({ seasons: [] }, { id: "x" })).toBeNull();
  });

  it("marks rows from the account's progress", () => {
    const s = rowStatuses(META, current, progress(4, false));
    expect(s.get("tt1:1:1")).toBe("watched");
    expect(s.get("tt1:1:3")).toBe("playing");
    expect(s.get("tt1:1:4")).toBe("current");
    expect(s.get("tt1:2:1")).toBe("unwatched");
    expect(s.get("tt1:2:2")).toBe("unaired");
    expect(rowStatuses(META, current, null).get("tt1:1:1")).toBe("unwatched");
  });

  it("explains failures, except the ones already explained", () => {
    const e = { season: 1, episode: 4 };
    expect(failureText("changed", e)).toBeNull();
    expect(failureText("queue_full", e)).toBeNull();
    expect(failureText("busy", e)).toContain("few seconds");
    expect(failureText("not_aired", e)).toBe("S01E04 hasn't aired yet.");
    expect(failureText("no_stream", e)).toContain("S01E04");
    expect(failureText("unavailable", e)).toBe("Couldn't look up S01E04.");
  });
});

const season = (id: number, name: string, year: number | null = null) => ({
  id: `kitsu:${id}`,
  name,
  year,
  poster: `https://images.example/${id}.jpg`,
});

describe("anime seasons logic", () => {
  it("labels seasons by what sets them apart", () => {
    const labels = (...names: string[]) =>
      seasonLabels(names.map((n, i) => season(i, n, 2010 + i)));
    expect(
      labels(
        "Attack on Titan",
        "Attack on Titan Season 2",
        "Attack on Titan: The Final Season",
      ),
    ).toEqual(["Season 1", "Season 2", "The Final Season"]);
    expect(labels("My Hero", "My Hero 2", "My Hero: More")).toEqual([
      "Season 1",
      "Season 2",
      "More",
    ]);
    // Nothing in common, and names that can't be told apart
    expect(labels("Bakemonogatari", "Nisemonogatari")).toEqual([
      "Bakemonogatari",
      "Nisemonogatari",
    ]);
    expect(labels("Show", "Show OVA", "Show OVA")).toEqual([
      "Season 1",
      "OVA (2011)",
      "OVA (2012)",
    ]);
    expect(labels("Show OVA", "Show")).toEqual(["OVA", "Show"]);
    expect(seasonLabels([])).toEqual([]);
  });

  it("opens the picker with the other season's name and poster", () => {
    const anime = { ...current, id: "kitsu:1:3", title: "Anime" };
    const shows = [season(1, "Anime"), season(2, "Anime 2")];
    const e = (id: string) => ep(1, 1, { id });
    expect(metaForEpisode(anime, e("kitsu:2:1"), shows)).toMatchObject({
      id: "kitsu:2:1",
      title: "Anime 2",
      poster: "https://images.example/2.jpg",
      imdbId: null,
    });
    expect(metaForEpisode(anime, e("kitsu:1:1"), shows)).toMatchObject({
      title: "Anime",
      imdbId: "tt1",
    });
  });
});

describe("EpisodeList: an anime's other seasons", () => {
  const anime: VideoMeta = {
    ...current,
    type: "anime",
    id: "kitsu:1:2",
    episode: 2,
    title: "Anime",
  };
  const metaOf = (id: string, name: string) =>
    ({
      id,
      type: "series",
      name,
      seasons: [
        {
          season: 1,
          episodes: [1, 2].map((n) =>
            ep(1, n, { id: `${id}:${n}`, title: `${name} ep ${n}` }),
          ),
        },
      ],
    }) as unknown as Meta;
  const names: Record<string, string> = {
    "kitsu:1": "Anime",
    "kitsu:2": "Anime 2",
    "kitsu:9": "Other",
  };
  let getSeasons: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    getMeta.mockImplementation(async (_type: unknown, id: unknown) =>
      metaOf(id as string, names[id as string]),
    );
    getSeasons = vi
      .spyOn(addons, "getAnimeSeasons")
      .mockImplementation(async (id) =>
        id === "kitsu:9" ? [] : [season(1, "Anime"), season(2, "Anime 2")],
      );
  });

  it("switches between them and plays from another one, naming it", async () => {
    const r = setup({ state: { videoMeta: anime, participants: people(2) } });
    fireEvent.click(btn("Episodes"));
    await screen.findByText("2. Anime ep 2");
    const first = await screen.findByRole("button", { name: "Season 1" });
    expect(first.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn("Season 2"));
    await screen.findByText("2. Anime 2 ep 2");
    // Same number as the one playing, but it isn't
    expect(document.querySelector('[data-status="playing"]')).toBeNull();
    expect(screen.getByText(/Now playing Anime S01E02/)).toBeTruthy();
    fireEvent.click(btn(/^Play S01E02/));
    expect(screen.getByText(/Play Anime 2 S01E02 for everyone/)).toBeTruthy();
    fireEvent.click(btn("Play"));
    expect(r.socket.emits("CMD:episodePlay")).toEqual([
      [{ id: "kitsu:2:2", mode: "play" }],
    ]);
  });

  it("follows the room to another show", async () => {
    const r = setup({ state: { videoMeta: anime } });
    fireEvent.click(btn("Episodes"));
    fireEvent.click(await screen.findByRole("button", { name: "Season 2" }));
    await screen.findByText("1. Anime 2 ep 1");
    r.setState({ videoMeta: { ...anime, id: "kitsu:9:1", title: "Other" } });
    await screen.findByText("1. Other ep 1");
    expect(screen.queryByRole("button", { name: "Season 2" })).toBeNull();
  });

  it("still lists the current season when the others can't be looked up", async () => {
    getSeasons.mockRejectedValue(new Error("down"));
    setup({ state: { videoMeta: anime } });
    fireEvent.click(btn("Episodes"));
    await screen.findByText("1. Anime ep 1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Season 1" })).toBeNull();
  });
});

describe("EpisodeList", () => {
  it("has no button for other videos", () => {
    setup({ state: { videoMeta: null } });
    expect(screen.queryByRole("button", { name: "Episodes" })).toBeNull();
  });

  it("shows the current season with marks, and other seasons", async () => {
    vi.mocked(history.fetchSeriesProgress).mockResolvedValue([
      progress(3, false),
    ]);
    setup();
    await openList();
    expect(await screen.findAllByText("Watched")).toHaveLength(2);
    const playing = btn(/S01E03, Title 1-3, now playing/) as HTMLButtonElement;
    expect(playing.disabled).toBe(true);
    expect(playing.getAttribute("aria-current")).toBe("true");

    fireEvent.click(btn("Season 2"));
    expect(screen.getByText("1. Episode 1")).toBeTruthy();
    expect((btn(/S02E02.*not aired/) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Queue S02E02" })).toBeNull();
    fireEvent.click(btn("Specials"));
    expect(screen.getByText("1. Title 0-1")).toBeTruthy();
  });

  it("asks no progress for guests, and lives without it when it fails", async () => {
    setup({ role: "guest" } as RenderPlayerOptions);
    await openList();
    expect(history.fetchSeriesProgress).not.toHaveBeenCalled();
    cleanup();
    vi.mocked(history.fetchSeriesProgress).mockRejectedValue(new Error("x"));
    setup();
    await openList();
    expect(screen.queryByText("Watched")).toBeNull();
  });

  it("alone, a click plays right away and closes once it started", async () => {
    const r = setup();
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    expect(r.socket.emits("CMD:episodePlay")).toEqual([
      [{ id: "tt1:1:4", mode: "play" }],
    ]);
    expect(screen.getByText("Finding a stream…")).toBeTruthy();
    // Someone else's or an older answer
    reply(r, { id: "tt1:1:1", mode: "play", status: "done" });
    expect(screen.getByText("Finding a stream…")).toBeTruthy();
    reply(r, { id: "tt1:1:4", mode: "play", status: "done" });
    expect(screen.queryByRole("dialog", { name: "Episodes" })).toBeNull();
  });

  it("doesn't wait for an answer when the request couldn't be sent (offline)", async () => {
    const r = setup();
    await openList();
    vi.spyOn(r.room().cmd, "episodePlay").mockReturnValue(false);
    fireEvent.click(btn(/^Play S01E04/));
    expect(r.room().cmd.episodePlay).toHaveBeenCalled();
    expect(screen.queryByText("Finding a stream…")).toBeNull();
  });

  it("with others in the room it asks first", async () => {
    const r = setup({ state: { participants: people(2) } });
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    const ask = screen.getByRole("group", { name: "Play S01E04" });
    expect(within(ask).getByText("Play S01E04 for everyone?")).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(r.socket.emits("CMD:episodePlay")).toEqual([]);
    fireEvent.click(btn(/^Play S01E04/));
    fireEvent.click(btn("Play"));
    expect(r.socket.emits("CMD:episodePlay")).toHaveLength(1);
  });

  it("queues without asking, and shows what's in the queue", async () => {
    const r = setup({ state: { participants: people(2) } });
    await openList();
    fireEvent.click(btn("Queue S01E04"));
    expect(r.socket.emits("CMD:episodePlay")).toEqual([
      [{ id: "tt1:1:4", mode: "queue" }],
    ]);
    reply(r, { id: "tt1:1:4", mode: "queue", status: "done" });
    r.setState({
      playlist: [{ url: "x", meta: { ...current, id: "tt1:1:4" } }] as any,
    });
    expect((btn("S01E04 is in the queue") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByRole("dialog", { name: "Episodes" })).toBeTruthy();
  });

  it("a failure offers the episode's streams", async () => {
    const r = setup();
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    reply(r, {
      id: "tt1:1:4",
      mode: "play",
      status: "failed",
      reason: "no_stream",
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("S01E04");
    await act(async () => {
      fireEvent.click(within(alert).getByRole("button"));
    });
    expect(screen.getByTestId("picker").textContent).toBe("tt1:1:4");
    expect(screen.queryByRole("dialog", { name: "Episodes" })).toBeNull();
  });

  it("says nothing when the room moved on, and toasts when the list is closed", async () => {
    const toast = vi.spyOn(toasts, "toast").mockImplementation(() => "" as any);
    const r = setup();
    const failed = { id: "tt1:1:4", mode: "play", status: "failed" } as const;
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    reply(r, { ...failed, reason: "changed" });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(btn(/^Play S01E04/));
    fireEvent.click(btn("Close episodes"));
    reply(r, { ...failed, reason: "no_stream" });
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("an episode that starts after the list was closed leaves other menus open", async () => {
    const r = setup();
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    fireEvent.click(btn("Close episodes"));
    fireEvent.click(btn(/^Playback speed/));
    reply(r, { id: "tt1:1:4", mode: "play", status: "done" });
    expect(screen.getByRole("dialog", { name: "Playback speed" })).toBeTruthy();
  });

  it("choosing a stream leaves fullscreen first, where the picker can't show", async () => {
    const r = setup({ media: { fullscreen: true } });
    await openList();
    await act(async () => {
      fireEvent.click(btn("Choose stream for S01E04"));
    });
    expect(r.player.toggleFullscreen).toHaveBeenCalled();
    expect(screen.getByTestId("picker").textContent).toBe("tt1:1:4");
  });

  it("forgets a request when the connection drops, and closes without a show", async () => {
    const r = setup();
    await openList();
    fireEvent.click(btn(/^Play S01E04/));
    r.setState({ socketConnected: false });
    expect(screen.queryByText("Finding a stream…")).toBeNull();
    r.setState({ videoMeta: null });
    expect(screen.queryByRole("dialog", { name: "Episodes" })).toBeNull();
    r.setState({ videoMeta: current });
    expect(screen.queryByRole("dialog", { name: "Episodes" })).toBeNull();
  });

  it("can retry, and says when nothing is listed", async () => {
    getMeta.mockRejectedValueOnce(new Error("down"));
    getMeta.mockResolvedValue({ ...META, seasons: [] });
    setup();
    fireEvent.click(btn("Episodes"));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.getByText(/No episodes are listed/)).toBeTruthy(),
    );
  });
});

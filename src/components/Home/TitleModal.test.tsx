import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (url: string) => Response | Promise<Response>;
let handler: Handler;
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: (url: string) => handler(url),
}));

const { TitleModal } = await import("./TitleModal");

const ep = (season: number, episode: number, title: string | null = null) => ({
  id: `tt9:${season}:${episode}`,
  season,
  episode,
  title,
  released: null,
  thumbnail: null,
});
const series = {
  id: "tt9",
  type: "series",
  name: "Signal Lost",
  year: 2020,
  releaseInfo: null,
  poster: null,
  background: "https://img.example.com/bg.jpg",
  logo: "https://img.example.com/logo.png",
  description: "A show.",
  runtime: "45 min",
  genres: ["Drama", "Mystery"],
  imdbId: "tt9",
  seasons: [
    { season: 1, episodes: [ep(1, 1, "Pilot"), ep(1, 2)] },
    { season: 0, episodes: [ep(0, 1, "Special")] },
    { season: 2, episodes: [ep(2, 1)] },
  ],
};
const movie = {
  ...series,
  id: "tt1",
  type: "movie",
  name: "Heat",
  background: null,
  logo: null,
  genres: ["Isekai"],
  seasons: [],
};
const progress = [
  {
    seriesId: "meta:tt9",
    title: "Signal Lost",
    poster: null,
    season: 1,
    episode: 2,
    episodeTitle: null,
    position: 100,
    duration: 2000,
    finished: false,
    updatedAt: 1,
    next: null,
  },
];
const similar = (id: string, name: string): ExploreItem => ({
  id,
  kind: "series",
  type: "series",
  name,
  year: 2019,
  poster: null,
  rating: null,
  genres: [],
});

const json = (v: unknown) => new Response(JSON.stringify(v));
const defaultHandler: Handler = (url) => {
  if (url === "/addon/meta/series/tt9") return json(series);
  if (url === "/addon/meta/movie/tt1") return json(movie);
  if (url === "/history/series") return json(progress);
  if (url === "/explore/like/series/tt9?genres=Drama%2CMystery&year=2020")
    return json({
      items: [similar("tt9", "Signal Lost"), similar("tt8", "Echo Park")],
      next: null,
    });
  return new Response("", { status: 404 });
};

const onWatch = vi.fn();
const onOpenTitle = vi.fn();
const onClose = vi.fn();
const later = {
  available: true,
  status: "ready" as const,
  items: [],
  has: (id: string) => id === "tt9",
  toggle: vi.fn(),
  remove: vi.fn(),
};

const show: CardTitle = {
  id: "tt9",
  kind: "series",
  type: "series",
  name: "Signal Lost",
  year: 2020,
  poster: null,
  rating: 8.1,
};
type CardTitle = import("./TitleCard").CardTitle;

const renderModal = (title: CardTitle | null, wl = later) =>
  render(
    <MantineProvider env="test">
      <TitleModal
        title={title}
        onClose={onClose}
        onWatch={onWatch}
        onOpenTitle={onOpenTitle}
        watchLater={wl}
      />
    </MantineProvider>,
  );

beforeEach(() => {
  handler = defaultHandler;
  onWatch.mockClear();
  onOpenTitle.mockClear();
});
afterEach(() => cleanup());

describe("TitleModal", () => {
  it("a series: episodes with progress, resume, seasons, a chosen episode and more like it", async () => {
    renderModal(show);
    expect(screen.getByText("Loading details…")).toBeTruthy();
    const resume = await screen.findByRole("button", { name: /Resume S1 E2/ });
    expect(screen.getByRole("img", { name: "Signal Lost" })).toBeTruthy();
    expect(screen.getByText("Drama, Mystery")).toBeTruthy();
    expect(screen.getByText("8.1")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Watch episode 1, Pilot, watched" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Watch episode 2, in progress" }),
    ).toBeTruthy();
    fireEvent.click(resume);
    expect(onWatch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "streams" }),
      "Signal Lost S1 E2",
    );
    fireEvent.click(screen.getByRole("button", { name: "Specials" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Watch episode 1, Special" }),
    );
    expect(onWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "streams" }),
      "Signal Lost S0 E1",
    );
    // Saved already
    expect(
      screen
        .getByRole("button", { name: "Watch later" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Watch later" }));
    expect(later.toggle).toHaveBeenCalledWith(show);
    // More like this leaves the title itself out
    const other = await screen.findByRole("button", { name: /^Echo Park/ });
    expect(screen.queryAllByRole("button", { name: /^Signal Lost,/ })).toEqual(
      [],
    );
    fireEvent.click(other);
    expect(onOpenTitle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tt8" }),
    );
  });

  it("a movie: Watch opens the picker on it; no More like this when it fails to load", async () => {
    renderModal(
      {
        id: "tt1",
        kind: "movie",
        type: "movie",
        name: "Heat",
        year: 1995,
        poster: null,
      },
      { ...later, available: false },
    );
    const watch = await screen.findByRole("button", { name: "Watch" });
    await waitFor(() =>
      expect((watch as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByRole("heading", { name: "Episodes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Watch later" })).toBeNull();
    fireEvent.click(watch);
    expect(onWatch).toHaveBeenCalledWith(
      { kind: "title", title: expect.objectContaining({ id: "tt1" }) },
      "Heat",
    );
    expect(
      screen.queryByRole("heading", { name: "More like this" }),
    ).toBeNull();
  });

  it("still lets you watch when the details can't load", async () => {
    handler = () => new Response("", { status: 500 });
    renderModal({ ...show, id: "tt7", name: "Lost Show" });
    expect(
      await screen.findByText(
        "Couldn't load the details. You can still watch it.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(onWatch).toHaveBeenCalledWith(
      { kind: "title", title: expect.objectContaining({ id: "tt7" }) },
      "Lost Show",
    );
  });

  it("closes", async () => {
    renderModal(show);
    await screen.findByRole("button", { name: /Resume/ });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
});

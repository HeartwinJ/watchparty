import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getMeta = vi.fn();
vi.mock("../../api/addons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/addons")>()),
  getMeta: (...a: unknown[]) => getMeta(...a),
}));

const { HeroCarousel } = await import("./HeroCarousel");
const { HERO_INTERVAL_MS } = await import("./carousel");

const item = (
  id: string,
  over: Partial<ExploreHeroItem> = {},
): ExploreHeroItem => ({
  id,
  kind: "movie",
  type: "movie",
  name: `Film ${id}`,
  year: 2001,
  poster: null,
  rating: 7.5,
  genres: ["Drama", "Crime"],
  description: null,
  runtime: null,
  background: null,
  logo: null,
  ...over,
});
const items = [
  item("1", {
    background: "https://img.example.com/b1.jpg",
    logo: "https://img.example.com/l1.png",
  }),
  item("2"),
  item("3", { rating: null, year: null, genres: [] }),
];

const later = {
  available: true,
  status: "ready" as const,
  items: [],
  has: (id: string) => id === "2",
  toggle: vi.fn(),
  remove: vi.fn(),
};
const onWatch = vi.fn();
const onMoreInfo = vi.fn();

const renderHero = (list: ExploreHeroItem[] | null = items, wl = later) =>
  render(
    <MantineProvider env="test">
      <HeroCarousel
        items={list}
        onWatch={onWatch}
        onMoreInfo={onMoreInfo}
        watchLater={wl}
      />
    </MantineProvider>,
  );
const slide = () =>
  screen.getByRole("group", { name: /of 3/ }).getAttribute("aria-label");

let reduced = false;
const mqListeners = new Set<() => void>();
beforeEach(() => {
  vi.useFakeTimers();
  reduced = false;
  getMeta.mockReset();
  getMeta.mockResolvedValue({
    background: "https://img.example.com/meta-bg.jpg",
    logo: null,
    description: "From meta.",
  });
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("reduce") && reduced,
    media: q,
    addEventListener: (_: string, l: () => void) => mqListeners.add(l),
    removeEventListener: (_: string, l: () => void) => mqListeners.delete(l),
    addListener: () => {},
    removeListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("HeroCarousel", () => {
  it("shows a placeholder while loading and nothing without picks", () => {
    const { container } = renderHero(null);
    expect(
      screen
        .getByRole("region", { name: "Picks for you" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    cleanup();
    renderHero([]);
    expect(screen.queryByRole("region", { name: "Picks for you" })).toBeNull();
    expect(container).toBeTruthy();
  });

  it("shows a pick with its logo, facts and buttons", () => {
    renderHero();
    expect(slide()).toBe("1 of 3: Film 1");
    expect(screen.getByRole("img", { name: "Film 1" })).toBeTruthy();
    expect(screen.getByText("Drama, Crime")).toBeTruthy();
    expect(screen.getByText("7.5")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Watch Film 1" }));
    expect(onWatch).toHaveBeenCalledWith(items[0]);
    fireEvent.click(
      screen.getByRole("button", { name: "More info about Film 1" }),
    );
    expect(onMoreInfo).toHaveBeenCalledWith(items[0]);
    const toggle = screen.getByRole("button", { name: "Watch later: Film 1" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(later.toggle).toHaveBeenCalledWith(items[0]);
  });

  it("moves on every few seconds, and not while hovered or focused", () => {
    renderHero();
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS));
    expect(slide()).toBe("2 of 3: Film 2");
    expect(
      screen
        .getByRole("button", { name: "Watch later: Film 2" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const hero = screen.getByRole("region", { name: "Picks for you" });
    fireEvent.mouseEnter(hero);
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS * 2));
    expect(slide()).toBe("2 of 3: Film 2");
    fireEvent.mouseLeave(hero);
    fireEvent.focus(screen.getByRole("button", { name: "Watch Film 2" }));
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS * 2));
    expect(slide()).toBe("2 of 3: Film 2");
    fireEvent.blur(screen.getByRole("button", { name: "Watch Film 2" }));
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS));
    expect(slide()).toBe("3 of 3: Film 3");
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS));
    expect(slide()).toBe("1 of 3: Film 1");
  });

  it("stays put under reduced motion and in a hidden tab", () => {
    reduced = true;
    renderHero();
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS * 2));
    expect(slide()).toBe("1 of 3: Film 1");
    cleanup();
    reduced = false;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    renderHero();
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS * 2));
    expect(slide()).toBe("1 of 3: Film 1");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => vi.advanceTimersByTime(HERO_INTERVAL_MS));
    expect(slide()).toBe("2 of 3: Film 2");
  });

  it("arrows, dots and swipes pick a slide", () => {
    renderHero();
    fireEvent.click(screen.getByRole("button", { name: "Previous pick" }));
    expect(slide()).toBe("3 of 3: Film 3");
    fireEvent.click(screen.getByRole("button", { name: "Next pick" }));
    expect(slide()).toBe("1 of 3: Film 1");
    fireEvent.click(screen.getByRole("button", { name: "Show Film 2" }));
    expect(slide()).toBe("2 of 3: Film 2");
    const hero = screen.getByRole("region", { name: "Picks for you" });
    fireEvent.touchStart(hero, { touches: [{ clientX: 200, clientY: 10 }] });
    fireEvent.touchEnd(hero, {
      changedTouches: [{ clientX: 100, clientY: 12 }],
    });
    expect(slide()).toBe("3 of 3: Film 3");
    fireEvent.touchStart(hero, { touches: [{ clientX: 100, clientY: 10 }] });
    fireEvent.touchEnd(hero, {
      changedTouches: [{ clientX: 300, clientY: 12 }],
    });
    expect(slide()).toBe("2 of 3: Film 2");
    // A tap does nothing
    fireEvent.touchStart(hero, { touches: [{ clientX: 100, clientY: 10 }] });
    fireEvent.touchEnd(hero, {
      changedTouches: [{ clientX: 102, clientY: 10 }],
    });
    fireEvent.touchEnd(hero, { changedTouches: [] });
    expect(slide()).toBe("2 of 3: Film 2");
  });

  it("fetches missing art for the slide on screen and the next one, once", async () => {
    renderHero();
    await act(async () => {});
    expect(getMeta.mock.calls.map((c) => c[1])).toEqual(["2"]);
    fireEvent.click(screen.getByRole("button", { name: "Next pick" }));
    await act(async () => {});
    expect(getMeta.mock.calls.map((c) => c[1])).toEqual(["2", "3"]);
    expect(screen.getByText("From meta.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Film 2" })).toBeTruthy();
    getMeta.mockRejectedValue(new Error("down"));
  });

  it("hides Watch later without a list", () => {
    renderHero(items, { ...later, available: false });
    expect(
      screen.queryByRole("button", { name: "Watch later: Film 1" }),
    ).toBeNull();
  });
});

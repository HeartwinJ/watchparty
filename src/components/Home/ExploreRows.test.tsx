import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchExploreRow = vi.fn();
vi.mock("../../api/explore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/explore")>()),
  fetchExploreRow: (...a: unknown[]) => fetchExploreRow(...a),
}));

const { ExploreRows } = await import("./ExploreRows");

const it_ = (id: string): ExploreItem => ({
  id,
  kind: "movie",
  type: "movie",
  name: `Film ${id}`,
  year: null,
  poster: null,
  rating: null,
  genres: [],
});
const row = (
  id: string,
  items: ExploreItem[] | null,
  next: number | null,
): ExploreRow => ({ id, title: `Row ${id}`, kind: "movie", items, next });

let fire: (() => void)[] = [];
beforeEach(() => {
  fire = [];
  fetchExploreRow.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Rows come into view when the test says so
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
        fire.push(() =>
          this.cb(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ExploreRows", () => {
  it("loads a lazy row when it comes into view; hides one that fails", async () => {
    fetchExploreRow.mockImplementation(async (id: string) => {
      if (id === "bad") throw new Error("502");
      return { items: [it_("2")], next: null };
    });
    render(
      <ExploreRows
        rows={[row("lazy", null, 0), row("bad", null, 0)]}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByRole("heading", { name: "Row lazy" })).toBeTruthy();
    expect(fetchExploreRow).not.toHaveBeenCalled();
    await act(async () => fire.forEach((f) => f()));
    expect(fetchExploreRow).toHaveBeenCalledWith("lazy", 0);
    expect(screen.getByRole("button", { name: /^Film 2/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Row bad" })).toBeNull();
  });

  it("loads the next page near a row's end, and stops when that fails", async () => {
    let calls = 0;
    fetchExploreRow.mockImplementation(async () => {
      calls++;
      if (calls > 1) throw new Error("502");
      return { items: [it_("3")], next: 48 };
    });
    // A narrow row is at its end right away
    await act(async () => {
      render(
        <ExploreRows rows={[row("a", [it_("1")], 24)]} onOpen={() => {}} />,
      );
    });
    expect(fetchExploreRow).toHaveBeenCalledWith("a", 24);
    expect(screen.getByRole("button", { name: /^Film 3/ })).toBeTruthy();
    await act(async () => {});
    expect(fetchExploreRow).toHaveBeenCalledWith("a", 48);
    expect(screen.getByRole("button", { name: /^Film 1/ })).toBeTruthy();
    const n = fetchExploreRow.mock.calls.length;
    await act(async () => {});
    expect(fetchExploreRow.mock.calls.length).toBe(n);
  });
});

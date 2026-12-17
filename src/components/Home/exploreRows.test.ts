import { describe, expect, it } from "vitest";
import { appendPage, dedupeRows, ROW_MIN_ITEMS } from "./exploreRows";

const it_ = (id: string): ExploreItem => ({
  id,
  kind: "movie",
  type: "movie",
  name: id,
  year: null,
  poster: null,
  rating: null,
  genres: [],
});
const row = (id: string, ids: string[] | null): ExploreRow => ({
  id,
  title: id,
  kind: "movie",
  items: ids && ids.map(it_),
  next: null,
});
const many = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("dedupeRows", () => {
  it("leaves out what an earlier row shows, unless the row would get too short", () => {
    const a = row("a", many("x", ROW_MIN_ITEMS));
    const b = row("b", [...many("x", 2), ...many("y", ROW_MIN_ITEMS)]);
    const c = row("c", [...many("y", 3), "z"]);
    const out = dedupeRows([a, b, c, row("lazy", null), row("empty", [])]);
    expect(out.map((r) => r.id)).toEqual(["a", "b", "c", "lazy"]);
    expect(out[0]).toBe(a);
    expect(out[1].items!.map((i) => i.id)).toEqual(many("y", ROW_MIN_ITEMS));
    // Only one new title: keeps its repeats
    expect(out[2]).toBe(c);
  });
});

describe("appendPage", () => {
  it("adds a page, skipping titles it has, and moves next on", () => {
    expect(
      appendPage(row("a", ["1", "2"]), {
        items: [it_("2"), it_("3")],
        next: 40,
      }),
    ).toMatchObject({
      items: [{ id: "1" }, { id: "2" }, { id: "3" }],
      next: 40,
    });
    expect(
      appendPage(row("a", null), { items: [it_("1")], next: null }).items,
    ).toHaveLength(1);
  });
});

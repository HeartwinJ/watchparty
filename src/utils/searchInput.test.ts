import { describe, expect, it } from "vitest";
import { parseSearchInput } from "./searchInput";

describe("parseSearchInput", () => {
  it("tells links, title searches and too-short input apart", () => {
    expect(parseSearchInput("  ")).toEqual({ kind: "empty" });
    expect(parseSearchInput("a")).toEqual({ kind: "empty" });
    expect(parseSearchInput(" heat ")).toEqual({ kind: "query", q: "heat" });
    expect(parseSearchInput("x".repeat(150))).toEqual({
      kind: "query",
      q: "x".repeat(100),
    });
    expect(parseSearchInput(" https://cdn.example.com/a.m3u8 ")).toEqual({
      kind: "link",
      url: "https://cdn.example.com/a.m3u8",
      label: "HLS stream",
    });
    // Words with a link in them are a search
    expect(parseSearchInput("see https://x.com").kind).toBe("query");
  });
});

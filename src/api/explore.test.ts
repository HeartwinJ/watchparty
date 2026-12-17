import { afterEach, describe, expect, it, vi } from "vitest";

let response: () => Response;
const apiFetch = vi.fn((_url: string, _init?: RequestInit) => response());
vi.mock("../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

const { fetchExplore, fetchExploreRow, toTitleRef } = await import("./explore");

afterEach(() => apiFetch.mockClear());

describe("the Explore client", () => {
  it("reads GET /explore, tolerating missing parts", async () => {
    response = () => new Response(JSON.stringify({ hero: [], rows: [] }));
    expect(await fetchExplore()).toEqual({
      hero: [],
      rows: [],
      personalized: false,
    });
    response = () => new Response("null");
    expect(await fetchExplore()).toEqual({
      hero: [],
      rows: [],
      personalized: false,
    });
    response = () => new Response("", { status: 500 });
    await expect(fetchExplore()).rejects.toThrow("explore 500");
  });

  it("reads a row's page", async () => {
    response = () =>
      new Response(JSON.stringify({ items: [{ id: "tt1" }], next: 24 }));
    expect(await fetchExploreRow("genre:Sci-Fi", 24)).toEqual({
      items: [{ id: "tt1" }],
      next: 24,
    });
    expect(apiFetch).toHaveBeenCalledWith(
      "/explore/row/genre%3ASci-Fi?skip=24",
      expect.anything(),
    );
    response = () => new Response("{}");
    expect(await fetchExploreRow("rated")).toEqual({ items: [], next: null });
    response = () => new Response("", { status: 502 });
    await expect(fetchExploreRow("rated")).rejects.toThrow("explore row 502");
  });

  it("turns an item into the picker's title", () => {
    expect(
      toTitleRef({
        id: "kitsu:1",
        kind: "anime",
        type: "series",
        name: "Star Harbor",
        year: 2021,
        poster: null,
        rating: null,
        genres: [],
      }),
    ).toEqual({
      id: "kitsu:1",
      kind: "anime",
      type: "series",
      name: "Star Harbor",
      year: 2021,
      poster: null,
    });
  });
});

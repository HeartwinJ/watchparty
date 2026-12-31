import { describe, expect, it, vi } from "vitest";
import { createAnimeSeasons, parseLinkedShows } from "./animeSeasons.ts";
import { TtlCache } from "./cache.ts";
import type { FetchFn } from "./http.ts";

type Fake = {
  name?: string;
  type?: string;
  start?: string | null;
  sequel?: string;
  prequel?: string;
};
// Like Demon Slayer: a film between the seasons, and an unaired one at the end
const SHOWS: Record<string, Fake> = {
  1: { name: "Show", start: "2019-04-06", sequel: "2" },
  2: {
    name: "Show: The Movie",
    type: "movie",
    start: "2020-10-16",
    prequel: "1",
    sequel: "3",
  },
  3: { name: "Show 2", start: "2021-12-05", prequel: "2", sequel: "4" },
  4: { name: "Show 3", start: "2999-01-01", prequel: "3", sequel: "5" },
  5: { name: "Show 4", start: null, prequel: "4" },
};
const resource = (id: string, s: Fake) => ({
  type: "anime",
  id,
  attributes: {
    canonicalTitle: s.name,
    subtype: s.type ?? "TV",
    startDate: s.start,
    posterImage: { medium: `https://media.example/${id}.jpg` },
  },
});
const link = (role: string, id: string, type = "anime") => ({
  attributes: { role },
  relationships: { destination: { data: { type, id } } },
});

function setup(shows: Record<string, Fake> = SHOWS, down: string[] = []) {
  let now = Date.parse("2027-01-01");
  const calls: string[] = [];
  const fetchFn = vi.fn<FetchFn>(async (input) => {
    const url = new URL(String(input));
    const [, id, rest] = /\/anime\/(\d+)(\/.*)?$/.exec(url.pathname)!;
    calls.push(id);
    if (down.includes(id)) {
      return new Response("", { status: 500 });
    }
    const s = shows[id] ?? {};
    if (!rest) {
      return Response.json({ data: resource(id, s) });
    }
    const links = (["sequel", "prequel"] as const).flatMap((role) =>
      s[role] ? [link(role, s[role])] : [],
    );
    return Response.json({
      data: links,
      included: links.map((l) => {
        const to = l.relationships.destination.data.id;
        return resource(to, shows[to] ?? {});
      }),
    });
  });
  const seasons = createAnimeSeasons({
    fetchFn,
    cache: new TtlCache<unknown>({ maxEntries: 100, now: () => now }),
    now: () => now,
  });
  const ids = async (id: string) => (await seasons(id)).map((s) => s.id);
  return { seasons, ids, calls, down, wait: (ms: number) => (now += ms) };
}

describe("createAnimeSeasons", () => {
  it("follows the links through films, and lists the aired seasons oldest first", async () => {
    const t = setup();
    expect(await t.seasons("kitsu:3")).toEqual([
      {
        id: "kitsu:1",
        name: "Show",
        year: 2019,
        poster: "https://media.example/1.jpg",
      },
      {
        id: "kitsu:3",
        name: "Show 2",
        year: 2021,
        poster: "https://media.example/3.jpg",
      },
    ]);
    expect(t.calls.toSorted()).toEqual(["1", "2", "3", "4", "5"]);
    // The answer covers every season
    await t.seasons("kitsu:1");
    expect(t.calls).toHaveLength(5);
  });

  it("asks once for people opening the list together", async () => {
    const t = setup();
    await Promise.all([t.seasons("kitsu:1"), t.seasons("kitsu:1")]);
    expect(t.calls).toHaveLength(5);
  });

  it("is empty for a single season and for other ids", async () => {
    const t = setup({ 7: { name: "Alone", start: "2001-01-01" } });
    expect(await t.seasons("kitsu:7")).toEqual([]);
    expect(await t.seasons("tt0903747")).toEqual([]);
    expect(t.calls).toEqual(["7"]);
  });

  it("looks up the start itself when nothing links back to it", async () => {
    const t = setup({
      1: { name: "Show", start: "2019-01-01", sequel: "2" },
      2: { name: "Show 2", start: "2020-01-01" },
    });
    expect(await t.ids("kitsu:1")).toEqual(["kitsu:1", "kitsu:2"]);
  });

  it("keeps what it found when a later lookup fails, and tries again soon", async () => {
    const t = setup(SHOWS, ["2"]);
    expect(await t.ids("kitsu:3")).toEqual([]);
    t.down.length = 0;
    t.wait(6 * 60 * 1000);
    expect(await t.ids("kitsu:3")).toEqual(["kitsu:1", "kitsu:3"]);
  });

  it("fails when the first lookup does", async () => {
    await expect(setup(SHOWS, ["1"]).seasons("kitsu:1")).rejects.toThrow(
      "kitsu seasons",
    );
  });

  it("stops at 30 shows", async () => {
    const long = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [
        String(i + 1),
        {
          name: `Show ${i + 1}`,
          start: `${1960 + i}-01-01`,
          sequel: String(i + 2),
          prequel: i ? String(i) : undefined,
        },
      ]),
    );
    const t = setup(long);
    await t.seasons("kitsu:1");
    expect(t.calls).toHaveLength(30);
  });
});

describe("parseLinkedShows", () => {
  it("takes only sequels and prequels that are anime, and survives junk", () => {
    const included = ["1", "2", "3"].map((id) =>
      resource(id, { name: `Show ${id}` }),
    );
    const got = parseLinkedShows({
      data: [
        link("sequel", "1"),
        link("side_story", "2"),
        link("prequel", "3", "manga"),
        link("sequel", "4"),
        link("sequel", "x"),
        null,
      ],
      included: [
        ...included,
        { type: "anime", id: "4", attributes: { canonicalTitle: " " } },
        resource("x", { name: "Bad id" }),
        null,
      ],
    });
    expect([...got]).toEqual([
      [
        "1",
        {
          name: "Show 1",
          subtype: "tv",
          start: null,
          poster: "https://media.example/1.jpg",
        },
      ],
    ]);
    for (const junk of [null, [], { data: {}, included: "x" }]) {
      expect(parseLinkedShows(junk).size).toBe(0);
    }
  });
});

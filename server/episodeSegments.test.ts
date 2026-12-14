import { describe, expect, it, vi } from "vitest";
import {
  ANISKIP_URL,
  createEpisodeSegments,
  EpisodeSegmentTracker,
  INTRODB_URL,
  parseAniSkip,
  parseEpisodeSkipCommand,
  parseIntroDb,
  parseKitsuMalId,
  parseTheIntroDb,
  resolveEpisodeSegments,
  segmentsProviderUrl,
  segmentsRoute,
  THEINTRODB_URL,
} from "./episodeSegments.ts";
import { SegmentSkipTracker } from "./segmentSkip.ts";

const timed = (start: number, end: number) => ({
  start_sec: start,
  end_sec: end,
  start_ms: start * 1000,
  end_ms: end * 1000,
  confidence: 1,
  submission_count: 3,
  updated_at: "2026-04-14T12:21:01.935Z",
});

const introDbAnswer = (over: Record<string, unknown> = {}) => ({
  imdb_id: "tt0903747",
  media_type: "tv",
  is_movie: false,
  season: 1,
  episode: 2,
  intro: null,
  recap: null,
  outro: null,
  post_credits: null,
  no_intro: false,
  no_recap: false,
  no_outro: false,
  ...over,
});

describe("segmentsProviderUrl", () => {
  it("defaults to the public server, trims slashes and can be turned off", () => {
    expect(segmentsProviderUrl("", INTRODB_URL)).toBe(INTRODB_URL);
    expect(segmentsProviderUrl(undefined, ANISKIP_URL)).toBe(ANISKIP_URL);
    expect(segmentsProviderUrl("http://idb.lan:8080/", INTRODB_URL)).toBe(
      "http://idb.lan:8080",
    );
    for (const off of ["off", "OFF", "false", "0", "no", "none", "disabled"]) {
      expect(segmentsProviderUrl(off, THEINTRODB_URL)).toBeNull();
    }
  });
});

describe("parseIntroDb", () => {
  it("reads intro, recap and outro (as credits) in seconds", () => {
    const got = parseIntroDb(
      introDbAnswer({
        intro: timed(60.5, 120),
        recap: timed(0, 45),
        outro: timed(3431, 3500),
        post_credits: timed(3500, 3520),
      }),
    );
    expect(got.segments).toEqual([
      { id: "introdb:intro", kind: "intro", start: 60.5, end: 120 },
      { id: "introdb:recap", kind: "recap", start: 0, end: 45 },
      { id: "introdb:credits", kind: "credits", start: 3431, end: 3500 },
    ]);
    expect(got.noIntro).toBe(false);
  });

  it("falls back to milliseconds and reports confirmed absences", () => {
    const got = parseIntroDb(
      introDbAnswer({
        intro: null,
        outro: { start_ms: 3_000_000, end_ms: null },
        no_intro: true,
        no_recap: true,
      }),
    );
    expect(got.segments).toEqual([
      { id: "introdb:credits", kind: "credits", start: 3000, end: null },
    ]);
    expect(got).toMatchObject({
      noIntro: true,
      noRecap: true,
      noCredits: false,
    });
  });

  it("drops malformed, too short and negative segments", () => {
    const got = parseIntroDb(
      introDbAnswer({
        intro: { start_sec: 10, end_sec: 10.5 },
        recap: { start_sec: -5, end_sec: 30 },
        outro: { start_sec: "x", end_sec: 30 },
      }),
    );
    expect(got.segments).toEqual([]);
    expect(parseIntroDb(null).segments).toEqual([]);
    expect(parseIntroDb("junk").noIntro).toBe(false);
    expect(parseIntroDb(introDbAnswer({ intro: [1, 2] })).segments).toEqual([]);
    expect(
      parseIntroDb(introDbAnswer({ intro: { start_sec: 1, end_sec: 1e9 } }))
        .segments,
    ).toEqual([]);
  });

  it("a timed intro wins over a stray no_intro", () => {
    expect(
      parseIntroDb(introDbAnswer({ intro: timed(5, 60), no_intro: true }))
        .noIntro,
    ).toBe(false);
  });
});

describe("parseTheIntroDb", () => {
  it("reads the arrays, null start = 0, null end = to the end", () => {
    expect(
      parseTheIntroDb({
        tvdb_id: 81189,
        type: "tv",
        season: 1,
        episode: 2,
        intro: [{ start_ms: 314499, end_ms: 331123 }],
        recap: [{ start_ms: null, end_ms: 30000 }],
        credits: [{ start_ms: 2848778, end_ms: null }],
        preview: [{ start_ms: 2900000, end_ms: null }],
      }),
    ).toEqual([
      { id: "theintrodb:intro", kind: "intro", start: 314.499, end: 331.123 },
      { id: "theintrodb:recap", kind: "recap", start: 0, end: 30 },
      { id: "theintrodb:credits", kind: "credits", start: 2848.778, end: null },
    ]);
  });

  it("numbers repeats, caps them and skips junk", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      start_ms: i * 100_000,
      end_ms: i * 100_000 + 20_000,
    }));
    const got = parseTheIntroDb({
      intro: [null, "x", { start_ms: "1", end_ms: 2 }, ...many],
    });
    expect(got.map((s) => s.id)).toEqual([
      "theintrodb:intro",
      "theintrodb:intro:2",
      "theintrodb:intro:3",
    ]);
    expect(parseTheIntroDb(undefined)).toEqual([]);
    expect(parseTheIntroDb({ intro: "nope" })).toEqual([]);
  });
});

describe("parseAniSkip", () => {
  it("maps op/ed/recap and the mixed kinds to one candidate list per kind, plain ones first", () => {
    expect(
      parseAniSkip({
        found: true,
        results: [
          {
            interval: { startTime: 1357.923, endTime: 1480 },
            skipType: "ed",
            skipId: "b",
            episodeLength: 1480.155,
          },
          {
            interval: { startTime: 200, endTime: 290 },
            skipType: "mixed-op",
            skipId: "d",
          },
          {
            interval: { startTime: 57.397, endTime: 145.737 },
            skipType: "op",
            skipId: "a",
            episodeLength: 1491.506,
          },
          {
            interval: { startTime: 0, endTime: 20 },
            skipType: "recap",
            skipId: "c",
          },
          { interval: { startTime: 1, endTime: 9 }, skipType: "nope" },
          { skipType: "op" },
          null,
        ],
      }),
    ).toEqual([
      {
        id: "aniskip:credits",
        kind: "credits",
        start: 1357.923,
        end: 1480,
        length: 1480.155,
      },
      {
        id: "aniskip:intro",
        kind: "intro",
        start: 57.397,
        end: 145.737,
        length: 1491.506,
      },
      { id: "aniskip:recap", kind: "recap", start: 0, end: 20 },
      { id: "aniskip:intro", kind: "intro", start: 200, end: 290 },
    ]);
  });

  it("nothing when not found or malformed", () => {
    expect(parseAniSkip({ found: false, results: [] })).toEqual([]);
    expect(parseAniSkip({ found: true })).toEqual([]);
    expect(parseAniSkip(null)).toEqual([]);
    expect(
      parseAniSkip({
        found: true,
        results: [
          { interval: { startTime: 5, endTime: null }, skipType: "ed" },
        ],
      }),
    ).toEqual([]);
  });

  it("drops credits that start in the first half of their release", () => {
    expect(
      parseAniSkip({
        found: true,
        results: [
          {
            interval: { startTime: 24.41, endTime: 114.41 },
            skipType: "mixed-ed",
            episodeLength: 1464.4,
          },
        ],
      }),
    ).toEqual([]);
    expect(
      resolveEpisodeSegments(
        [{ id: "c", kind: "credits", start: 300, end: 400 }],
        1400,
      ),
    ).toEqual([]);
  });

  it("keeps at most 10 candidates per kind", () => {
    const results = Array.from({ length: 15 }, (_, i) => ({
      interval: { startTime: i, endTime: i + 60 },
      skipType: "op",
      episodeLength: 1400 + i,
    }));
    expect(parseAniSkip({ found: true, results })).toHaveLength(10);
  });
});

describe("parseKitsuMalId", () => {
  it("finds the MyAnimeList anime mapping", () => {
    expect(
      parseKitsuMalId({
        data: [
          {
            attributes: { externalSite: "anidb", externalId: "23" },
          },
          {
            attributes: {
              externalSite: "myanimelist/anime",
              externalId: "1",
            },
          },
        ],
      }),
    ).toBe(1);
    expect(parseKitsuMalId({ data: [] })).toBeNull();
    expect(parseKitsuMalId(null)).toBeNull();
    expect(
      parseKitsuMalId({
        data: [
          {
            attributes: { externalSite: "myanimelist/anime", externalId: "x" },
          },
        ],
      }),
    ).toBeNull();
  });
});

describe("resolveEpisodeSegments", () => {
  const raw = [
    { id: "c", kind: "credits" as const, start: 1300, end: null },
    { id: "i", kind: "intro" as const, start: 60, end: 120 },
    { id: "r", kind: "recap" as const, start: 0, end: 2000 },
  ];
  it("drops open ends until the duration is known, then resolves and clamps them", () => {
    expect(resolveEpisodeSegments(raw, null).map((s) => s.id)).toEqual([
      "r",
      "i",
    ]);
    expect(resolveEpisodeSegments(raw, 1400)).toEqual([
      { id: "r", kind: "recap", start: 0, end: 1400 },
      { id: "i", kind: "intro", start: 60, end: 120 },
      { id: "c", kind: "credits", start: 1300, end: 1400 },
    ]);
    // A segment that starts at (or past) the end is gone
    expect(resolveEpisodeSegments(raw, 1300.5).map((s) => s.id)).toEqual([
      "r",
      "i",
    ]);
  });
});

describe("resolveEpisodeSegments with candidates (AniSkip)", () => {
  // Attack on Titan ep 1, as AniSkip answers it: two releases' openings
  const raw = parseAniSkip({
    found: true,
    results: [
      {
        interval: { startTime: 47.365, endTime: 137.365 },
        skipType: "op",
        episodeLength: 1540.061,
      },
      {
        interval: { startTime: 75, endTime: 165 },
        skipType: "op",
        episodeLength: 1420,
      },
      {
        interval: { startTime: 70, endTime: 130 },
        skipType: "mixed-op",
        episodeLength: 1425,
      },
    ],
  });
  it("one segment per kind: the first while the duration is unknown, then the closest release length", () => {
    expect(resolveEpisodeSegments(raw, null)).toEqual([
      { id: "aniskip:intro", kind: "intro", start: 47.365, end: 137.365 },
    ]);
    expect(resolveEpisodeSegments(raw, 1421)).toEqual([
      { id: "aniskip:intro", kind: "intro", start: 75, end: 165 },
    ]);
    expect(resolveEpisodeSegments(raw, 1426)).toEqual([
      { id: "aniskip:intro", kind: "intro", start: 70, end: 130 },
    ]);
  });

  it("the tracker re-picks when the duration arrives", () => {
    const t = new EpisodeSegmentTracker();
    t.reset("v");
    t.arrive("v", { segments: raw, noIntro: false });
    expect(t.snapshot()?.segments[0].start).toBe(47.365);
    expect(t.setDuration("v", 1421)).toBe(true);
    expect(t.snapshot()?.segments[0].start).toBe(75);
    // Same length again: nothing changes
    expect(t.setDuration("v", 1421.4)).toBe(false);
  });
});

describe("segmentsRoute", () => {
  it("routes IMDb ids (episodes and movies) and Kitsu ids", () => {
    expect(segmentsRoute("tt0903747:1:2")).toEqual({
      provider: "imdb",
      imdbId: "tt0903747",
      season: 1,
      episode: 2,
    });
    expect(segmentsRoute("tt0111161")).toEqual({
      provider: "imdb",
      imdbId: "tt0111161",
      season: null,
      episode: null,
    });
    expect(segmentsRoute("kitsu:11:5")).toEqual({
      provider: "kitsu",
      kitsuId: 11,
      episode: 5,
    });
    expect(segmentsRoute("kitsu:11")).toEqual({
      provider: "kitsu",
      kitsuId: 11,
      episode: 1,
    });
  });

  it("nothing for anything else", () => {
    for (const id of ["tt12", "kitsu:0:1", "yt:abc", "", 5, null, "tt1/../x"]) {
      expect(segmentsRoute(id)).toBeNull();
    }
  });
});

function fakeFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const accepts: string[] = [];
  const fn = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    accepts.push(
      String((init?.headers as Record<string, string> | undefined)?.Accept),
    );
    for (const [prefix, answer] of Object.entries(routes)) {
      if (url.startsWith(prefix)) {
        if (answer instanceof Error) {
          throw answer;
        }
        if (typeof answer === "number") {
          return new Response("{}", { status: answer });
        }
        return new Response(JSON.stringify(answer), { status: 200 });
      }
    }
    return new Response("{}", { status: 404 });
  });
  return { fn, calls, accepts };
}

const IDB = "https://introdb.example.com";
const TIDB = "https://tidb.example.com/v4";
const ANI = "https://aniskip.example.com";
const KITSU = "https://kitsu.example.com/api/edge";

function service(routes: Record<string, unknown>, now?: () => number) {
  const f = fakeFetch(routes);
  const p = (baseUrl: string) => ({ baseUrl, fetchFn: f.fn });
  return {
    ...f,
    svc: createEpisodeSegments({
      introDb: p(IDB),
      theIntroDb: p(TIDB),
      aniSkip: p(ANI),
      kitsu: p(KITSU),
      now,
    }),
  };
}

describe("createEpisodeSegments", () => {
  it("asks IntroDB first and stops there when it has an intro", async () => {
    const { svc, calls } = service({
      [`${IDB}/segments`]: introDbAnswer({ intro: timed(30, 90) }),
    });
    expect(await svc.lookup("tt0903747:1:2")).toEqual({
      segments: [{ id: "introdb:intro", kind: "intro", start: 30, end: 90 }],
      noIntro: false,
    });
    expect(calls).toEqual([
      `${IDB}/segments?imdb_id=tt0903747&season=1&episode=2`,
    ]);
  });

  it("stops at IntroDB's confirmed no_intro", async () => {
    const { svc, calls } = service({
      [`${IDB}/segments`]: introDbAnswer({ no_intro: true }),
    });
    expect(await svc.lookup("tt0903747:1:2")).toEqual({
      segments: [],
      noIntro: true,
    });
    expect(calls).toHaveLength(1);
  });

  it("asks TheIntroDB when IntroDB has no intro, and fills the kinds IntroDB lacks", async () => {
    const { svc, calls } = service({
      [`${IDB}/segments`]: introDbAnswer({
        outro: timed(3431, 3500),
        no_recap: true,
      }),
      [`${TIDB}/media`]: {
        intro: [{ start_ms: 314499, end_ms: 331123 }],
        recap: [{ start_ms: null, end_ms: 30000 }],
        credits: [{ start_ms: 2848778, end_ms: null }],
      },
    });
    const got = await svc.lookup("tt0903747:1:2");
    expect(got?.segments.map((s) => s.id)).toEqual([
      "introdb:credits",
      "theintrodb:intro",
    ]);
    expect(calls[1]).toBe(`${TIDB}/media?imdb_id=tt0903747&season=1&episode=2`);
  });

  it("looks movies up as movies, and TheIntroDB's 404 is nothing", async () => {
    const { svc, calls } = service({
      [`${IDB}/segments`]: introDbAnswer({ is_movie: true }),
      [`${TIDB}/media`]: 404,
    });
    expect(await svc.lookup("tt0111161")).toEqual({
      segments: [],
      noIntro: false,
    });
    expect(calls).toEqual([
      `${IDB}/segments?imdb_id=tt0111161&is_movie=true`,
      `${TIDB}/media?imdb_id=tt0111161`,
    ]);
  });

  it("skips IntroDB for specials (season 0)", async () => {
    const { svc, calls } = service({ [`${TIDB}/media`]: { intro: [] } });
    await svc.lookup("tt0903747:0:1");
    expect(calls).toEqual([
      `${TIDB}/media?imdb_id=tt0903747&season=0&episode=1`,
    ]);
  });

  it("uses TheIntroDB when IntroDB fails, and throws (uncached) when both do", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = service({
      [`${IDB}/segments`]: 429,
      [`${TIDB}/media`]: { intro: [{ start_ms: 1000, end_ms: 60000 }] },
    });
    expect((await a.svc.lookup("tt0903747:1:2"))?.segments).toHaveLength(1);
    const b = service({ [`${IDB}/segments`]: 500, [`${TIDB}/media`]: 500 });
    await expect(b.svc.lookup("tt0903747:1:2")).rejects.toThrow();
    await expect(b.svc.lookup("tt0903747:1:2")).rejects.toThrow();
    expect(b.calls).toHaveLength(4);
    // Errors never carry a URL
    expect(String(warn.mock.calls)).not.toContain("example.com");
    warn.mockRestore();
  });

  it("caches answers for 30 minutes", async () => {
    let now = 0;
    const { svc, calls } = service(
      { [`${IDB}/segments`]: introDbAnswer({ intro: timed(30, 90) }) },
      () => now,
    );
    await svc.lookup("tt0903747:1:2");
    await svc.lookup("tt0903747:1:2");
    expect(calls).toHaveLength(1);
    now += 31 * 60 * 1000;
    await svc.lookup("tt0903747:1:2");
    expect(calls).toHaveLength(2);
  });

  it("maps Kitsu to MyAnimeList (cached 7 days) and asks AniSkip", async () => {
    let now = 0;
    const { svc, calls, accepts } = service(
      {
        [`${KITSU}/anime/1/mappings`]: {
          data: [
            {
              attributes: {
                externalSite: "myanimelist/anime",
                externalId: "1",
              },
            },
          ],
        },
        [`${ANI}/v2/skip-times/1/`]: {
          found: true,
          results: [
            {
              interval: { startTime: 57, endTime: 145 },
              skipType: "op",
              skipId: "x",
            },
          ],
        },
      },
      () => now,
    );
    expect(await svc.lookup("kitsu:1:3")).toEqual({
      segments: [{ id: "aniskip:intro", kind: "intro", start: 57, end: 145 }],
      noIntro: false,
    });
    // Kitsu's JSON:API answers 406 to a plain application/json Accept
    expect(accepts.slice(0, 2)).toEqual([
      "application/vnd.api+json",
      "application/json",
    ]);
    expect(calls).toEqual([
      `${KITSU}/anime/1/mappings?filter%5BexternalSite%5D=myanimelist%2Fanime`,
      `${ANI}/v2/skip-times/1/3?types%5B%5D=op&types%5B%5D=ed&types%5B%5D=mixed-op&types%5B%5D=mixed-ed&types%5B%5D=recap&episodeLength=0`,
    ]);
    now += 60 * 60 * 1000; // segments expired, the mapping not
    await svc.lookup("kitsu:1:4");
    expect(calls.filter((c) => c.includes("mappings"))).toHaveLength(1);
    now += 8 * 24 * 60 * 60 * 1000;
    await svc.lookup("kitsu:1:5");
    expect(calls.filter((c) => c.includes("mappings"))).toHaveLength(2);
  });

  it("no MyAnimeList id or AniSkip's 404 means no segments", async () => {
    const a = service({ [`${KITSU}/anime/7/mappings`]: { data: [] } });
    expect(await a.svc.lookup("kitsu:7:1")).toEqual({
      segments: [],
      noIntro: false,
    });
    expect(a.calls).toHaveLength(1);
    const b = service({
      [`${KITSU}/anime/7/mappings`]: {
        data: [
          {
            attributes: { externalSite: "myanimelist/anime", externalId: "9" },
          },
        ],
      },
      [`${ANI}/v2/skip-times/9/1`]: 404,
    });
    expect((await b.svc.lookup("kitsu:7:1"))?.segments).toEqual([]);
  });

  it("answers null for ids no configured provider covers", async () => {
    const f = fakeFetch({});
    const svc = createEpisodeSegments({
      introDb: null,
      theIntroDb: null,
      aniSkip: { baseUrl: ANI, fetchFn: f.fn },
    });
    expect(await svc.lookup("tt0903747:1:2")).toBeNull();
    expect(await svc.lookup("yt:nope")).toBeNull();
    const none = createEpisodeSegments({
      introDb: { baseUrl: IDB, fetchFn: f.fn },
      theIntroDb: null,
      aniSkip: null,
    });
    expect(await none.lookup("kitsu:1:1")).toBeNull();
    expect(f.calls).toEqual([]);
  });
});

describe("parseEpisodeSkipCommand", () => {
  it("validates", () => {
    expect(parseEpisodeSkipCommand({ id: "introdb:intro" })).toEqual({
      action: "skip",
      id: "introdb:intro",
      manual: false,
    });
    expect(parseEpisodeSkipCommand({ id: "a", manual: true })).toEqual({
      action: "skip",
      id: "a",
      manual: true,
    });
    expect(parseEpisodeSkipCommand({ id: "a", action: "undo" })).toEqual({
      action: "undo",
      id: "a",
      manual: false,
    });
    for (const bad of [
      null,
      "a",
      {},
      { id: 5 },
      { id: "x".repeat(101) },
      { id: "a", action: "nope" },
    ]) {
      expect(parseEpisodeSkipCommand(bad)).toBeUndefined();
    }
  });
});

describe("SegmentSkipTracker", () => {
  const segs = [
    { id: "a", start: 10, end: 40 },
    { id: "b", start: 100, end: 130 },
  ];
  it("skips allowed segments once per cooldown, never after an undo unless asked", () => {
    const t = new SegmentSkipTracker<(typeof segs)[number]>((s) => s.id);
    t.reset("v");
    expect(t.load("w", segs)).toBe(false);
    expect(t.load("v", segs)).toBe(true);
    expect(t.skipIf("a", () => false, 0)).toBeNull();
    expect(t.skipIf("a", () => true, 0)).toEqual(segs[0]);
    expect(t.skipIf("a", () => true, 100)).toBeNull();
    expect(t.undo("a")).toEqual(segs[0]);
    expect(t.skipIf("a", () => true, 1e9)).toBeNull();
    expect(t.skipIf("a", () => true, 1e9, true)).toEqual(segs[0]);
    expect(t.undo("zz")).toBeNull();
    expect(t.snapshot()).toEqual({
      video: "v",
      segments: segs,
      unskipped: ["a"],
    });
  });
});

describe("EpisodeSegmentTracker", () => {
  const lookup = {
    segments: [
      { id: "x:intro", kind: "intro" as const, start: 30, end: 90 },
      { id: "x:credits", kind: "credits" as const, start: 1300, end: null },
    ],
    noIntro: false,
  };

  it("requests once per video and key, retries after a failure", () => {
    const t = new EpisodeSegmentTracker();
    t.reset("v");
    expect(t.request("w", "k")).toBe(false);
    expect(t.request("v", "k")).toBe(true);
    expect(t.request("v", "k")).toBe(false);
    t.failed("k");
    expect(t.request("v", "k")).toBe(true);
    t.reset("v");
    expect(t.request("v", "k")).toBe(true);
  });

  it("resolves open ends once the duration is known", () => {
    const t = new EpisodeSegmentTracker();
    t.reset("v");
    expect(t.arrive("w", lookup)).toBe(false);
    expect(t.arrive("v", lookup)).toBe(true);
    expect(t.hasIntro).toBe(true);
    expect(t.snapshot()?.segments.map((s) => s.id)).toEqual(["x:intro"]);
    expect(t.setDuration("w", 1400)).toBe(false);
    expect(t.setDuration("v", "x")).toBe(false);
    expect(t.setDuration("v", 1400)).toBe(true);
    expect(t.snapshot()?.segments.at(-1)).toEqual({
      id: "x:credits",
      kind: "credits",
      start: 1300,
      end: 1400,
    });
    // The 30 s refresh with the same duration changes nothing
    expect(t.setDuration("v", 1400.2)).toBe(false);
  });

  it("a duration before the lookup is used when it arrives; no open ends = nothing to redo", () => {
    const t = new EpisodeSegmentTracker();
    t.reset("v");
    expect(t.setDuration("v", 1400)).toBe(false);
    t.arrive("v", lookup);
    expect(t.snapshot()?.segments).toHaveLength(2);
    t.reset("v");
    t.arrive("v", { segments: [lookup.segments[0]], noIntro: false });
    expect(t.setDuration("v", 1400)).toBe(false);
    t.reset("v");
    t.arrive("v", { segments: [], noIntro: true });
    expect(t.noIntro).toBe(true);
    expect(t.hasIntro).toBe(false);
    expect(t.snapshot()).toBeNull();
  });
});

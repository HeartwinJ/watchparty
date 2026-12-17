// Pick together's room driver (pickController.ts) with fake deps: the pool (catalogs, queue, history), private
// decks, taste, the match and how it plays, the shortlist, people leaving/coming back and the time limit.
import { describe, expect, it, vi } from "vitest";
import type { Catalog, Episode, Meta } from "./addons/catalog.ts";
import type { Discover, DiscoverItem } from "./addons/discover.ts";
import {
  catalogPoolItem,
  continuePoolItems,
  PickController,
  pickVideoMeta,
  queuePoolItems,
  watchlistPoolItems,
  type PickActor,
  type PickDeps,
} from "./pickController.ts";
import { PICK_LIMITS, type TasteProfile } from "./pickTogether.ts";
import type { HistoryEntry } from "./utils/history.ts";
import type { StoredWatchlistItem } from "./watchlist.ts";

const saved = (
  id: string,
  extra: Partial<StoredWatchlistItem> = {},
): StoredWatchlistItem => ({
  id,
  kind: "title",
  type: "movie",
  catalogId: "tt2",
  title: "Saved film",
  year: 2001,
  poster: "https://img.example.com/saved.jpg",
  addedAt: 1,
  ...extra,
});
const savedLink = (id: string) =>
  saved(id, {
    kind: "link",
    type: null,
    catalogId: null,
    title: "clip.mp4",
    poster: null,
    url: "https://example.com/clip.mp4",
  });

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setImmediate(r));
  }
};

const disc = (id: string, extra: Partial<DiscoverItem> = {}): DiscoverItem => ({
  id,
  type: "movie",
  name: `Film ${id}`,
  year: 2020,
  poster: `https://img.example.com/${id}.jpg`,
  description: "About it",
  genres: ["Comedy"],
  rating: 7,
  runtime: "100 min",
  movie: true,
  background: null,
  logo: null,
  ...extra,
});

const entry = (id: number, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  roomId: "/r",
  kind: "url",
  title: `Watched ${id}`,
  subtitle: null,
  poster: null,
  position: 600,
  duration: 3600,
  updatedAt: 1,
  finished: false,
  group: `g${id}`,
  itemKey: `k${id}`,
  url: `https://example.com/${id}.mp4`,
  meta: null,
  ...over,
});

const episode = (season: number, n: number): Episode => ({
  id: `tt50:${season}:${n}`,
  season,
  episode: n,
  title: `Episode ${n}`,
  released: null,
  thumbnail: null,
});

function setup(
  opts: {
    lists?: Record<string, DiscoverItem[] | Error>;
    queue?: PlaylistVideo[];
    watchlist?: StoredWatchlistItem[];
    history?: HistoryEntry[];
    roomSize?: number;
    discover?: boolean;
    catalog?: Partial<Catalog> | null;
    taste?: (userId: string) => Promise<TasteProfile>;
    seriesProgress?: PickDeps["seriesProgress"];
  } = {},
) {
  const states: PickState[] = [];
  const decks: Record<string, PickDeck[]> = {};
  const chat: ChatMessageBase[] = [];
  let now = 1_000_000;
  const lists = opts.lists ?? {
    "movie:": [disc("tt1"), disc("tt2"), disc("tt3")],
  };
  const list = vi.fn(async (type: string, genre: string | null) => {
    const v = lists[`${type}:${genre ?? ""}`] ?? [];
    if (v instanceof Error) {
      throw v;
    }
    return v;
  });
  const discover = { list, supportsGenre: () => true } as unknown as Discover;
  const deps: PickDeps = {
    broadcast: (s) => states.push(s),
    sendDeck: (clientId, deck) => (decks[clientId] ??= []).push(deck),
    chat: (line) => chat.push(line),
    roomSize: () => opts.roomSize ?? 2,
    queue: () => opts.queue ?? [],
    watchlist: vi.fn(() => opts.watchlist ?? []),
    history: () => opts.history ?? [],
    seriesProgress: opts.seriesProgress,
    playQueueItem: vi.fn(() => true),
    playWatchlistItem: vi.fn(() => true),
    playHistoryItem: vi.fn(),
    discover: () => (opts.discover === false ? null : discover),
    catalog: () =>
      opts.catalog === null ? null : ((opts.catalog ?? {}) as Catalog),
    loadTaste: vi.fn(
      opts.taste ?? (async () => ({ genres: {}, exclude: new Set<string>() })),
    ),
    recordSwipe: vi.fn(),
    saveForLater: vi.fn(),
    log: vi.fn(),
    now: () => now,
  };
  const pick = new PickController(deps);
  const replies: Record<string, string[]> = {};
  const actor = (
    clientId: string,
    userId: string | null = null,
  ): PickActor => ({
    clientId,
    userId,
    name: clientId.toUpperCase(),
    reply: (m) => (replies[clientId] ??= []).push(m),
  });
  const last = () => states.at(-1)!;
  /** Everything this person holds right now, from their deck messages */
  const held = (clientId: string) => {
    let cards: PickCard[] = [];
    for (const d of decks[clientId] ?? []) {
      cards = d.replace ? [...d.cards] : [...cards, ...d.cards];
    }
    return cards;
  };
  const swiped = new Set<string>();
  /** Swipes everything they hold (and what comes after) */
  const swipeAll = (a: PickActor, vote: (c: PickCard) => PickVote) => {
    for (let guard = 0; guard < 300; guard++) {
      const next = held(a.clientId).find(
        (c) => !swiped.has(`${a.clientId}|${c.id}`),
      );
      if (!next || pick.snapshot().status !== "active") {
        return;
      }
      swiped.add(`${a.clientId}|${next.id}`);
      pick.command(a, { action: "swipe", id: next.id, vote: vote(next) });
    }
  };
  return {
    pick,
    deps,
    states,
    decks,
    chat,
    list,
    replies,
    actor,
    last,
    held,
    swipeAll,
    advance: (ms: number) => (now += ms),
  };
}

describe("pool items", () => {
  it("Watch later items: titles keep their addon id, links get an opaque id and never a URL", () => {
    const items = watchlistPoolItems([
      saved("w1"),
      saved("w2", { type: "series", catalogId: "tt9" }),
      savedLink("w3"),
    ]);
    expect(items.map((i) => [i.card.id, i.card.type, i.card.movie])).toEqual([
      ["tt2", "movie", true],
      ["tt9", "series", false],
      ["watch:w3", null, true],
    ]);
    expect(items[0]).toMatchObject({
      card: { source: "watchlist", note: "On Watch later", name: "Saved film" },
      catalogId: "tt2",
    });
    expect(items[2].catalogId).toBeNull();
    expect(JSON.stringify(items)).not.toContain("example.com/clip");
  });

  it("turns catalog titles into cards ranked by list position", () => {
    expect(catalogPoolItem(disc("tt1"), 0, 1).rank).toBe(1);
    const p = catalogPoolItem(
      disc("kitsu:1", { type: "anime", movie: false }),
      2,
      3,
    );
    expect(p).toEqual({
      card: {
        id: "kitsu:1",
        source: "catalog",
        type: "anime",
        movie: false,
        name: "Film kitsu:1",
        year: 2020,
        poster: "https://img.example.com/kitsu:1.jpg",
        description: "About it",
        genres: ["Comedy"],
        rating: 7,
        runtime: "100 min",
        note: null,
      },
      rank: 0,
      catalogId: "kitsu:1",
    });
  });

  it("queue items: readable names, never URLs, and no shares", () => {
    const meta: VideoMeta = {
      source: "aiostreams",
      type: "series",
      id: "tt7:2:4",
      imdbId: "tt7",
      season: 2,
      episode: 4,
      title: "Show",
      episodeTitle: null,
      poster: "https://img.example.com/s.jpg",
      bingeGroup: null,
    };
    const items = queuePoolItems([
      {
        url: "https://aio.example.com/playback/SECRET/f.mkv#wp-name=Show",
        name: "x",
        duration: 0,
        type: "file",
        meta,
      },
      {
        url: "https://www.youtube.com/watch?v=abc",
        name: "A YouTube talk",
        img: "https://i.ytimg.com/vi/abc/hq.jpg",
        duration: 1500,
        type: "youtube",
      },
      {
        url: "https://cdn.example.com/files/holiday.mp4",
        name: "https://cdn.example.com/files/holiday.mp4",
        img: "http://insecure.example.com/i.jpg",
        duration: 20,
        type: "file",
      },
      { url: "screenshare://abc@x", name: "", duration: 0, type: "file" },
      { url: "", name: "", duration: 0, type: "file" },
    ] as PlaylistVideo[]);
    expect(
      items.map((i) => [
        i.card.name,
        i.card.type,
        i.card.movie,
        i.card.note,
        i.card.poster,
        i.card.runtime,
        i.catalogId,
      ]),
    ).toEqual([
      [
        "Show",
        "series",
        false,
        "In the queue · S02E04",
        "https://img.example.com/s.jpg",
        null,
        "tt7",
      ],
      [
        "A YouTube talk",
        null,
        true,
        "In the queue",
        "https://i.ytimg.com/vi/abc/hq.jpg",
        "25 min",
        null,
      ],
      ["holiday.mp4", null, true, "In the queue", null, "1 min", null],
    ]);
    expect(JSON.stringify(items.map((i) => i.card))).not.toMatch(
      /SECRET|https:\/\/cdn|aio\.example/,
    );
    expect(items[0].card.id).toMatch(/^queue:[0-9a-f]{16}$/);
  });

  it("continue items: one per title, half-watched only", () => {
    const meta: VideoMeta = {
      source: "aiostreams",
      type: "anime",
      id: "kitsu:9:3",
      imdbId: null,
      season: null,
      episode: 3,
      title: "Anime",
      episodeTitle: null,
      poster: null,
      bingeGroup: null,
    };
    const items = continuePoolItems([
      entry(1, {
        group: "meta:kitsu:9",
        meta,
        subtitle: "E03",
        title: "Anime",
      }),
      entry(2, { group: "meta:kitsu:9", meta }),
      entry(3, { finished: true }),
      entry(4, { position: 5 }),
      entry(5, { url: "fileshare://x@y" }),
      ...Array.from({ length: 12 }, (_, i) => entry(10 + i)),
    ]);
    expect(items[0]).toMatchObject({
      card: {
        id: "continue:1",
        source: "continue",
        type: "anime",
        movie: false,
        note: "Continue · E03",
      },
      catalogId: "kitsu:9",
    });
    expect(items[1].card).toMatchObject({
      id: "continue:10",
      note: "Continue watching",
      type: null,
    });
    expect(items).toHaveLength(8);
  });

  it("builds the picker's VideoMeta for a movie or an episode", () => {
    const film = catalogPoolItem(disc("tt1"), 0, 1).card;
    expect(pickVideoMeta(film, null, null)).toEqual({
      source: "aiostreams",
      type: "movie",
      id: "tt1",
      imdbId: "tt1",
      season: null,
      episode: null,
      title: "Film tt1",
      episodeTitle: null,
      poster: "https://img.example.com/tt1.jpg",
      bingeGroup: null,
    });
    const anime = catalogPoolItem(
      disc("kitsu:4", { type: "anime", movie: false }),
      0,
      1,
    ).card;
    expect(
      pickVideoMeta(anime, { ...episode(1, 1), id: "kitsu:4:1" }, "tt99"),
    ).toMatchObject({
      type: "anime",
      id: "kitsu:4:1",
      imdbId: "tt99",
      season: 1,
      episode: 1,
      episodeTitle: "Episode 1",
    });
    expect(pickVideoMeta({ ...film, type: null }, null, null).type).toBe(
      "movie",
    );
  });
});

describe("PickController", () => {
  it("starts a session: room items, catalogs per type, a chat line, the starter choosing", async () => {
    const t = setup({
      queue: [
        {
          url: "https://example.com/q.mp4",
          name: "Queued",
          duration: 0,
          type: "file",
        },
      ] as PlaylistVideo[],
      history: [entry(1)],
      lists: {
        "movie:": [disc("tt1")],
        "series:": [disc("tt5", { type: "series", movie: false })],
      },
    });
    const a = t.actor("a");
    expect(t.pick.snapshot()).toEqual({ status: "none" });
    t.pick.command(a, { action: "start", types: ["movie", "series"] });
    expect(t.chat).toEqual([{ id: "a", cmd: "pickStart", msg: "" }]);
    expect(t.last()).toMatchObject({
      status: "active",
      startedBy: { id: "a", name: "A" },
      types: ["movie", "series"],
      participants: [{ clientId: "a", choosing: true, swiped: 0 }],
      poolSize: 2,
      loading: true,
    });
    expect(t.list.mock.calls).toEqual([
      ["movie", null],
      ["series", null],
    ]);
    await flush();
    expect(t.last()).toMatchObject({ poolSize: 4, loading: false });
    // Only one session at a time
    t.pick.command(t.actor("b"), { action: "start", types: ["movie"] });
    expect(t.replies.b).toEqual([
      "Pick together is already running in this room.",
    ]);
    // Guests don't load a taste
    expect(t.deps.loadTaste).not.toHaveBeenCalled();
  });

  it("ignores bad commands, commands without a session, and floods", () => {
    const t = setup();
    const a = t.actor("a");
    t.pick.command(a, { action: "join" });
    t.pick.command(a, { action: "nope" });
    t.pick.command(a, null);
    expect(t.states).toEqual([]);
    t.pick.command(a, { action: "start", types: ["movie"] });
    const n = t.states.length;
    for (let i = 0; i < PICK_LIMITS.commandsPer10s + 5; i++) {
      t.pick.command(t.actor("b"), { action: "leave" });
    }
    t.pick.command(t.actor("b"), { action: "join" });
    expect(t.states.length).toBe(n);
  });

  it("deals private decks after the genre picks and records accounts' swipes", async () => {
    const t = setup({
      lists: {
        "movie:": [disc("tt1"), disc("tt2")],
        "movie:Comedy": [disc("tt3"), disc("tt4")],
        "movie:Horror": new Error("boom"),
      },
    });
    const a = t.actor("a", "user-a");
    const b = t.actor("b");
    t.pick.command(a, { action: "start", types: ["movie", "anime"] });
    await flush();
    t.pick.command(b, { action: "join" });
    t.pick.command(b, { action: "join" }); // Twice: nothing new
    expect(t.last()).toMatchObject({
      participants: [{ clientId: "a" }, { clientId: "b" }],
    });
    expect(t.deps.loadTaste).toHaveBeenCalledWith("user-a");
    // Nobody gets cards before picking genres
    expect(t.decks).toEqual({});
    t.pick.command(a, {
      action: "genres",
      genres: ["comedy", "Horror", "Not a genre"],
      types: ["movie"],
    });
    // The genre lists (canonical names) for their types only
    expect(t.list.mock.calls.slice(2)).toEqual([
      ["movie", "Comedy"],
      ["movie", "Horror"],
    ]);
    expect(t.decks.a[0]).toMatchObject({ replace: true, done: false });
    expect(t.decks.b).toBeUndefined();
    await flush();
    expect(t.deps.log).toHaveBeenCalledWith(
      expect.stringContaining("catalog failed"),
    );
    expect(
      t
        .held("a")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["tt1", "tt2", "tt3", "tt4"]);
    t.pick.command(a, { action: "swipe", id: "tt1", vote: "no" });
    expect(t.deps.recordSwipe).toHaveBeenCalledWith("user-a", {
      itemId: "tt1",
      type: "movie",
      vote: "no",
      genres: ["Comedy"],
    });
    // A swipe on a card they don't hold does nothing
    t.pick.command(a, { action: "swipe", id: "tt1", vote: "yes" });
    expect(t.deps.recordSwipe).toHaveBeenCalledTimes(1);
    // Guests: nothing stored
    t.pick.command(b, { action: "genres", genres: [], types: ["movie"] });
    t.pick.command(b, { action: "swipe", id: t.held("b")[0].id, vote: "yes" });
    expect(t.deps.recordSwipe).toHaveBeenCalledTimes(1);
    // A storage failure doesn't break the session
    vi.mocked(t.deps.recordSwipe).mockImplementation(() => {
      throw new Error("disk full");
    });
    t.pick.command(a, { action: "swipe", id: "tt2", vote: "seen" });
    expect(t.deps.log).toHaveBeenCalledWith(
      "[pick] saving a swipe failed: Error",
    );
  });

  it("applies an account's taste (finished titles left out); a failing taste is only logged", async () => {
    const t = setup({
      taste: async () => ({ genres: {}, exclude: new Set(["tt2"]) }),
    });
    const a = t.actor("a", "u1");
    t.pick.command(a, { action: "start", types: ["movie"] });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    expect(
      t
        .held("a")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["tt1", "tt3"]);

    const u = setup({ taste: async () => Promise.reject(new Error("db")) });
    u.pick.command(u.actor("a", "u1"), { action: "start", types: ["movie"] });
    await flush();
    expect(u.deps.log).toHaveBeenCalledWith("[pick] taste failed: Error");
  });

  it("everyone says yes: a match, a chat line without a person, then the movie to open in the picker", async () => {
    const t = setup();
    const a = t.actor("a");
    const b = t.actor("b");
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(b, { action: "join" });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    t.pick.command(b, { action: "genres", genres: [], types: ["movie"] });
    t.swipeAll(a, (c) => (c.id === "tt2" ? "yes" : "no"));
    t.swipeAll(b, (c) => (c.id === "tt2" ? "yes" : "no"));
    expect(t.chat.at(-1)).toEqual({
      id: "",
      cmd: "pickMatch",
      msg: JSON.stringify({ title: "Film tt2", via: "match" }),
    });
    expect(
      t.states.some(
        (s) =>
          s.status === "matched" &&
          s.result.play.kind === "streams" &&
          s.result.play.resolving,
      ),
    ).toBe(true);
    await flush();
    expect(t.last()).toMatchObject({
      status: "matched",
      result: {
        via: "match",
        play: {
          kind: "streams",
          resolving: false,
          meta: { id: "tt2", type: "movie" },
        },
      },
    });
    // Play is for room items only
    t.pick.command(a, { action: "play" });
    expect(t.deps.playQueueItem).not.toHaveBeenCalled();
    // Playing it (the picker hosts it) ends the session
    t.pick.hostChanged();
    expect(t.last()).toEqual({ status: "none", ended: "played", by: null });
    t.pick.hostChanged();
  });

  it("a series starts at S1E1, or where this room left off", async () => {
    const show = disc("tt50", { type: "series", movie: false, name: "Show" });
    const meta: Meta = {
      id: "tt50",
      type: "series",
      name: "Show",
      year: 2010,
      releaseInfo: null,
      poster: null,
      background: null,
      logo: null,
      description: null,
      runtime: null,
      genres: [],
      imdbId: "tt50",
      seasons: [
        { season: 1, episodes: [episode(1, 1), episode(1, 2)] },
        { season: 0, episodes: [episode(0, 1)] },
      ],
    };
    const watchedMeta: VideoMeta = {
      ...pickVideoMeta(catalogPoolItem(show, 0, 1).card, episode(1, 2), "tt50"),
      bingeGroup: "group",
    };
    const run = async (opts: Parameters<typeof setup>[0]) => {
      const t = setup({ roomSize: 1, lists: { "series:": [show] }, ...opts });
      const a = t.actor("a");
      t.pick.command(a, { action: "start", types: ["series"] });
      await flush();
      t.pick.command(a, { action: "genres", genres: [], types: ["series"] });
      t.pick.command(a, { action: "swipe", id: "tt50", vote: "yes" });
      await flush();
      return (t.last() as Extract<PickState, { status: "matched" }>).result
        .play;
    };
    const catalog = {
      meta: vi.fn(async () => meta),
      nextEpisode: vi.fn(async () => episode(2, 1)),
    };
    expect(await run({ catalog })).toMatchObject({
      meta: { id: "tt50:1:1", season: 1, episode: 1, imdbId: "tt50" },
    });
    // Finished an episode here: the next one
    expect(
      await run({
        catalog,
        history: [
          entry(1, { finished: true, meta: watchedMeta, group: "meta:tt50" }),
        ],
      }),
    ).toMatchObject({ meta: { id: "tt50:2:1" } });
    expect(catalog.nextEpisode).toHaveBeenCalledWith("series", "tt50:1:2");
    // Half-watched but too early to be a Continue card: that episode
    expect(
      await run({
        catalog,
        history: [
          entry(1, { position: 3, meta: watchedMeta, group: "meta:tt50" }),
        ],
      }),
    ).toMatchObject({ meta: { id: "tt50:1:2", bingeGroup: null } });
    // The last episode: from the start
    catalog.nextEpisode.mockResolvedValueOnce(null as unknown as Episode);
    expect(
      await run({
        catalog,
        history: [
          entry(1, { finished: true, meta: watchedMeta, group: "meta:tt50" }),
        ],
      }),
    ).toMatchObject({ meta: { id: "tt50:1:1" } });
    // Only specials
    catalog.meta.mockResolvedValueOnce({
      ...meta,
      seasons: [{ season: 0, episodes: [episode(0, 1)] }],
    });
    expect(await run({ catalog })).toMatchObject({ meta: { id: "tt50:0:1" } });
    catalog.meta.mockResolvedValueOnce({ ...meta, seasons: [] });
    expect(await run({ catalog })).toEqual({
      kind: "streams",
      meta: null,
      resolving: false,
    });
    // No catalog, or it fails: search by name instead
    expect(await run({ catalog: null })).toMatchObject({
      meta: null,
      resolving: false,
    });
    catalog.meta.mockRejectedValueOnce(new Error("down"));
    expect(await run({ catalog })).toMatchObject({ meta: null });
  });

  it("a series continues from the furthest of the room's history and its accounts' progress", async () => {
    const show = disc("tt50", { type: "series", movie: false, name: "Show" });
    const at = (season: number, ep: number): VideoMeta => ({
      ...pickVideoMeta(
        catalogPoolItem(show, 0, 1).card,
        episode(season, ep),
        "tt50",
      ),
      bingeGroup: null,
    });
    const catalog = {
      meta: vi.fn(),
      nextEpisode: vi.fn(async () => episode(2, 4)),
    };
    const seriesProgress = vi.fn((userIds: string[], seriesId: string) =>
      seriesId === "meta:tt50" && userIds.includes("u-b")
        ? [{ meta: at(2, 3), finished: true, updatedAt: 1 }]
        : [],
    );
    const t = setup({
      roomSize: 3,
      lists: { "series:": [show] },
      catalog,
      seriesProgress,
      history: [
        entry(1, { finished: true, meta: at(1, 2), group: "meta:tt50" }),
      ],
    });
    const a = t.actor("a", "u-a");
    const b = t.actor("b", "u-b");
    const guest = t.actor("c");
    t.pick.command(a, { action: "start", types: ["series"] });
    t.pick.command(b, { action: "join" });
    t.pick.command(guest, { action: "join" });
    await flush();
    for (const p of [a, b, guest]) {
      t.pick.command(p, { action: "genres", genres: [], types: ["series"] });
      t.pick.command(p, { action: "swipe", id: "tt50", vote: "yes" });
    }
    await flush();
    expect(seriesProgress).toHaveBeenCalledWith(["u-a", "u-b"], "meta:tt50");
    // b finished S02E03 elsewhere, further than the room's S01E02: the episode after it
    expect(catalog.nextEpisode).toHaveBeenCalledWith("series", "tt50:2:3");
    expect(
      (t.last() as Extract<PickState, { status: "matched" }>).result.play,
    ).toMatchObject({ meta: { id: "tt50:2:4" } });
  });

  it("plays a picked queue or history item for the room", async () => {
    const queue = [
      {
        url: "https://example.com/q.mp4",
        name: "Queued",
        duration: 0,
        type: "file",
      },
    ] as PlaylistVideo[];
    const t = setup({
      queue,
      history: [entry(7)],
      roomSize: 1,
      discover: false,
    });
    const a = t.actor("a");
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    const ids = t.held("a").map((c) => c.id);
    const q = ids.find((id) => id.startsWith("queue:"))!;
    // Not matched yet: nothing to play
    t.pick.command(a, { action: "play" });
    t.pick.command(a, { action: "swipe", id: q, vote: "yes" });
    expect(t.last()).toMatchObject({
      status: "matched",
      result: { play: { kind: "room" } },
    });
    t.pick.command(a, { action: "play" });
    expect(t.deps.playQueueItem).toHaveBeenCalledWith(
      "https://example.com/q.mp4",
      "a",
    );
    vi.mocked(t.deps.playQueueItem).mockReturnValueOnce(false);
    t.pick.command(a, { action: "play" });
    expect(t.replies.a).toEqual(["That video isn't in the queue anymore."]);
    // Keep swiping, then the history item
    t.pick.command(a, { action: "continue" });
    t.pick.command(a, { action: "swipe", id: "continue:7", vote: "yes" });
    t.pick.command(a, { action: "play" });
    expect(t.deps.playHistoryItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, url: "https://example.com/7.mp4" }),
      "a",
    );
  });

  it("Watch later: saved titles replace the catalog's copy and open the picker, saved links play in the room", async () => {
    const t = setup({ watchlist: [saved("w1"), savedLink("w2")], roomSize: 1 });
    const a = t.actor("a", "user-a");
    t.pick.command(a, { action: "start", types: ["movie"] });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    const cards = t.held("a");
    // tt2 is in the catalog too: one card, the room's
    expect(cards.filter((c) => c.id === "tt2")).toEqual([
      expect.objectContaining({ source: "watchlist", note: "On Watch later" }),
    ]);
    // Both saved items are dealt (their order against the catalog depends on the per-person jitter)
    expect(cards.filter((c) => c.source === "watchlist")).toHaveLength(2);
    t.pick.command(a, { action: "swipe", id: "tt2", vote: "yes" });
    await flush();
    expect(t.last()).toMatchObject({
      result: { play: { kind: "streams", meta: { id: "tt2" } } },
    });
    t.pick.command(a, { action: "continue" });
    t.pick.command(a, { action: "swipe", id: "watch:w2", vote: "yes" });
    expect(t.last()).toMatchObject({ result: { play: { kind: "room" } } });
    t.pick.command(a, { action: "play" });
    expect(t.deps.watchlist).toHaveBeenCalledWith("user-a");
    expect(t.deps.playWatchlistItem).toHaveBeenCalledWith("user-a", "w2", "a");
    vi.mocked(t.deps.playWatchlistItem).mockReturnValueOnce(false);
    t.pick.command(a, { action: "play" });
    expect(t.replies.a).toEqual([
      "That video isn't on the Watch later list anymore.",
    ]);
  });

  it("Watch later answers save catalog titles for the swiper, never room items or links", async () => {
    const t = setup({
      watchlist: [saved("w1"), savedLink("w2")],
      queue: [
        {
          url: "https://example.com/q.mp4",
          name: "Queued",
          duration: 0,
          type: "file",
        },
      ],
      roomSize: 1,
    });
    const a = t.actor("a", "user-a");
    t.pick.command(a, { action: "start", types: ["movie"] });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    const ids = t.held("a").map((c) => c.id);
    const q = ids.find((id) => id.startsWith("queue:"))!;
    // Room items and saved links: ignored (no save, no taste, the card stays)
    for (const id of [q, "watch:w2"]) {
      t.pick.command(a, { action: "swipe", id, vote: "later" });
    }
    expect(t.deps.saveForLater).not.toHaveBeenCalled();
    expect(t.deps.recordSwipe).not.toHaveBeenCalled();
    expect(t.last()).toMatchObject({ participants: [{ swiped: 0 }] });
    // A catalog title: saved as the swiper, no URL, and kept for taste
    t.pick.command(a, { action: "swipe", id: "tt1", vote: "later" });
    expect(t.deps.saveForLater).toHaveBeenCalledWith("a", "user-a", {
      type: "movie",
      catalogId: "tt1",
      title: "Film tt1",
      year: 2020,
      poster: "https://img.example.com/tt1.jpg",
    });
    expect(t.deps.recordSwipe).toHaveBeenCalledWith(
      "user-a",
      expect.objectContaining({ itemId: "tt1", vote: "later" }),
    );
    // Already on the list: passed on too (the list ignores the duplicate)
    t.pick.command(a, { action: "swipe", id: "tt2", vote: "later" });
    expect(t.deps.saveForLater).toHaveBeenLastCalledWith(
      "a",
      "user-a",
      expect.objectContaining({ catalogId: "tt2" }),
    );
    // Alone in the room, later isn't a yes: no match
    expect(t.last().status).toBe("active");
    // A failing save is only logged
    vi.mocked(t.deps.saveForLater).mockImplementation(() => {
      throw new Error("boom");
    });
    t.pick.command(a, { action: "swipe", id: "tt3", vote: "later" });
    expect(t.deps.log).toHaveBeenCalledWith(
      "[pick] saving for later failed: Error",
    );
    expect(
      JSON.stringify(vi.mocked(t.deps.saveForLater).mock.calls),
    ).not.toMatch(/https:\/\/example\.com/);
  });

  it("Watch later is for accounts: guests' lists aren't in the pool and their swipes up are ignored", async () => {
    const t = setup({ watchlist: [saved("w1", { catalogId: "tt9" })] });
    const guest = t.actor("g");
    const member = t.actor("m", "user-m");
    t.pick.command(guest, { action: "start", types: ["movie"] });
    await flush();
    t.pick.command(guest, { action: "genres", genres: [], types: ["movie"] });
    expect(t.deps.watchlist).not.toHaveBeenCalled();
    expect(t.held("g").map((c) => c.id)).not.toContain("tt9");
    t.pick.command(guest, { action: "swipe", id: "tt1", vote: "later" });
    expect(t.deps.saveForLater).not.toHaveBeenCalled();
    expect(t.last()).toMatchObject({ participants: [{ swiped: 0 }] });
    // A member joining brings their list into the pool, also for the others' next cards
    t.pick.command(member, { action: "join" });
    expect(t.deps.watchlist).toHaveBeenCalledWith("user-m");
    t.pick.command(member, { action: "genres", genres: [], types: ["movie"] });
    expect(t.held("m").map((c) => c.id)).toContain("tt9");
  });

  it("no match: everyone through their deck gives the shortlist; anyone can choose", async () => {
    const t = setup();
    const a = t.actor("a");
    const b = t.actor("b");
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(b, { action: "join" });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    t.pick.command(b, { action: "genres", genres: [], types: ["movie"] });
    t.swipeAll(a, (c) => (c.id === "tt1" ? "yes" : "no"));
    expect(t.decks.a.at(-1)).toMatchObject({ cards: [], done: true });
    expect(t.last().status).toBe("active");
    t.swipeAll(b, (c) => (c.id === "tt3" ? "yes" : "no"));
    const sl = t.last() as Extract<PickState, { status: "shortlist" }>;
    expect(sl.status).toBe("shortlist");
    expect(sl.shortlist.map((x) => [x.card.id, x.yes, x.no])).toEqual([
      ["tt1", 1, 1],
      ["tt3", 1, 1],
      ["tt2", 0, 2],
    ]);
    expect(sl.overlap).toBe(33);
    t.pick.command(t.actor("c"), { action: "choose", id: "tt9" });
    expect(t.last().status).toBe("shortlist");
    t.pick.command(t.actor("c"), { action: "choose", id: "tt3" });
    expect(t.last()).toMatchObject({
      status: "matched",
      result: {
        via: "shortlist",
        by: { id: "c", name: "C" },
        card: { id: "tt3" },
      },
    });
    expect(t.chat.at(-1)?.msg).toBe(
      JSON.stringify({ title: "Film tt3", via: "shortlist" }),
    );
    // A shortlist pick can't keep swiping
    t.pick.command(a, { action: "continue" });
    expect(t.last().status).toBe("matched");
  });

  it("someone leaving can make it a match; the last one leaving ends it", async () => {
    const t = setup({ roomSize: 3 });
    const [a, b, c] = ["a", "b", "c"].map((id) => t.actor(id));
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(b, { action: "join" });
    t.pick.command(c, { action: "join" });
    await flush();
    for (const p of [a, b]) {
      t.pick.command(p, { action: "genres", genres: [], types: ["movie"] });
      t.pick.command(p, {
        action: "swipe",
        id: t.held(p.clientId).find((x) => x.id === "tt1")!.id,
        vote: "yes",
      });
    }
    expect(t.last().status).toBe("active");
    t.pick.command(t.actor("x"), { action: "leave" }); // Not in it
    t.pick.command(c, { action: "leave" });
    expect(t.last()).toMatchObject({
      status: "matched",
      result: { card: { id: "tt1" } },
    });
    t.pick.command(a, { action: "continue" });
    expect(t.last().status).toBe("active");
    t.pick.command(a, { action: "leave" });
    t.pick.command(b, { action: "leave" });
    expect(t.last()).toEqual({ status: "none", ended: "empty", by: null });
    expect(t.pick.snapshot()).toEqual({ status: "none" });
  });

  it("someone leaving makes the rest done: the shortlist", async () => {
    const t = setup();
    const [a, b] = ["a", "b"].map((id) => t.actor(id));
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(b, { action: "join" });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    t.swipeAll(a, () => "no");
    t.pick.command(b, { action: "leave" });
    expect(t.last().status).toBe("shortlist");
  });

  it("anyone can end it", () => {
    const t = setup();
    t.pick.command(t.actor("a"), { action: "start", types: ["movie"] });
    t.pick.command(t.actor("z"), { action: "end" });
    expect(t.last()).toEqual({
      status: "none",
      ended: "ended",
      by: { id: "z", name: "Z" },
    });
  });

  it("people who disconnect stay a while, get their cards back, or are dropped", async () => {
    const t = setup();
    const [a, b] = ["a", "b"].map((id) => t.actor(id));
    t.pick.command(a, { action: "start", types: ["movie"] });
    t.pick.command(b, { action: "join" });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    t.pick.disconnected("a");
    t.pick.disconnected("stranger");
    expect(t.last()).toMatchObject({
      participants: [{ clientId: "a", away: true }, { away: false }],
    });
    const before = t.decks.a.length;
    t.pick.connected("a");
    expect(t.decks.a.length).toBe(before + 1);
    expect(t.decks.a.at(-1)).toMatchObject({ replace: true });
    expect(t.decks.a.at(-1)!.cards).toHaveLength(3);
    // Still choosing: no cards to resend
    t.pick.disconnected("b");
    t.pick.connected("b");
    expect(t.decks.b).toBeUndefined();
    t.pick.connected("stranger");
    // Gone for good after the grace period
    t.pick.disconnected("b");
    t.advance(PICK_LIMITS.awayGraceMs);
    t.pick.tick();
    expect(t.last()).toMatchObject({ participants: [{ clientId: "a" }] });
    t.pick.disconnected("a");
    t.advance(PICK_LIMITS.awayGraceMs);
    t.pick.tick();
    expect(t.last()).toMatchObject({ status: "none", ended: "empty" });
    t.pick.tick();
  });

  it("the time limit shows the shortlist; an old finished session ends", () => {
    const t = setup();
    t.pick.command(t.actor("a"), { action: "start", types: ["movie"] });
    t.pick.tick();
    expect(t.last().status).toBe("active");
    t.advance(PICK_LIMITS.timeLimitMs);
    t.pick.tick();
    expect(t.last().status).toBe("shortlist");
    t.advance(20 * 60 * 1000);
    t.pick.tick();
    expect(t.last()).toEqual({ status: "none", ended: "ended", by: null });
  });

  it("without catalogs the pool is the room's own items; a session that ended ignores late lists", async () => {
    const t = setup({ discover: false });
    const a = t.actor("a");
    t.pick.command(a, { action: "start", types: ["movie"] });
    expect(t.last()).toMatchObject({ poolSize: 0, loading: false });
    // Nothing to swipe: done at once, so the (empty) shortlist
    t.pick.command(a, { action: "genres", genres: [], types: ["movie"] });
    expect(t.decks.a).toEqual([
      { id: expect.any(String), cards: [], replace: true, done: true },
    ]);
    expect(t.last()).toMatchObject({ status: "shortlist", shortlist: [] });

    const u = setup();
    u.pick.command(u.actor("a"), { action: "start", types: ["movie"] });
    u.pick.command(u.actor("a"), { action: "end" });
    await flush();
    expect(u.last()).toMatchObject({ status: "none" });
  });

  it("a match looked up after the session ended isn't announced again", async () => {
    let resolveMeta: (m: Meta) => void = () => {};
    const show = disc("tt50", { type: "series", movie: false });
    const t = setup({
      roomSize: 1,
      lists: { "series:": [show] },
      catalog: { meta: () => new Promise<Meta>((r) => (resolveMeta = r)) },
    });
    const a = t.actor("a");
    t.pick.command(a, { action: "start", types: ["series"] });
    await flush();
    t.pick.command(a, { action: "genres", genres: [], types: ["series"] });
    t.pick.command(a, { action: "swipe", id: "tt50", vote: "yes" });
    t.pick.command(a, { action: "end" });
    const n = t.states.length;
    resolveMeta({ seasons: [], imdbId: null } as unknown as Meta);
    await flush();
    expect(t.states.length).toBe(n);
  });
});

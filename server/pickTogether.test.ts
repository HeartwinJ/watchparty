// Pick together's pure session (pickTogether.ts): commands, ranking, private decks, the unanimous match with people
// joining and leaving, the no-match shortlist, the taste overlap, and that no broadcast carries anyone's votes.
import { describe, expect, it } from "vitest";
import {
  cardGenres,
  isCatalogTitle,
  jitter,
  parsePickCommand,
  PICK_LIMITS,
  PickSession,
  scoreItem,
  tasteOverlap,
  type PoolItem,
} from "./pickTogether.ts";

const card = (id: string, extra: Partial<PickCard> = {}): PickCard => ({
  id,
  source: "catalog",
  type: "movie",
  movie: true,
  name: `Title ${id}`,
  year: 2020,
  poster: null,
  description: null,
  genres: [],
  rating: null,
  runtime: null,
  note: null,
  ...extra,
});
const item = (
  id: string,
  extra: Partial<PickCard> = {},
  rank = 0.5,
  catalogId: string | null = id,
): PoolItem => ({ card: card(id, extra), rank, catalogId });

function session(types: PickContentType[] = ["movie", "series", "anime"]) {
  return new PickSession({
    id: "s1",
    startedBy: { id: "a", name: "Alex" },
    types,
    now: 1000,
  });
}

/** Everyone joined and picked "anything" */
function withPeople(s: PickSession, ...ids: string[]) {
  for (const id of ids) {
    s.join(id);
    s.setGenres(id, [], s.types);
  }
  return s;
}

/** Swipes through someone's whole deck: `vote(id)` decides */
function swipeAll(
  s: PickSession,
  who: string,
  vote: (id: string) => PickVote,
  roomSize = 9,
) {
  const outcomes: string[] = [];
  for (let guard = 0; guard < 500; guard++) {
    const cards = s.deal(who);
    const held = s.dealtCards(who);
    if (!held.length) {
      break;
    }
    for (const c of held) {
      outcomes.push(s.swipe(who, c.id, vote(c.id), roomSize));
      if (s.status !== "active") {
        return outcomes;
      }
    }
    void cards;
  }
  return outcomes;
}

describe("isCatalogTitle", () => {
  it("catalog titles and saved titles open the picker; room items and saved links don't", () => {
    const card = (c: Partial<PickCard>): PickCard => ({
      id: "tt1",
      source: "catalog",
      type: "movie",
      movie: true,
      name: "X",
      year: null,
      poster: null,
      description: null,
      genres: [],
      rating: null,
      runtime: null,
      note: null,
      ...c,
    });
    expect(isCatalogTitle(card({}))).toBe(true);
    expect(isCatalogTitle(card({ source: "watchlist" }))).toBe(true);
    expect(
      isCatalogTitle(card({ source: "watchlist", id: "watch:a", type: null })),
    ).toBe(false);
    expect(
      isCatalogTitle(
        card({ source: "watchlist", id: "watch:a", type: "movie" }),
      ),
    ).toBe(false);
    expect(isCatalogTitle(card({ source: "queue", id: "queue:1" }))).toBe(
      false,
    );
    expect(isCatalogTitle(card({ type: null }))).toBe(false);
  });
});

describe("parsePickCommand", () => {
  it("accepts valid commands", () => {
    expect(
      parsePickCommand({ action: "start", types: ["anime", "movie"] }),
    ).toEqual({ action: "start", types: ["movie", "anime"] });
    expect(
      parsePickCommand({
        action: "genres",
        genres: [" Comedy ", "Comedy", "Drama"],
        types: ["series"],
      }),
    ).toEqual({
      action: "genres",
      genres: ["Comedy", "Drama"],
      types: ["series"],
    });
    expect(
      parsePickCommand({ action: "genres", genres: [], types: ["movie"] }),
    ).toMatchObject({ genres: [] });
    expect(
      parsePickCommand({ action: "swipe", id: "kitsu:11", vote: "seen" }),
    ).toEqual({ action: "swipe", id: "kitsu:11", vote: "seen" });
    expect(
      parsePickCommand({ action: "swipe", id: "tt1", vote: "later" }),
    ).toEqual({ action: "swipe", id: "tt1", vote: "later" });
    expect(parsePickCommand({ action: "choose", id: "queue:abc" })).toEqual({
      action: "choose",
      id: "queue:abc",
    });
    for (const action of ["join", "leave", "end", "continue", "play"]) {
      expect(parsePickCommand({ action, extra: 1 })).toEqual({ action });
    }
  });

  it("refuses anything else", () => {
    const bad: unknown[] = [
      null,
      "start",
      42,
      {},
      { action: "nope" },
      { action: "start" },
      { action: "start", types: [] },
      { action: "start", types: ["movie", "movie"] },
      { action: "start", types: ["movie", "tv"] },
      { action: "start", types: ["movie", "series", "anime", "x"] },
      { action: "start", types: "movie" },
      { action: "genres", genres: ["Comedy"] },
      { action: "genres", genres: "Comedy", types: ["movie"] },
      { action: "genres", genres: [1], types: ["movie"] },
      { action: "genres", genres: [" "], types: ["movie"] },
      { action: "genres", genres: ["x".repeat(41)], types: ["movie"] },
      { action: "genres", genres: ["bad\u0007"], types: ["movie"] },
      {
        action: "genres",
        genres: Array.from({ length: 9 }, (_, i) => `g${i}`),
        types: ["movie"],
      },
      { action: "swipe", id: "tt1", vote: "maybe" },
      { action: "swipe", id: "../etc", vote: "yes" },
      { action: "swipe", id: "x".repeat(65), vote: "yes" },
      { action: "swipe", vote: "yes" },
      { action: "choose", id: 5 },
      { action: "choose", id: "a b" },
    ];
    for (const raw of bad) {
      expect(parsePickCommand(raw)).toBeNull();
    }
  });
});

describe("ranking", () => {
  it("jitter is stable per seed and id, within 0–1", () => {
    expect(jitter("a", "x")).toBe(jitter("a", "x"));
    expect(jitter("a", "x")).not.toBe(jitter("b", "x"));
    for (const id of ["1", "2", "tt3", "kitsu:4"]) {
      const j = jitter("seed", id);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(1);
    }
  });

  it("anime counts as animation", () => {
    expect(
      cardGenres(card("k", { type: "anime", genres: ["Action"] })),
    ).toEqual(["action", "animation"]);
    expect(
      cardGenres(card("k", { type: "anime", genres: ["Animation"] })),
    ).toEqual(["animation"]);
    expect(cardGenres(card("m", { genres: ["Drama"] }))).toEqual(["drama"]);
  });

  it("weighs genre picks, taste, source, popularity, rating and others' yeses", () => {
    const base = { clientId: "p", genres: [] as string[], taste: null };
    const comedy = item("c", { genres: ["Comedy"] }, 0);
    const horror = item("h", { genres: ["Horror"] }, 0);
    const unknown = item("u", {}, 0);
    const score = (
      who: Parameters<typeof scoreItem>[0],
      it: PoolItem,
      yes = 0,
    ) =>
      scoreItem(who, it, yes, "s") - jitter("s" + who.clientId, it.card.id) * 2;

    // Anything: no genre effect
    expect(score(base, comedy)).toBe(score(base, horror));
    const likesComedy = { ...base, genres: ["comedy", "drama"] };
    expect(score(likesComedy, comedy)).toBe(3);
    expect(score(likesComedy, horror)).toBe(-4);
    // Unknown genres are neutral
    expect(score(likesComedy, unknown)).toBe(0);
    expect(
      score(likesComedy, item("cd", { genres: ["Comedy", "Drama"] }, 0)),
    ).toBe(4);

    const taste = {
      ...base,
      taste: { genres: { comedy: 1, horror: -1 }, exclude: new Set<string>() },
    };
    expect(score(taste, comedy)).toBe(3);
    expect(score(taste, horror)).toBe(-3);

    expect(score(base, item("q", { source: "queue" }, 0))).toBe(3);
    expect(score(base, item("w", { source: "watchlist" }, 0))).toBe(3);
    expect(score(base, item("r", { source: "continue" }, 0))).toBe(2.5);
    expect(score(base, item("top", {}, 1))).toBe(2);
    expect(score(base, item("great", { rating: 10 }, 0))).toBeCloseTo(1.4);
    expect(score(base, item("bad", { rating: 2 }, 0))).toBe(-1.5);
    expect(score(base, item("ok", { rating: 7.5 }, 0))).toBeCloseTo(0.4);
    // Others' yeses, capped at 3
    expect(score(base, comedy, 1)).toBe(2.5);
    expect(score(base, comedy, 5)).toBe(7.5);
  });

  it("taste overlap counts agreeing yes/no votes between every two people", () => {
    const a = new Map<string, PickVote>([
      ["1", "yes"],
      ["2", "no"],
      ["3", "yes"],
      ["4", "seen"],
    ]);
    const b = new Map<string, PickVote>([
      ["1", "yes"],
      ["2", "yes"],
      ["3", "yes"],
      ["4", "yes"],
    ]);
    expect(tasteOverlap([a, b])).toBe(67);
    expect(tasteOverlap([a])).toBeNull();
    // Watch later counts like seen it: not at all
    const c = new Map<string, PickVote>([...a, ["4", "later"], ["5", "later"]]);
    const d = new Map<string, PickVote>([...b, ["5", "later"]]);
    expect(tasteOverlap([c, d])).toBe(67);
    expect(
      tasteOverlap([new Map([["1", "yes"]]), new Map([["1", "yes"]])]),
    ).toBeNull();
  });
});

describe("PickSession", () => {
  it("pools titles once (by id and addon id) up to the cap", () => {
    const s = session();
    expect(
      s.addItems([
        item("queue:1", { source: "queue" }, 0.5, "tt1"),
        item("tt1"),
        item("queue:1", { source: "queue" }, 0.5, null),
        item("tt2"),
      ]),
    ).toBe(2);
    expect(s.item("tt1")).toBeUndefined();
    expect(s.item("queue:1")?.card.source).toBe("queue");
    const many = Array.from({ length: 200 }, (_, i) => item(`tt${100 + i}`));
    expect(s.addItems(many)).toBe(PICK_LIMITS.poolMax - 2);
    expect(s.addItems([item("tt999")])).toBe(0);
  });

  it("joins and deals each person's own deck once they picked genres", () => {
    const s = session(["movie", "series"]);
    s.addItems([
      item("m1", { genres: ["Comedy"] }, 1),
      item("m2", { genres: ["Horror"] }, 1),
      item("s1", { type: "series", movie: false, genres: ["Comedy"] }, 0),
      item("a1", { type: "anime" }, 1),
      item("link", { type: null, source: "queue" }, 0, null),
    ]);
    expect(s.join("a")).toBe(true);
    expect(s.join("a")).toBe(false);
    expect(s.isChoosing("a")).toBe(true);
    // Still choosing: nothing yet
    expect(s.deal("a")).toEqual([]);
    expect(s.setGenres("ghost", [], ["movie"])).toBe(false);
    // Anime isn't allowed in this session; series only for this person
    expect(s.setGenres("a", ["Comedy"], ["series", "anime"])).toBe(true);
    expect(s.genresOf("a")).toEqual({ genres: ["comedy"], types: ["series"] });
    expect(s.genresOf("nobody")).toBeNull();
    const dealt = s.deal("a").map((c) => c.id);
    expect(dealt.sort()).toEqual(["link", "s1"]);
    // Holding enough: no more
    s.join("b");
    s.setGenres("b", [], ["anime"]); // Not allowed: falls back to the session's types
    expect(s.genresOf("b")!.types).toEqual(["movie", "series"]);
    expect(s.deal("b").map((c) => c.id)).not.toContain("a1");
    expect(s.deal("b")).toEqual([]);
    expect(s.dealtCards("nobody")).toEqual([]);
    expect(s.participantIds()).toEqual(["a", "b"]);
  });

  it("other genres replace the cards someone is holding", () => {
    const s = session(["movie"]);
    const of = (genre: string) =>
      Array.from({ length: 30 }, (_, i) =>
        item(`${genre}-${i}`, { genres: [genre] }),
      );
    s.addItems([...of("Comedy"), ...of("Horror")]);
    const held = () => [
      ...new Set(s.dealtCards("a").map((c) => c.id.split("-")[0])),
    ];
    s.join("a");
    s.setGenres("a", ["Comedy"], ["movie"]);
    s.deal("a");
    expect(held()).toEqual(["Comedy"]);
    s.setGenres("a", ["Horror"], ["movie"]);
    expect(s.deal("a")).not.toEqual([]);
    expect(held()).toEqual(["Horror"]);
  });

  it("skips titles a person finished or marked seen (taste)", () => {
    const s = session();
    s.addItems([item("tt1"), item("tt2"), item("x", {}, 0.5, null)]);
    s.join("a");
    s.setTaste("a", { genres: {}, exclude: new Set(["tt1"]) });
    s.setTaste("nobody", { genres: {}, exclude: new Set() });
    s.setGenres("a", [], ["movie"]);
    expect(
      s
        .deal("a")
        .map((c) => c.id)
        .sort(),
    ).toEqual(["tt2", "x"]);
  });

  it("matches when everyone says yes, only on dealt cards", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("tt1"), item("tt2")]);
    s.deal("a");
    s.deal("b");
    expect(s.swipe("a", "tt9", "yes", 2)).toBe("ignored");
    expect(s.swipe("nobody", "tt1", "yes", 2)).toBe("ignored");
    expect(s.swipe("a", "tt1", "yes", 2)).toBe("ok");
    // Not twice
    expect(s.swipe("a", "tt1", "no", 2)).toBe("ignored");
    expect(s.swipe("b", "tt2", "no", 2)).toBe("ok");
    expect(s.swipe("b", "tt1", "yes", 2)).toBe("match");
    expect(s.status).toBe("matched");
    expect(s.picked?.card.id).toBe("tt1");
    const snap = s.snapshot();
    expect(snap).toMatchObject({
      status: "matched",
      result: {
        card: { id: "tt1" },
        via: "match",
        by: null,
        play: { kind: "streams", meta: null, resolving: true },
      },
    });
    // Nothing more while matched
    expect(s.swipe("a", "tt2", "yes", 2)).toBe("ignored");
    expect(s.deal("a")).toEqual([]);
    expect(s.join("c")).toBe(false);
    expect(s.setGenres("a", [], ["movie"])).toBe(false);
  });

  it("a room item's match plays in the room", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("queue:x", { source: "queue", type: null }, 0.5, null)]);
    for (const p of ["a", "b"]) {
      s.deal(p);
      s.swipe(p, "queue:x", "yes", 2);
    }
    expect(s.snapshot()).toMatchObject({
      status: "matched",
      result: { play: { kind: "room" } },
    });
    expect(s.setPlay("queue:x", { kind: "room" })).toBe(true);
    expect(s.setPlay("other", { kind: "room" })).toBe(false);
  });

  it("needs two people unless they're alone in the room", () => {
    const s = withPeople(session(), "a");
    s.addItems([item("tt1"), item("tt2")]);
    s.deal("a");
    expect(s.swipe("a", "tt1", "yes", 3)).toBe("ok");
    expect(s.swipe("a", "tt2", "yes", 1)).toBe("match");
  });

  it("a late joiner must agree too; someone leaving can complete a match", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("tt1"), item("tt2"), item("tt3")]);
    s.deal("a");
    s.deal("b");
    s.swipe("a", "tt1", "yes", 3);
    withPeople(s, "c");
    // tt1 ranks higher for c now (others said yes), but it's c's call
    s.deal("c");
    expect(s.swipe("b", "tt1", "yes", 3)).toBe("ok");
    expect(s.status).toBe("active");
    // c leaves before swiping: a and b agree
    expect(s.leave("c")).toBe(true);
    expect(s.leave("c")).toBe(false);
    expect(s.checkAll(2)).toBe(true);
    expect(s.picked?.card.id).toBe("tt1");
    expect(s.checkAll(2)).toBe(false);
  });

  it("nobody left: no match", () => {
    const s = withPeople(session(), "a");
    s.addItems([item("tt1")]);
    s.deal("a");
    s.swipe("a", "tt1", "yes", 2);
    s.leave("a");
    expect(s.checkAll(0)).toBe(false);
  });

  it("moves others' yeses up in the next batches", () => {
    const s = withPeople(session(), "a", "b");
    const pool = Array.from({ length: 30 }, (_, i) =>
      item(`tt${i}`, {}, 1 - i / 30),
    );
    s.addItems(pool);
    // a goes through everything and only likes the least popular title
    const last = "tt29";
    swipeAll(s, "a", (id) => (id === last ? "yes" : "no"));
    // b's deck: it comes within the first two batches
    const seen: string[] = [];
    for (let i = 0; i < 2; i++) {
      const held = [...s.dealtCards("b"), ...s.deal("b")];
      for (const c of held) {
        seen.push(c.id);
        s.swipe("b", c.id, "no", 2);
      }
    }
    expect(seen.slice(0, PICK_LIMITS.batch * 2)).toContain(last);
  });

  it("knows when someone (and everyone) is through their deck", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("tt1"), item("tt2")]);
    expect(s.isDone("a")).toBe(false);
    swipeAll(s, "a", () => "no");
    expect(s.isDone("a")).toBe(true);
    expect(s.allDone()).toBe(false);
    // More titles arriving: not done anymore
    s.loading = 1;
    expect(s.isDone("a")).toBe(false);
    s.loading = 0;
    swipeAll(s, "b", () => "seen");
    expect(s.allDone()).toBe(true);
    expect(s.isDone("nobody")).toBe(false);
    expect(withPeople(session()).allDone()).toBe(false);
  });

  it("no match: a shortlist by fewest no's then most yes's, counts only", () => {
    const s = withPeople(session(), "a", "b", "c");
    s.addItems([
      item("both", {}, 0.1),
      item("one", {}, 0.9),
      item("hated", {}, 1),
      item("split", {}, 0.5),
      item("unseen", {}, 1),
      item("seenOnly", {}, 1),
    ]);
    const votes: Record<string, Record<string, PickVote>> = {
      a: {
        both: "yes",
        one: "yes",
        hated: "no",
        split: "yes",
        seenOnly: "seen",
      },
      b: {
        both: "yes",
        one: "seen",
        hated: "no",
        split: "no",
        seenOnly: "seen",
      },
      c: { both: "no", one: "no", hated: "no", split: "yes" },
    };
    for (const who of ["a", "b", "c"]) {
      swipeAll(s, who, (id) => votes[who][id] ?? "seen");
    }
    expect(s.status).toBe("active");
    s.toShortlist();
    const snap = s.snapshot() as Extract<PickState, { status: "shortlist" }>;
    expect(snap.status).toBe("shortlist");
    expect(snap.shortlist.map((x) => [x.card.id, x.yes, x.no])).toEqual([
      // Same counts: the more popular one first
      ["split", 2, 1],
      ["both", 2, 1],
      ["one", 1, 1],
    ]);
    // Agreement between the three
    expect(snap.overlap).toEqual(expect.any(Number));
    // Not twice
    s.toShortlist();
    // Choosing from it
    expect(s.choose("hated", { id: "a" })).toBe(false);
    expect(s.choose("one", { id: "b", name: "Bo" })).toBe(true);
    expect(s.snapshot()).toMatchObject({
      status: "matched",
      result: { card: { id: "one" }, via: "shortlist", by: { id: "b" } },
    });
    // A shortlist pick can't "keep swiping"
    expect(s.keepSwiping(0)).toBe(false);
    expect(s.choose("one", { id: "b" })).toBe(false);
  });

  it("no match: fewer no's come before more yes's", () => {
    const s = withPeople(session(), "a", "b", "c", "d");
    s.addItems([item("liked", {}, 0.9), item("fine", {}, 0.1)]);
    const votes: Record<string, [PickVote, PickVote]> = {
      a: ["yes", "yes"],
      b: ["yes", "seen"],
      c: ["no", "seen"],
      d: ["no", "no"],
    };
    for (const who of Object.keys(votes)) {
      swipeAll(s, who, (id) => votes[who][id === "liked" ? 0 : 1]);
    }
    s.toShortlist();
    const snap = s.snapshot() as Extract<PickState, { status: "shortlist" }>;
    expect(snap.shortlist.map((x) => [x.card.id, x.yes, x.no])).toEqual([
      ["fine", 1, 1],
      ["liked", 2, 2],
    ]);
  });

  it("Watch later: never a match, neither yes nor no on the shortlist, catalog titles only", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([
      item("tt1"),
      item("tt2"),
      item("queue:abc", { source: "queue", type: null }, 0.5, null),
      item("watch:w1", { source: "watchlist", type: null }, 0.5, null),
      item("continue:h1", { source: "continue" }, 0.5, null),
      item("tt3", { source: "watchlist" }),
    ]);
    s.deal("a");
    s.deal("b");
    // Not on a room item or saved link: ignored, the card stays dealt
    for (const id of ["queue:abc", "watch:w1", "continue:h1"]) {
      expect(s.swipe("a", id, "later", 2)).toBe("ignored");
      expect(s.dealtCards("a").map((c) => c.id)).toContain(id);
    }
    // A title already on Watch later can be answered
    expect(s.swipe("a", "tt3", "later", 2)).toBe("ok");
    // Everyone saying later (or yes + later) isn't a match
    expect(s.swipe("a", "tt1", "later", 2)).toBe("ok");
    expect(s.swipe("b", "tt1", "later", 2)).toBe("ok");
    expect(s.swipe("a", "tt2", "yes", 2)).toBe("ok");
    expect(s.swipe("b", "tt2", "later", 2)).toBe("ok");
    expect(s.status).toBe("active");
    s.toShortlist();
    const snap = s.snapshot() as Extract<PickState, { status: "shortlist" }>;
    // tt1 had only later votes (no yes, no no): not on it; tt2 counts the one yes
    expect(snap.shortlist.map((x) => [x.card.id, x.yes, x.no])).toEqual([
      ["tt2", 1, 0],
    ]);
  });

  it("an empty shortlist when nobody voted", () => {
    const s = withPeople(session(), "a");
    s.addItems([item("tt1")]);
    s.toShortlist();
    expect(s.snapshot()).toMatchObject({ status: "shortlist", shortlist: [] });
  });

  it("keeps swiping after a match, without matching the same title again", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("tt1"), item("tt2")]);
    for (const p of ["a", "b"]) {
      s.deal(p);
      s.swipe(p, "tt1", "yes", 2);
    }
    expect(s.status).toBe("matched");
    expect(s.keepSwiping(0)).toBe(true);
    expect(s.keepSwiping(0)).toBe(false);
    expect(s.status).toBe("active");
    expect(s.checkAll(2)).toBe(false);
    s.swipe("a", "tt2", "yes", 2);
    expect(s.swipe("b", "tt2", "yes", 2)).toBe("match");
    expect(s.picked?.card.id).toBe("tt2");
    // The earlier match isn't on a later shortlist
    s.keepSwiping(0);
    s.toShortlist();
    expect(
      (s.snapshot() as Extract<PickState, { status: "shortlist" }>).shortlist,
    ).toEqual([]);
  });

  it("tracks people who went away", () => {
    const s = withPeople(session(), "a", "b");
    s.away("a", 5000);
    s.away("a", 9000); // keeps the first time
    s.away("nobody", 5000);
    expect(s.snapshot()).toMatchObject({
      participants: [
        { clientId: "a", away: true },
        { clientId: "b", away: false },
      ],
    });
    expect(s.expiredAway(5000 + PICK_LIMITS.awayGraceMs - 1)).toEqual([]);
    expect(s.expiredAway(5000 + PICK_LIMITS.awayGraceMs)).toEqual(["a"]);
    s.back("a");
    s.back("nobody");
    expect(s.expiredAway(1e12)).toEqual([]);
  });

  it("never puts anyone's votes in a broadcast", () => {
    const s = withPeople(session(), "a", "b");
    s.addItems([item("tt1"), item("tt2"), item("tt3")]);
    swipeAll(s, "a", (id) => (id === "tt2" ? "yes" : "no"));
    swipeAll(s, "b", (id) => (id === "tt3" ? "yes" : "seen"));
    const active = JSON.stringify(s.snapshot());
    for (const word of ["yes", "no", "seen", "votes", "tt1", "tt2", "tt3"]) {
      expect(active).not.toContain(`"${word}"`);
    }
    expect(s.snapshot()).toMatchObject({
      status: "active",
      participants: [
        { clientId: "a", swiped: 3, done: true, choosing: false },
        { clientId: "b", swiped: 3, done: true, choosing: false },
      ],
      poolSize: 3,
      loading: false,
      deadline: 1000 + PICK_LIMITS.timeLimitMs,
    });
    s.toShortlist();
    const shortlist = s.snapshot() as Extract<
      PickState,
      { status: "shortlist" }
    >;
    // Counts only: no clientIds next to titles
    expect(JSON.stringify(shortlist.shortlist)).not.toMatch(/"a"|"b"/);
    expect(Object.keys(shortlist.shortlist[0]).sort()).toEqual([
      "card",
      "no",
      "yes",
    ]);
  });
});

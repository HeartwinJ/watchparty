// Pick together's pure client helpers: stages, deck updates, gestures, keys and texts.
import { describe, expect, it } from "vitest";
import {
  applyDeck,
  canSaveForLater,
  cardFacts,
  countsText,
  describePickMatch,
  EMPTY_DECK,
  isParticipant,
  keyVote,
  pickStage,
  progressText,
  removeCard,
  seasonsText,
  swipeVote,
  swipingHeadline,
  timeLeft,
} from "./logic";
import { describeChatCommand } from "../player/formatChat";

const card = (over: Partial<PickCard> = {}): PickCard => ({
  id: "tt1",
  source: "catalog",
  type: "movie",
  movie: true,
  name: "Heat",
  year: 1995,
  poster: null,
  description: "Cops and robbers.",
  genres: ["Crime"],
  rating: 8.3,
  runtime: "170 min",
  note: null,
  ...over,
});

const person = (over: Partial<PickParticipant> = {}): PickParticipant => ({
  clientId: "me",
  swiped: 0,
  done: false,
  choosing: false,
  away: false,
  ...over,
});

const session = (participants: PickParticipant[]): PickState => ({
  status: "active",
  id: "s1",
  startedBy: { id: "a" },
  types: ["movie"],
  deadline: 0,
  participants,
  poolSize: 3,
  loading: false,
});

describe("pickStage", () => {
  it("follows this person through a session", () => {
    expect(pickStage({ status: "none" }, EMPTY_DECK, "me")).toBe("none");
    expect(
      pickStage(session([person({ clientId: "a" })]), EMPTY_DECK, "me"),
    ).toBe("invited");
    expect(
      pickStage(session([person({ choosing: true })]), EMPTY_DECK, "me"),
    ).toBe("setup");
    expect(pickStage(session([person()]), EMPTY_DECK, "me")).toBe("loading");
    const deck = { id: "s1", cards: [card()], done: false };
    expect(pickStage(session([person()]), deck, "me")).toBe("deck");
    expect(
      pickStage(session([person()]), { id: "s1", cards: [], done: true }, "me"),
    ).toBe("waiting");
    // Cards from an older session don't count
    expect(pickStage(session([person()]), { ...deck, id: "old" }, "me")).toBe(
      "loading",
    );
    const matched = {
      ...session([person()]),
      status: "matched",
    } as unknown as PickState;
    expect(pickStage(matched, EMPTY_DECK, "me")).toBe("matched");
  });

  it("knows who takes part", () => {
    expect(isParticipant({ status: "none" }, "me")).toBe(false);
    expect(isParticipant(session([person()]), "me")).toBe(true);
    expect(isParticipant(session([person({ clientId: "x" })]), "me")).toBe(
      false,
    );
  });
});

describe("deck updates", () => {
  it("appends new cards once, and starts over for a new session or a replace", () => {
    const a = card({ id: "a" });
    const b = card({ id: "b" });
    let deck = applyDeck(EMPTY_DECK, {
      id: "s1",
      cards: [a],
      replace: false,
      done: false,
    });
    deck = applyDeck(deck, {
      id: "s1",
      cards: [a, b],
      replace: false,
      done: true,
    });
    expect(deck).toEqual({ id: "s1", cards: [a, b], done: true });
    expect(
      applyDeck(deck, { id: "s1", cards: [b], replace: true, done: false })
        .cards,
    ).toEqual([b]);
    expect(
      applyDeck(deck, { id: "s2", cards: [], replace: false, done: false }),
    ).toEqual({ id: "s2", cards: [], done: false });
    expect(removeCard(deck, "a").cards).toEqual([b]);
  });
});

describe("gestures and keys", () => {
  it("turns a drag into a vote only when it went far enough", () => {
    expect(swipeVote(120, 0, 400)).toBe("yes");
    expect(swipeVote(-120, 10, 400)).toBe("no");
    expect(swipeVote(60, 0, 200)).toBe(null); // under 80 px
    expect(swipeVote(90, 0, 400)).toBe(null); // under a quarter of 400
    expect(swipeVote(10, 130, 400)).toBe("seen");
    expect(swipeVote(10, -200, 400)).toBe(null); // up does nothing without Watch later
    expect(swipeVote(0, 0, 400)).toBe(null);
  });

  it("swiping up saves for Watch later when the card allows it", () => {
    expect(swipeVote(10, -130, 400, true)).toBe("later");
    expect(swipeVote(0, -100, 400, true)).toBe(null); // under 110 px
    expect(swipeVote(-120, -100, 400, true)).toBe("no"); // more sideways than up
    expect(swipeVote(100, -150, 400, true)).toBe("later"); // more up than sideways
    expect(swipeVote(10, 130, 400, true)).toBe("seen");
  });

  it("only catalog titles not on Watch later yet can be saved from the deck", () => {
    const c = (source: PickCard["source"], type: PickCard["type"] = "movie") =>
      ({ source, type }) as PickCard;
    expect(canSaveForLater(c("catalog"))).toBe(true);
    expect(canSaveForLater(c("catalog", null))).toBe(false);
    expect(canSaveForLater(c("watchlist"))).toBe(false);
    expect(canSaveForLater(c("queue"))).toBe(false);
    expect(canSaveForLater(c("continue"))).toBe(false);
  });

  it("maps the arrow keys", () => {
    expect(keyVote("ArrowRight")).toBe("yes");
    expect(keyVote("ArrowLeft")).toBe("no");
    expect(keyVote("ArrowDown")).toBe("seen");
    expect(keyVote("ArrowUp")).toBe(null);
    expect(keyVote("ArrowUp", true)).toBe("later");
    expect(keyVote("ArrowDown", true)).toBe("seen");
  });
});

describe("texts", () => {
  it("describes a card", () => {
    expect(cardFacts(card())).toEqual(["1995", "Movie", "170 min", "★ 8.3"]);
    expect(
      cardFacts(
        card({ type: "anime", movie: true, year: null, runtime: null }),
      ),
    ).toEqual(["Anime film", "★ 8.3"]);
    expect(
      cardFacts(card({ type: "series", movie: false, rating: null })),
    ).toEqual(["1995", "Series"]);
    expect(cardFacts(card({ type: null, year: null, rating: null }))).toEqual([
      "170 min",
    ]);
  });

  it("counts seasons without specials", () => {
    expect(
      seasonsText([
        { season: 0, episodes: [1] },
        { season: 1, episodes: [1, 2] },
        { season: 2, episodes: [1] },
      ]),
    ).toBe("2 seasons · 3 episodes");
    expect(seasonsText([{ season: 1, episodes: [1] }])).toBe(
      "1 season · 1 episode",
    );
    expect(seasonsText([])).toBe(null);
  });

  it("shows progress, never votes", () => {
    expect(swipingHeadline(0)).toBe("Nobody swiping yet");
    expect(swipingHeadline(1)).toBe("1 person swiping");
    expect(swipingHeadline(3)).toBe("3 people swiping");
    expect(progressText(person({ away: true }))).toBe("Reconnecting…");
    expect(progressText(person({ choosing: true }))).toBe("Picking genres…");
    expect(progressText(person({ swiped: 1 }))).toBe("1 card");
    expect(progressText(person({ swiped: 4, done: true }))).toBe(
      "Done · 4 cards",
    );
    expect(progressText(person({ swiped: 1, done: true }))).toBe(
      "Done · 1 card",
    );
    expect(countsText({ card: card(), yes: 2, no: 1 })).toBe("2 yes · 1 no");
  });

  it("counts down", () => {
    expect(timeLeft(10 * 60_000, 0)).toBe("10:00");
    expect(timeLeft(61_500, 0)).toBe("1:02");
    expect(timeLeft(0, 5000)).toBe("0:00");
  });

  it("describes the chat lines", () => {
    expect(describeChatCommand("pickStart", "")).toBe("started Pick together");
    expect(
      describeChatCommand(
        "pickMatch",
        JSON.stringify({ title: "Heat", via: "match" }),
      ),
    ).toBe("It's a match: Heat");
    expect(
      describePickMatch(JSON.stringify({ title: "Heat", via: "shortlist" })),
    ).toBe("Picked together from the shortlist: Heat");
    expect(describePickMatch(JSON.stringify({ title: "" }))).toBe(undefined);
    expect(describePickMatch("null")).toBe(undefined);
    expect(describePickMatch("{")).toBe(undefined);
    expect(describePickMatch(undefined)).toBe(undefined);
  });
});

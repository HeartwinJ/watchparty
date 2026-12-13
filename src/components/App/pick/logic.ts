// Pick together: pure helpers for the dialog (which step this person is at, deck updates, swipe gestures, text).

/** The genre chips (mirrors PICK_GENRES in server/addons/discover.ts) */
export const PICK_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "Horror",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Thriller",
] as const;

export const PICK_TYPES: readonly PickContentType[] = [
  "movie",
  "series",
  "anime",
];

export const TYPE_LABEL: Record<PickContentType, string> = {
  movie: "Movies",
  series: "Series",
  anime: "Anime",
};

const TYPE_SINGULAR: Record<PickContentType, string> = {
  movie: "Movie",
  series: "Series",
  anime: "Anime",
};

export type PickDeckState = {
  id: string | null;
  cards: PickCard[];
  done: boolean;
};

export const EMPTY_DECK: PickDeckState = { id: null, cards: [], done: false };

/**
 * Where this person is: no session ("none"), invited to one, picking genres, waiting for cards ("loading"),
 * swiping ("deck"), through their deck ("waiting"), or the outcome.
 */
export type PickStage =
  | "none"
  | "invited"
  | "setup"
  | "loading"
  | "deck"
  | "waiting"
  | "shortlist"
  | "matched";

export function pickStage(
  state: PickState,
  deck: PickDeckState,
  clientId: string,
): PickStage {
  if (state.status === "none") {
    return "none";
  }
  if (state.status !== "active") {
    return state.status;
  }
  const me = state.participants.find((p) => p.clientId === clientId);
  if (!me) {
    return "invited";
  }
  if (me.choosing) {
    return "setup";
  }
  if (deck.id === state.id && deck.cards.length) {
    return "deck";
  }
  return deck.id === state.id && deck.done ? "waiting" : "loading";
}

export function isParticipant(state: PickState, clientId: string): boolean {
  return (
    state.status !== "none" &&
    state.participants.some((p) => p.clientId === clientId)
  );
}

/** A REC:pickDeck applied to what we hold (a new session or `replace` starts over; no duplicates) */
export function applyDeck(prev: PickDeckState, deck: PickDeck): PickDeckState {
  if (deck.replace || prev.id !== deck.id) {
    return { id: deck.id, cards: [...deck.cards], done: deck.done };
  }
  const have = new Set(prev.cards.map((c) => c.id));
  return {
    id: deck.id,
    cards: [...prev.cards, ...deck.cards.filter((c) => !have.has(c.id))],
    done: deck.done,
  };
}

/** The deck without a swiped card */
export function removeCard(prev: PickDeckState, id: string): PickDeckState {
  return { ...prev, cards: prev.cards.filter((c) => c.id !== id) };
}

/**
 * Whether a card can be saved for Watch later from the deck: catalog titles not on the list yet. The room's own
 * items (queue, Continue, saved links) and titles already on Watch later don't offer it.
 */
export function canSaveForLater(card: PickCard): boolean {
  return card.source === "catalog" && card.type !== null;
}

/**
 * A drag that went far enough: right = yes, left = no, down = seen it, up = Watch later (only with `later`).
 * `width` is the card's width; a sideways drag needs a quarter of it (at least 80 px), an up or down one 110 px and
 * more up/down than sideways.
 */
export function swipeVote(
  dx: number,
  dy: number,
  width: number,
  later = false,
): PickVote | null {
  const sideways = Math.max(80, width * 0.25);
  if (Math.abs(dx) >= sideways && Math.abs(dx) >= Math.abs(dy)) {
    return dx > 0 ? "yes" : "no";
  }
  if (dy >= 110 && dy > Math.abs(dx)) {
    return "seen";
  }
  if (later && dy <= -110 && -dy > Math.abs(dx)) {
    return "later";
  }
  return null;
}

/** ← no, → yes, ↓ seen it, ↑ Watch later (only with `later`) */
export function keyVote(key: string, later = false): PickVote | null {
  return key === "ArrowRight"
    ? "yes"
    : key === "ArrowLeft"
      ? "no"
      : key === "ArrowDown"
        ? "seen"
        : key === "ArrowUp" && later
          ? "later"
          : null;
}

/** "2019 · Movie · 120 min · ★ 7.8" pieces for a card */
export function cardFacts(card: PickCard): string[] {
  const facts: string[] = [];
  if (card.year) {
    facts.push(String(card.year));
  }
  if (card.type) {
    facts.push(
      card.type === "anime" && card.movie
        ? "Anime film"
        : TYPE_SINGULAR[card.type],
    );
  }
  if (card.runtime && card.movie) {
    facts.push(card.runtime);
  }
  if (card.rating !== null) {
    facts.push(`★ ${card.rating.toFixed(1)}`);
  }
  return facts;
}

/** "Seasons: 3 · 24 episodes" from the title's metadata ("more info") */
export function seasonsText(
  seasons: { season: number; episodes: unknown[] }[],
): string | null {
  const regular = seasons.filter((s) => s.season > 0);
  if (!regular.length) {
    return null;
  }
  const episodes = regular.reduce((n, s) => n + s.episodes.length, 0);
  return `${regular.length} season${regular.length === 1 ? "" : "s"} · ${episodes} episode${episodes === 1 ? "" : "s"}`;
}

/** "4 people swiping", "Just you so far" */
export function swipingHeadline(count: number): string {
  if (count <= 1) {
    return count ? "1 person swiping" : "Nobody swiping yet";
  }
  return `${count} people swiping`;
}

/** One person's progress, never their votes: "Picking genres…", "12 cards", "Done" */
export function progressText(p: PickParticipant): string {
  if (p.away) {
    return "Reconnecting…";
  }
  if (p.choosing) {
    return "Picking genres…";
  }
  if (p.done) {
    return `Done · ${p.swiped} card${p.swiped === 1 ? "" : "s"}`;
  }
  return `${p.swiped} card${p.swiped === 1 ? "" : "s"}`;
}

/** m:ss until the deadline (0:00 once it's passed) */
export function timeLeft(deadline: number, now: number): string {
  const s = Math.max(0, Math.ceil((deadline - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "2 yes · 1 no" */
export function countsText(item: PickShortlistItem): string {
  return `${item.yes} yes · ${item.no} no`;
}

/** The chat line for a pickMatch (msg: JSON {title, via}) */
export function describePickMatch(msg: string | undefined): string | undefined {
  try {
    const data = JSON.parse(msg ?? "") as { title?: unknown; via?: unknown };
    if (typeof data?.title !== "string" || !data.title) {
      return undefined;
    }
    return data.via === "shortlist"
      ? `Picked together from the shortlist: ${data.title}`
      : `It's a match: ${data.title}`;
  } catch {
    return undefined;
  }
}

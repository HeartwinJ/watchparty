/**
 * Pick together: people in a room swipe through private decks of titles until everyone says yes to the same one.
 * This module is pure (no sockets, timers or fetches): the session state machine, command parsing, deck ranking,
 * the no-match shortlist and the taste overlap. server/pickController.ts drives it for a Room.
 *
 * Privacy: nothing here that goes into a broadcast (`snapshot()`) says who voted what. Decks are per person.
 */

export const PICK_LIMITS = {
  /** Most titles in one session's pool */
  poolMax: 150,
  /** Cards dealt at a time */
  batch: 6,
  /** Deal more when a person holds fewer than this */
  lowWater: 3,
  /** The shortlist shows after this long at the latest */
  timeLimitMs: 10 * 60 * 1000,
  /** A disconnected person stays in the session this long */
  awayGraceMs: 20_000,
  /** Genres one person can pick */
  genresMax: 8,
  /** CMD:pick per socket per 10 s (swipes are quick) */
  commandsPer10s: 60,
  /** Shortlist length */
  shortlist: 3,
} as const;

export const PICK_TYPES: readonly PickContentType[] = [
  "movie",
  "series",
  "anime",
];
const VOTES: readonly PickVote[] = ["yes", "no", "seen", "later"];
const ID_RE = /^[A-Za-z0-9:_-]{1,64}$/;
const GENRE_MAX_LENGTH = 40;

export interface PoolItem {
  card: PickCard;
  /** 0–1, how high its source list ranked it (1 = top) */
  rank: number;
  /** The base addon id ("tt…", "kitsu:…") when known, for de-duplication and taste */
  catalogId: string | null;
}

/** A person's taste (server/taste.ts): genre weights −1…1 by lower-case genre, and titles to leave out */
export interface TasteProfile {
  genres: Record<string, number>;
  /** Base addon ids they finished or marked "seen it" */
  exclude: Set<string>;
}

interface Participant {
  clientId: string;
  /** Still picking genres */
  choosing: boolean;
  /** Lower-case; empty = anything */
  genres: string[];
  types: PickContentType[];
  votes: Map<string, PickVote>;
  /** Dealt, not swiped yet, in order */
  dealt: string[];
  taste: TasteProfile | null;
  awaySince: number | null;
}

// --- Commands ---

function parseTypes(raw: unknown): PickContentType[] | null {
  if (!Array.isArray(raw) || raw.length > PICK_TYPES.length) {
    return null;
  }
  // Known types, each once; returned in a fixed order
  const types = PICK_TYPES.filter((t) => raw.includes(t));
  return types.length && types.length === raw.length ? types : null;
}

function parseGenres(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > PICK_LIMITS.genresMax) {
    return null;
  }
  const out: string[] = [];
  for (const g of raw) {
    if (
      typeof g !== "string" ||
      !g.trim() ||
      g.length > GENRE_MAX_LENGTH ||
      /[\p{Cc}]/u.test(g)
    ) {
      return null;
    }
    out.push(g.trim());
  }
  return [...new Set(out)];
}

/** CMD:pick from an untrusted client, or null */
export function parsePickCommand(raw: unknown): PickCommand | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Record<string, unknown>;
  switch (r.action) {
    case "start": {
      const types = parseTypes(r.types);
      return types ? { action: "start", types } : null;
    }
    case "genres": {
      const genres = parseGenres(r.genres);
      const types = parseTypes(r.types);
      return genres && types ? { action: "genres", genres, types } : null;
    }
    case "swipe":
      return typeof r.id === "string" &&
        ID_RE.test(r.id) &&
        VOTES.includes(r.vote as PickVote)
        ? { action: "swipe", id: r.id, vote: r.vote as PickVote }
        : null;
    case "choose":
      return typeof r.id === "string" && ID_RE.test(r.id)
        ? { action: "choose", id: r.id }
        : null;
    case "join":
    case "leave":
    case "end":
    case "continue":
    case "play":
      return { action: r.action };
    default:
      return null;
  }
}

// --- Ranking (pure) ---

/** 0 ≤ x < 1, stable per (seed, id): each person's deck gets its own shuffle among similar scores */
export function jitter(seed: string, id: string): number {
  let h = 2166136261;
  const s = `${seed}|${id}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * A title from the catalogs (also when it's on someone's Watch later list): played by opening the source picker on
 * its streams. Everything else (the queue, history, Watch later links) the server hosts itself.
 */
export function isCatalogTitle(card: PickCard): boolean {
  return (
    card.type !== null &&
    (card.source === "catalog" ||
      (card.source === "watchlist" && !card.id.startsWith("watch:")))
  );
}

/** Lower-case genres of a card; anime counts as animation */
export function cardGenres(card: PickCard): string[] {
  const g = card.genres.map((x) => x.toLowerCase());
  return card.type === "anime" && !g.includes("animation")
    ? [...g, "animation"]
    : g;
}

/**
 * How much a person wants to see `item` next: their genre picks, their taste, where it came from (the room's own
 * queue, the participants' Watch later lists and history first), popularity and rating, how many of the others said yes to it (so the group converges), plus
 * a per-person shuffle. Higher first.
 */
export function scoreItem(
  person: {
    clientId: string;
    genres: string[];
    taste: TasteProfile | null;
  },
  item: PoolItem,
  othersYes: number,
  seed: string,
): number {
  const genres = cardGenres(item.card);
  let score = 0;
  if (person.genres.length && genres.length) {
    const matches = genres.filter((g) => person.genres.includes(g)).length;
    score += matches ? 3 + (matches - 1) : -4;
  }
  if (person.taste && genres.length) {
    const sum = genres.reduce((s, g) => s + (person.taste!.genres[g] ?? 0), 0);
    score += (sum / genres.length) * 3;
  }
  if (item.card.source === "queue" || item.card.source === "watchlist") {
    // The room's own picks: queued to play, or saved for later
    score += 3;
  } else if (item.card.source === "continue") {
    score += 2.5;
  }
  score += item.rank * 2;
  if (item.card.rating !== null) {
    score += Math.max(-1.5, Math.min(1.5, (item.card.rating - 6.5) * 0.4));
  }
  // Others' yeses move a title up, but only in batches dealt later and mixed with the shuffle: it comes up soon,
  // not always as the very next card, so its position doesn't tell anyone who liked it
  score += Math.min(othersYes, 3) * 2.5;
  score += jitter(seed + person.clientId, item.card.id) * 2;
  return score;
}

/**
 * Share of agreeing yes/no votes between every two people (seen it and Watch later don't count), or null below 3
 * shared votes
 */
export function tasteOverlap(votes: Map<string, PickVote>[]): number | null {
  let common = 0;
  let agree = 0;
  for (let i = 0; i < votes.length; i++) {
    for (let j = i + 1; j < votes.length; j++) {
      for (const [id, v] of votes[i]) {
        const w = votes[j].get(id);
        if (!w || !isYesNo(v) || !isYesNo(w)) {
          continue;
        }
        common++;
        if (v === w) {
          agree++;
        }
      }
    }
  }
  return common >= 3 ? Math.round((agree / common) * 100) : null;
}

const isYesNo = (v: PickVote) => v === "yes" || v === "no";

// --- The session ---

export type SwipeOutcome = "ignored" | "ok" | "match";

export class PickSession {
  readonly id: string;
  readonly startedBy: PlaybackActor;
  readonly types: PickContentType[];
  /** Renewed when people keep swiping after it passed */
  deadline: number;
  status: "active" | "shortlist" | "matched" = "active";
  /** Catalog fetches in flight */
  loading = 0;
  private pool = new Map<string, PoolItem>();
  private catalogIds = new Set<string>();
  private people = new Map<string, Participant>();
  private result: {
    id: string;
    via: "match" | "shortlist";
    by: PlaybackActor | null;
    play: PickPlay;
  } | null = null;
  private shortlistIds: { id: string; yes: number; no: number }[] = [];
  /** Titles that already matched (Keep swiping looks for another one) */
  private matched = new Set<string>();

  constructor(opts: {
    id: string;
    startedBy: PlaybackActor;
    types: PickContentType[];
    now: number;
  }) {
    this.id = opts.id;
    this.startedBy = opts.startedBy;
    this.types = opts.types;
    this.deadline = opts.now + PICK_LIMITS.timeLimitMs;
  }

  get participantCount() {
    return this.people.size;
  }

  has(clientId: string) {
    return this.people.has(clientId);
  }

  participantIds(): string[] {
    return [...this.people.keys()];
  }

  /** Joined but still picking genres */
  isChoosing(clientId: string): boolean {
    return this.people.get(clientId)?.choosing ?? false;
  }

  item(id: string): PoolItem | undefined {
    return this.pool.get(id);
  }

  /** Adds titles to the pool (skipping ones it has, by id or addon id), up to poolMax. Returns how many it added. */
  addItems(items: PoolItem[]): number {
    let added = 0;
    for (const item of items) {
      if (this.pool.size >= PICK_LIMITS.poolMax) {
        break;
      }
      if (
        this.pool.has(item.card.id) ||
        (item.catalogId && this.catalogIds.has(item.catalogId))
      ) {
        continue;
      }
      this.pool.set(item.card.id, item);
      if (item.catalogId) {
        this.catalogIds.add(item.catalogId);
      }
      added++;
    }
    return added;
  }

  /** Joins while swiping; true when they're new */
  join(clientId: string): boolean {
    if (this.status !== "active" || this.people.has(clientId)) {
      return false;
    }
    this.people.set(clientId, {
      clientId,
      choosing: true,
      genres: [],
      types: [...this.types],
      votes: new Map(),
      dealt: [],
      taste: null,
      awaySince: null,
    });
    return true;
  }

  /** Their genre picks (empty = anything) and types (limited to the session's): their deck can start */
  setGenres(
    clientId: string,
    genres: string[],
    types: PickContentType[],
  ): boolean {
    const p = this.people.get(clientId);
    if (!p || this.status !== "active") {
      return false;
    }
    const allowed = types.filter((t) => this.types.includes(t));
    p.types = allowed.length ? allowed : [...this.types];
    p.genres = genres.map((g) => g.toLowerCase());
    p.choosing = false;
    // A new choice re-ranks the cards they haven't seen yet
    p.dealt = [];
    return true;
  }

  genresOf(clientId: string) {
    const p = this.people.get(clientId);
    return p ? { genres: p.genres, types: p.types } : null;
  }

  setTaste(clientId: string, taste: TasteProfile) {
    const p = this.people.get(clientId);
    if (p) {
      p.taste = taste;
    }
  }

  /** Leaves (or was removed). Returns whether they were in it. Call checkAll() afterwards: the rest may agree now. */
  leave(clientId: string): boolean {
    return this.people.delete(clientId);
  }

  away(clientId: string, now: number) {
    const p = this.people.get(clientId);
    if (p && p.awaySince === null) {
      p.awaySince = now;
    }
  }

  back(clientId: string) {
    const p = this.people.get(clientId);
    if (p) {
      p.awaySince = null;
    }
  }

  /** People away longer than the grace period */
  expiredAway(now: number): string[] {
    return [...this.people.values()]
      .filter(
        (p) =>
          p.awaySince !== null && now - p.awaySince >= PICK_LIMITS.awayGraceMs,
      )
      .map((p) => p.clientId);
  }

  private othersYes(clientId: string, id: string) {
    let n = 0;
    for (const p of this.people.values()) {
      if (p.clientId !== clientId && p.votes.get(id) === "yes") {
        n++;
      }
    }
    return n;
  }

  /** Titles this person hasn't seen or been dealt yet and may get */
  private remaining(p: Participant): PoolItem[] {
    return [...this.pool.values()].filter(
      (item) =>
        !p.votes.has(item.card.id) &&
        !p.dealt.includes(item.card.id) &&
        !this.matched.has(item.card.id) &&
        (item.card.type === null || p.types.includes(item.card.type)) &&
        !(item.catalogId && p.taste?.exclude.has(item.catalogId)),
    );
  }

  /** The cards they hold but haven't swiped */
  dealtCards(clientId: string): PickCard[] {
    const p = this.people.get(clientId);
    return p ? p.dealt.map((id) => this.pool.get(id)!.card) : [];
  }

  /**
   * Deals the next batch when they're running low (best first for them), or nothing. The cards go only to them.
   */
  deal(clientId: string): PickCard[] {
    const p = this.people.get(clientId);
    if (
      !p ||
      p.choosing ||
      this.status !== "active" ||
      p.dealt.length >= PICK_LIMITS.lowWater
    ) {
      return [];
    }
    const next = this.remaining(p)
      .map((item) => ({
        item,
        score: scoreItem(
          p,
          item,
          this.othersYes(p.clientId, item.card.id),
          this.id,
        ),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, PICK_LIMITS.batch)
      .map((x) => x.item.card);
    p.dealt.push(...next.map((c) => c.id));
    return next;
  }

  /** Nothing left to deal to them and nothing more coming */
  isDone(clientId: string): boolean {
    const p = this.people.get(clientId);
    return Boolean(
      p &&
      !p.choosing &&
      !p.dealt.length &&
      !this.loading &&
      !this.remaining(p).length,
    );
  }

  allDone(): boolean {
    return (
      this.people.size > 0 &&
      [...this.people.keys()].every((id) => this.isDone(id))
    );
  }

  /**
   * A swipe on a dealt card. "match" when that made everyone in the session say yes to it (at least 2 people, or 1
   * when they're alone in the room). "later" is only for catalog titles (ignored on the room's own items).
   */
  swipe(
    clientId: string,
    id: string,
    vote: PickVote,
    roomSize: number,
  ): SwipeOutcome {
    const p = this.people.get(clientId);
    const index = p ? p.dealt.indexOf(id) : -1;
    if (
      !p ||
      this.status !== "active" ||
      index === -1 ||
      (vote === "later" && !isCatalogTitle(this.pool.get(id)!.card))
    ) {
      return "ignored";
    }
    p.dealt.splice(index, 1);
    p.votes.set(id, vote);
    return vote === "yes" && this.checkMatch(id, roomSize) ? "match" : "ok";
  }

  private everyoneSaidYes(id: string, roomSize: number) {
    if (
      this.matched.has(id) ||
      this.people.size === 0 ||
      (this.people.size < 2 && roomSize > 1)
    ) {
      return false;
    }
    return [...this.people.values()].every((p) => p.votes.get(id) === "yes");
  }

  private checkMatch(id: string, roomSize: number): boolean {
    if (!this.everyoneSaidYes(id, roomSize)) {
      return false;
    }
    this.setResult(id, "match", null);
    return true;
  }

  /** After someone left: is there a title everyone who's left said yes to? */
  checkAll(roomSize: number): boolean {
    if (this.status !== "active") {
      return false;
    }
    const id = [...this.pool.keys()].find((k) =>
      this.everyoneSaidYes(k, roomSize),
    );
    return id !== undefined && this.checkMatch(id, roomSize);
  }

  private setResult(
    id: string,
    via: "match" | "shortlist",
    by: PlaybackActor | null,
  ) {
    const card = this.pool.get(id)!.card;
    this.status = "matched";
    this.matched.add(id);
    this.result = {
      id,
      via,
      by,
      play: isCatalogTitle(card)
        ? { kind: "streams", meta: null, resolving: true }
        : { kind: "room" },
    };
  }

  /** The picked title (matched or chosen) */
  get picked(): PoolItem | null {
    return this.result ? this.pool.get(this.result.id)! : null;
  }

  /** Fills in how to play a picked catalog title once it's looked up */
  setPlay(id: string, play: PickPlay): boolean {
    if (this.status !== "matched" || this.result?.id !== id) {
      return false;
    }
    this.result.play = play;
    return true;
  }

  /**
   * No match: the top titles by fewest no's, then most yes's (ones somebody liked first). Counts only.
   */
  toShortlist() {
    if (this.status !== "active") {
      return;
    }
    const tally = [...this.pool.values()]
      .filter((item) => !this.matched.has(item.card.id))
      .map((item) => {
        let yes = 0;
        let no = 0;
        for (const p of this.people.values()) {
          const v = p.votes.get(item.card.id);
          yes += v === "yes" ? 1 : 0;
          no += v === "no" ? 1 : 0;
        }
        return { id: item.card.id, yes, no, rank: item.rank };
      })
      .filter((x) => x.yes + x.no > 0)
      .sort(
        (a, b) =>
          Number(b.yes > 0) - Number(a.yes > 0) ||
          a.no - b.no ||
          b.yes - a.yes ||
          b.rank - a.rank,
      );
    this.shortlistIds = tally
      .slice(0, PICK_LIMITS.shortlist)
      .map(({ id, yes, no }) => ({ id, yes, no }));
    this.status = "shortlist";
    for (const p of this.people.values()) {
      p.dealt = [];
    }
  }

  /** Someone picks from the shortlist */
  choose(id: string, by: PlaybackActor): boolean {
    if (
      this.status !== "shortlist" ||
      !this.shortlistIds.some((s) => s.id === id)
    ) {
      return false;
    }
    this.setResult(id, "shortlist", by);
    return true;
  }

  /** After a match: back to swiping for another title, with a fresh time limit when it ran out meanwhile */
  keepSwiping(now: number): boolean {
    if (this.status !== "matched" || this.result?.via !== "match") {
      return false;
    }
    this.status = "active";
    this.result = null;
    if (now >= this.deadline) {
      this.deadline = now + PICK_LIMITS.timeLimitMs;
    }
    return true;
  }

  private overlap() {
    return tasteOverlap([...this.people.values()].map((p) => p.votes));
  }

  /** REC:pick: status and progress, never anyone's votes */
  snapshot(): PickState {
    const info: PickSessionInfo = {
      id: this.id,
      startedBy: this.startedBy,
      types: this.types,
      deadline: this.deadline,
      participants: [...this.people.values()].map((p) => ({
        clientId: p.clientId,
        swiped: p.votes.size,
        done: this.status === "active" && this.isDone(p.clientId),
        choosing: p.choosing,
        away: p.awaySince !== null,
      })),
      poolSize: this.pool.size,
      loading: this.loading > 0,
    };
    if (this.status === "matched" && this.result) {
      return {
        status: "matched",
        ...info,
        result: {
          card: this.pool.get(this.result.id)!.card,
          via: this.result.via,
          play: this.result.play,
          by: this.result.by,
        },
        overlap: this.overlap(),
      };
    }
    if (this.status === "shortlist") {
      return {
        status: "shortlist",
        ...info,
        shortlist: this.shortlistIds.map((s) => ({
          card: this.pool.get(s.id)!.card,
          yes: s.yes,
          no: s.no,
        })),
        overlap: this.overlap(),
      };
    }
    return { status: "active", ...info };
  }
}

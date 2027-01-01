/**
 * Runs a room's Pick together session (pickTogether.ts): CMD:pick, building the shared pool (catalogs, the room's
 * queue, Watch later list and half-watched history), dealing each person's private deck (REC:pickDeck to them only), taste, the match
 * and how to play it. The Room provides the side effects (PickDeps). In memory only: a restart ends the session.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Catalog, Episode } from "./addons/catalog.ts";
import {
  PICK_GENRES,
  type Discover,
  type DiscoverItem,
  type DiscoverType,
} from "./addons/discover.ts";
import { createWindowLimiter } from "./callState.ts";
import { nowPlayingTitle } from "./nowPlaying.ts";
import {
  PICK_LIMITS,
  PickSession,
  isCatalogTitle,
  parsePickCommand,
  type PoolItem,
  type TasteProfile,
} from "./pickTogether.ts";
import type { TasteSwipe } from "./taste.ts";
import { furthestEpisode } from "./utils/seriesProgress.ts";
import {
  formatEpisodeCode,
  HISTORY_MIN_POSITION,
  safeUrlName,
  type HistoryEntry,
} from "./utils/history.ts";
import type { StoredWatchlistItem } from "./watchlist.ts";

/** Titles per catalog list when the session starts, and per genre a person picks */
const INITIAL_PER_TYPE = 20;
const PER_GENRE = 12;
/** The room's own half-watched titles in the pool */
const CONTINUE_MAX = 8;
/** A finished session (shortlist or match nobody acted on) ends this long after its deadline */
const STALE_AFTER_MS = 20 * 60 * 1000;

/** Who sent a command */
export interface PickActor {
  clientId: string;
  /** Signed-in account (taste), null for anonymous guests */
  userId: string | null;
  name?: string;
  /** errorMessage to that socket */
  reply: (message: string) => void;
}

export interface PickDeps {
  /** REC:pick to everyone in the room */
  broadcast: (state: PickState) => void;
  /** REC:pickDeck to that person's socket only */
  sendDeck: (clientId: string, deck: PickDeck) => void;
  chat: (line: ChatMessageBase) => void;
  /** People in the room (ghosts don't count) */
  roomSize: () => number;
  queue: () => PlaylistVideo[];
  /** This room's history, newest first (server-only: has URLs) */
  history: () => HistoryEntry[];
  /** An account's Watch later list (server-only: links have URLs) */
  watchlist: (userId: string) => StoredWatchlistItem[];
  /** Plays a queue item (and takes it out of the queue); false when it isn't there anymore */
  playQueueItem: (url: string, by: string) => boolean;
  /** Plays an account's Watch later link (and takes it off that list); false when it isn't there anymore */
  playWatchlistItem: (userId: string, id: string, by: string) => boolean;
  playHistoryItem: (entry: HistoryEntry, by: string) => void;
  /**
   * A "later" swipe: adds the catalog title to the swiper's own Watch later list, like CMD:watchlist add (validated
   * there; a duplicate does nothing, a full list tells them). Accounts only.
   */
  saveForLater: (
    clientId: string,
    userId: string,
    title: WatchlistTitleInput,
  ) => void;
  /**
   * These accounts' progress in a series, across every room they watched it in (utils/seriesProgress.ts). Optional:
   * without it only the room's history counts.
   */
  seriesProgress?: (
    userIds: string[],
    seriesId: string,
  ) => { meta: VideoMeta | null; finished: boolean; updatedAt: number }[];
  discover: () => Discover | null;
  catalog: () => Catalog | null;
  /** Accounts only */
  loadTaste: (userId: string) => Promise<TasteProfile>;
  recordSwipe: (userId: string, swipe: TasteSwipe) => void;
  log?: (message: string) => void;
  now?: () => number;
}

const hashUrl = (url: string) =>
  createHash("sha1").update(url).digest("hex").slice(0, 16);

export const baseOf = (meta: VideoMeta | null | undefined): string | null => {
  if (!meta || typeof meta.id !== "string") {
    return null;
  }
  const parts = meta.id.split(":");
  return parts[0] === "kitsu" ? parts.slice(0, 2).join(":") : parts[0];
};

const isShare = (url: string) =>
  url.startsWith("screenshare://") || url.startsWith("fileshare://");

/** A catalog title as a pool item; `index` of `count` in its list sets its popularity */
export function catalogPoolItem(
  item: DiscoverItem,
  index: number,
  count: number,
): PoolItem {
  return {
    card: {
      id: item.id,
      source: "catalog",
      type: item.type,
      movie: item.movie,
      name: item.name,
      year: item.year,
      poster: item.poster,
      description: item.description,
      genres: item.genres,
      rating: item.rating,
      runtime: item.runtime,
      note: null,
    },
    rank: count > 1 ? 1 - index / (count - 1) : 1,
    catalogId: item.id,
  };
}

/** The room's queue (minus shares) as pool items; ids are hashes, the URLs stay on the server */
export function queuePoolItems(queue: PlaylistVideo[]): PoolItem[] {
  return queue
    .filter((v) => typeof v?.url === "string" && v.url && !isShare(v.url))
    .map((v) => {
      const meta = v.meta ?? null;
      const code = meta ? formatEpisodeCode(meta) : "";
      const img =
        typeof v.img === "string" && /^https:\/\//.test(v.img) ? v.img : null;
      return {
        card: {
          id: "queue:" + hashUrl(v.url),
          source: "queue",
          type: meta?.type ?? null,
          movie: !meta || meta.episode == null,
          name:
            meta?.title ||
            nowPlayingTitle(v.url, null, v.name) ||
            safeUrlName(v.url),
          year: null,
          poster: meta?.poster ?? img,
          description: null,
          genres: [],
          rating: null,
          runtime:
            typeof v.duration === "number" && v.duration > 0
              ? `${Math.max(1, Math.round(v.duration / 60))} min`
              : null,
          note: code ? `In the queue · ${code}` : "In the queue",
        },
        rank: 0.5,
        catalogId: baseOf(meta),
      };
    });
}

/** This room's half-watched titles, one per show/film (the newest), as "Continue" pool items */
export function continuePoolItems(history: HistoryEntry[]): PoolItem[] {
  const groups = new Set<string>();
  const items: PoolItem[] = [];
  for (const e of history) {
    if (groups.has(e.group)) {
      continue;
    }
    groups.add(e.group);
    if (e.finished || e.position < HISTORY_MIN_POSITION || isShare(e.url)) {
      continue;
    }
    items.push({
      card: {
        id: `continue:${e.id}`,
        source: "continue",
        type: e.meta?.type ?? null,
        movie: !e.meta || e.meta.episode == null,
        name: e.title,
        year: null,
        poster: e.poster,
        description: null,
        genres: [],
        rating: null,
        runtime: null,
        note: e.subtitle ? `Continue · ${e.subtitle}` : "Continue watching",
      },
      rank: 0.5,
      catalogId: baseOf(e.meta),
    });
    if (items.length >= CONTINUE_MAX) {
      break;
    }
  }
  return items;
}

/**
 * An account's Watch later list as pool items: titles keep their addon id (they play like catalog titles), links get
 * an opaque "watch:…" id (the server hosts them, their URLs stay here)
 */
export function watchlistPoolItems(items: StoredWatchlistItem[]): PoolItem[] {
  return items.map((w) => ({
    card: {
      id: w.kind === "title" && w.catalogId ? w.catalogId : `watch:${w.id}`,
      source: "watchlist",
      type: w.kind === "title" ? w.type : null,
      movie: w.kind !== "title" || w.type === "movie",
      name: w.title,
      year: w.year,
      poster: w.poster,
      description: null,
      genres: [],
      rating: null,
      runtime: null,
      note: "On Watch later",
    },
    rank: 0.5,
    catalogId: w.kind === "title" ? w.catalogId : null,
  }));
}

/** The VideoMeta the source picker opens on for a catalog title (+ episode for a series) */
export function pickVideoMeta(
  card: Pick<PickCard, "id" | "type" | "name" | "poster">,
  episode: Episode | null,
  imdbId: string | null,
): VideoMeta {
  return {
    source: "aiostreams",
    type: card.type ?? "movie",
    id: episode?.id ?? card.id,
    imdbId: card.id.startsWith("tt") ? card.id : imdbId,
    season: episode ? episode.season : null,
    episode: episode ? episode.episode : null,
    title: card.name,
    episodeTitle: episode?.title ?? null,
    poster: card.poster,
    bingeGroup: null,
  };
}

/**
 * Where a series starts for the room: the episode it's in the middle of, the one after the last it finished, else
 * the first episode (S1E1, specials last). Null without a catalog or when the title has no episodes.
 */
export async function seriesStartMeta(
  card: Pick<PickCard, "id" | "type" | "name" | "poster">,
  catalog: Catalog | null,
  watchedList: {
    meta: VideoMeta | null;
    updatedAt: number;
    finished: boolean;
  }[],
): Promise<VideoMeta | null> {
  if (!catalog || !card.type) {
    return null;
  }
  const watched = furthestEpisode(watchedList);
  if (watched?.meta) {
    if (!watched.finished) {
      return { ...watched.meta, bingeGroup: null };
    }
    const next = await catalog.nextEpisode(card.type, watched.meta.id);
    if (next) {
      return pickVideoMeta(card, next, watched.meta.imdbId);
    }
  }
  const meta = await catalog.meta(card.type, card.id);
  const first =
    meta.seasons.find((x) => x.season > 0 && x.episodes.length) ??
    meta.seasons.find((x) => x.episodes.length);
  return first ? pickVideoMeta(card, first.episodes[0], meta.imdbId) : null;
}

const canonicalGenre = (g: string) =>
  PICK_GENRES.find((x) => x.toLowerCase() === g.toLowerCase());

export class PickController {
  private session: PickSession | null = null;
  private deps: PickDeps;
  private limiter = createWindowLimiter(PICK_LIMITS.commandsPer10s, 10_000);
  /** Catalog lists already fetched for this session ("movie:Comedy") */
  private fetched = new Set<string>();
  /** Card id → the queue URL / history entry / Watch later link (never sent to clients) */
  private roomItems = new Map<
    string,
    {
      url: string;
      entry?: HistoryEntry;
      watchlist?: { userId: string; id: string };
    }
  >();
  /** clientId → account of the people who started or joined the session (series progress); guests aren't in it */
  private accounts = new Map<string, string>();
  private lastEnded: PickState = { status: "none" };

  constructor(deps: PickDeps) {
    this.deps = deps;
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  snapshot(): PickState {
    return this.session ? this.session.snapshot() : { status: "none" };
  }

  private broadcast() {
    this.deps.broadcast(
      this.session ? this.session.snapshot() : this.lastEnded,
    );
  }

  /** CMD:pick from a (non-ghost) socket */
  command(actor: PickActor, raw: unknown) {
    const cmd = parsePickCommand(raw);
    if (!cmd || !this.limiter.allow(actor.clientId, this.now())) {
      return;
    }
    const s = this.session;
    if (cmd.action === "start") {
      if (s) {
        actor.reply("Pick together is already running in this room.");
        return;
      }
      this.start(actor, cmd.types);
      return;
    }
    if (!s) {
      return;
    }
    const roomSize = this.deps.roomSize();
    switch (cmd.action) {
      case "join":
        if (s.join(actor.clientId)) {
          this.loadTaste(s, actor);
          this.broadcast();
        }
        return;
      case "genres": {
        const genres = cmd.genres
          .map(canonicalGenre)
          .filter((g): g is (typeof PICK_GENRES)[number] => Boolean(g));
        if (!s.setGenres(actor.clientId, genres, cmd.types)) {
          return;
        }
        const picked = s.genresOf(actor.clientId)!;
        for (const genre of genres) {
          for (const type of picked.types) {
            void this.fetchInto(s, type, genre, PER_GENRE);
          }
        }
        this.sendDeck(actor.clientId, true);
        this.afterProgress();
        return;
      }
      case "swipe": {
        if (cmd.vote === "later" && !actor.userId) {
          // Guests have no Watch later list: the card stays
          return;
        }
        const item = s.item(cmd.id);
        const outcome = s.swipe(actor.clientId, cmd.id, cmd.vote, roomSize);
        if (outcome === "ignored") {
          return;
        }
        if (
          cmd.vote === "later" &&
          actor.userId &&
          item?.catalogId &&
          item.card.type
        ) {
          // Only catalog titles get here (the session ignores "later" on anything else): no URL involved
          try {
            this.deps.saveForLater(actor.clientId, actor.userId, {
              type: item.card.type,
              catalogId: item.catalogId,
              title: item.card.name,
              year: item.card.year,
              poster: item.card.poster,
            });
          } catch (e) {
            this.deps.log?.(
              `[pick] saving for later failed: ${(e as Error)?.name}`,
            );
          }
        }
        if (actor.userId && item?.catalogId && item.card.type) {
          try {
            this.deps.recordSwipe(actor.userId, {
              itemId: item.catalogId,
              type: item.card.type,
              vote: cmd.vote,
              genres: item.card.genres,
            });
          } catch (e) {
            this.deps.log?.(
              `[pick] saving a swipe failed: ${(e as Error)?.name}`,
            );
          }
        }
        if (outcome === "match") {
          this.picked();
          return;
        }
        this.sendDeck(actor.clientId, false);
        this.afterProgress();
        return;
      }
      case "leave":
        this.removePerson(actor.clientId);
        return;
      case "end":
        this.end("ended", { id: actor.clientId, name: actor.name });
        return;
      case "choose":
        if (s.choose(cmd.id, { id: actor.clientId, name: actor.name })) {
          this.picked();
        }
        return;
      case "continue":
        if (s.keepSwiping(this.now())) {
          this.dealAll();
          this.afterProgress();
        }
        return;
      case "play":
        this.play(actor);
        return;
    }
  }

  private start(actor: PickActor, types: PickContentType[]) {
    const s = new PickSession({
      id: randomUUID(),
      startedBy: { id: actor.clientId, name: actor.name },
      types,
      now: this.now(),
    });
    this.session = s;
    this.fetched.clear();
    this.roomItems.clear();
    this.accounts.clear();
    const queue = queuePoolItems(this.deps.queue());
    this.deps.queue().forEach((v) => {
      if (v?.url) {
        this.roomItems.set("queue:" + hashUrl(v.url), { url: v.url });
      }
    });
    const history = this.deps.history();
    const cont = continuePoolItems(history);
    for (const item of cont) {
      const entry = history.find((e) => `continue:${e.id}` === item.card.id)!;
      this.roomItems.set(item.card.id, { url: entry.url, entry });
    }
    s.addItems([...queue, ...cont]);
    s.join(actor.clientId);
    this.loadTaste(s, actor);
    for (const type of types) {
      void this.fetchInto(s, type, null, INITIAL_PER_TYPE);
    }
    this.deps.chat({ id: actor.clientId, cmd: "pickStart", msg: "" });
    this.broadcast();
  }

  /** For an account that starts or joins: its taste, and its Watch later list in the pool */
  private loadTaste(s: PickSession, actor: PickActor) {
    if (!actor.userId) {
      return;
    }
    this.accounts.set(actor.clientId, actor.userId);
    this.addSaved(s, actor.userId);
    this.deps.loadTaste(actor.userId).then(
      (taste) => {
        if (this.session === s) {
          s.setTaste(actor.clientId, taste);
        }
      },
      (e) => this.deps.log?.(`[pick] taste failed: ${(e as Error)?.name}`),
    );
  }

  /** An account's Watch later items join the pool (links keep their URL here, server-side) */
  private addSaved(s: PickSession, userId: string) {
    let saved: StoredWatchlistItem[];
    try {
      saved = this.deps.watchlist(userId);
    } catch (e) {
      this.deps.log?.(`[pick] Watch later failed: ${(e as Error)?.name}`);
      return;
    }
    saved.forEach((w) => {
      if (w.url && !this.roomItems.has(`watch:${w.id}`)) {
        this.roomItems.set(`watch:${w.id}`, {
          url: w.url,
          watchlist: { userId, id: w.id },
        });
      }
    });
    if (s.addItems(watchlistPoolItems(saved)) && s.status === "active") {
      this.dealAll();
    }
  }

  /** Adds up to `take` titles of a catalog list to the pool (once per list per session), then deals */
  private async fetchInto(
    s: PickSession,
    type: DiscoverType,
    genre: string | null,
    take: number,
  ) {
    const discover = this.deps.discover();
    const key = `${type}:${genre ?? ""}`;
    if (!discover || this.fetched.has(key)) {
      return;
    }
    this.fetched.add(key);
    s.loading++;
    try {
      const items = (await discover.list(type, genre)).slice(0, take);
      if (this.session === s) {
        s.addItems(items.map((it, i) => catalogPoolItem(it, i, items.length)));
      }
    } catch (e) {
      this.deps.log?.(`[pick] catalog failed: ${(e as Error)?.message}`);
    } finally {
      s.loading--;
    }
    if (this.session === s && s.status === "active") {
      this.dealAll();
      this.afterProgress();
    }
  }

  /** Deals more to everyone running low */
  private dealAll() {
    const s = this.session!;
    for (const clientId of s.participantIds()) {
      if (!s.isChoosing(clientId)) {
        this.sendDeck(clientId, false);
      }
    }
  }

  /** Sends their next cards (all they hold with `replace`), or that they're done */
  private sendDeck(clientId: string, replace: boolean) {
    const s = this.session!;
    const dealt = s.deal(clientId);
    const cards = replace ? s.dealtCards(clientId) : dealt;
    if (!replace && !cards.length && !s.isDone(clientId)) {
      return;
    }
    this.deps.sendDeck(clientId, {
      id: s.id,
      cards,
      replace,
      done: s.isDone(clientId),
    });
  }

  /** After swipes, joins, leaves or a bigger pool: shortlist once everyone is through, and the new progress */
  private afterProgress() {
    const s = this.session!;
    if (s.status === "active" && s.allDone()) {
      s.toShortlist();
    }
    this.broadcast();
  }

  /** A match or a shortlist choice: announce it and look up how to play it */
  private picked() {
    const s = this.session!;
    const item = s.picked!;
    const result = s.snapshot() as Extract<PickState, { status: "matched" }>;
    this.deps.chat({
      id: "",
      cmd: "pickMatch",
      msg: JSON.stringify({ title: item.card.name, via: result.result.via }),
    });
    this.broadcast();
    if (isCatalogTitle(item.card)) {
      void this.resolvePlay(s, item);
    }
  }

  /**
   * Movies play as they are; a series starts at the next unwatched episode, else S1E1. "Watched" is the union of the
   * room's history and the series progress of the accounts in the session: the furthest episode in it (still
   * unfinished: that episode again; finished: the one after it).
   */
  private async resolvePlay(s: PickSession, item: PoolItem) {
    const card = item.card;
    let meta: VideoMeta | null = null;
    if (card.movie) {
      meta = pickVideoMeta(card, null, null);
    } else {
      meta = await this.seriesStart(card).catch((e) => {
        this.deps.log?.(`[pick] episode lookup failed: ${(e as Error)?.name}`);
        return null;
      });
    }
    if (
      this.session === s &&
      s.setPlay(card.id, { kind: "streams", meta, resolving: false })
    ) {
      this.broadcast();
    }
  }

  private seriesStart(card: PickCard): Promise<VideoMeta | null> {
    const s = this.session;
    const userIds = s
      ? s
          .participantIds()
          .map((id) => this.accounts.get(id))
          .filter((id): id is string => Boolean(id))
      : [];
    return seriesStartMeta(card, this.deps.catalog(), [
      ...this.deps
        .history()
        .filter((e) => e.meta && baseOf(e.meta) === card.id),
      // Progress is keyed like history's groups; seriesProgressOf also finds a Kitsu season's under the IMDb id
      ...(userIds.length
        ? (this.deps.seriesProgress?.(userIds, "meta:" + card.id) ?? [])
        : []),
    ]);
  }

  /** "Play now" for a picked queue/history item or Watch later link: the server hosts it (the client never had its URL) */
  private play(actor: PickActor) {
    const s = this.session!;
    const item = s.status === "matched" ? s.picked : null;
    const room = item ? this.roomItems.get(item.card.id) : undefined;
    if (!room) {
      return;
    }
    if (room.entry) {
      this.deps.playHistoryItem(room.entry, actor.clientId);
    } else if (room.watchlist) {
      if (
        !this.deps.playWatchlistItem(
          room.watchlist.userId,
          room.watchlist.id,
          actor.clientId,
        )
      ) {
        actor.reply("That video isn't on the Watch later list anymore.");
      }
    } else if (!this.deps.playQueueItem(room.url, actor.clientId)) {
      actor.reply("That video isn't in the queue anymore.");
    }
  }

  private removePerson(clientId: string) {
    const s = this.session!;
    if (!s.leave(clientId)) {
      return;
    }
    if (!s.participantCount) {
      this.end("empty", null);
      return;
    }
    if (s.checkAll(this.deps.roomSize())) {
      this.picked();
      return;
    }
    this.afterProgress();
  }

  private end(reason: "ended" | "empty" | "played", by: PlaybackActor | null) {
    if (!this.session) {
      return;
    }
    this.session = null;
    this.roomItems.clear();
    this.lastEnded = { status: "none", ended: reason, by };
    this.broadcast();
  }

  /** A socket of this person connected: back from away, and their cards again */
  connected(clientId: string) {
    const s = this.session;
    if (s?.has(clientId)) {
      s.back(clientId);
      if (s.status === "active" && !s.isChoosing(clientId)) {
        this.sendDeck(clientId, true);
      }
      this.broadcast();
    }
  }

  /** Their socket left: kept for a grace period (a reload or a network blip) */
  disconnected(clientId: string) {
    const s = this.session;
    if (s?.has(clientId)) {
      s.away(clientId, this.now());
      this.broadcast();
    }
  }

  /** From the room's 1 s timer: drop people who didn't come back, the time limit, stale sessions */
  tick() {
    const s = this.session;
    if (!s) {
      return;
    }
    const now = this.now();
    for (const clientId of s.expiredAway(now)) {
      if (this.session !== s) {
        return;
      }
      this.removePerson(clientId);
    }
    if (this.session !== s) {
      return;
    }
    if (s.status === "active" && now >= s.deadline) {
      s.toShortlist();
      this.broadcast();
    } else if (now >= s.deadline + STALE_AFTER_MS) {
      this.end("ended", null);
    }
  }

  /** The room's video changed: a picked title is being watched now, so the session is over */
  hostChanged() {
    if (this.session?.status === "matched") {
      this.end("played", null);
    }
  }
}

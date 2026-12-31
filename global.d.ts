declare module "srt-webvtt";

type StringDict = Record<string, string>;
type NumberDict = Record<string, number>;
type PCDict = Record<string, RTCPeerConnection>;

interface User {
  id: string;
  isScreenShare?: boolean;
  /** Signed in with an account (only accounts can become the host) */
  isAccount?: boolean;
  /** Signed in as the room's host */
  isHost?: boolean;
}

/** REC:roomHost (per socket, on connect and after a host transfer) */
interface RoomHostInfo {
  /** This socket is signed in as the room's host */
  isHost: boolean;
  /** This socket may use the room controls (the host, or the platform owner) */
  canControl: boolean;
}

/** GET /session's user: the signed-in account (in open mode, a synthetic platform owner) */
interface SessionUser {
  id: string;
  username: string;
  platformOwner: boolean;
}

interface Reaction {
  user: string;
  value: string;
  msgId: string;
  msgTimestamp: string;
}

type ChatPayload = {
  msg: string;
  replyToId?: string;
  replyToTimestamp?: string;
};

interface ChatMessageBase {
  id: string;
  cmd?: string;
  msg?: string;
  system?: boolean;
  replyToId?: string;
  replyToTimestamp?: string;
  replyToUserId?: string;
  replyToMsg?: string;
}

interface ChatMessage extends ChatMessageBase {
  timestamp: string;
  videoTS?: number;
  reactions?: { [value: string]: string[] };
}

interface Settings {
  disableChatSound?: boolean;
}

interface PlaylistVideo {
  url: string;
  name: string;
  img?: string;
  channel?: string;
  duration: number;
  type: string;
  /** Set for AIOStreams items added from the source picker; restored as the room's videoMeta when played */
  meta?: VideoMeta;
}

/**
 * One entry of an account's Watch later list (REC:watchlist, GET /watchlist; server/watchlist.ts). Never carries a
 * URL: a link's URL stays on the server, and catalog titles have none (the source picker finds their streams).
 */
interface WatchlistItem {
  /** Opaque, unique */
  id: string;
  /** A Cinemeta/Kitsu title, a YouTube video or another link */
  kind: "title" | "youtube" | "link";
  /** Titles only (null for links) */
  type: "movie" | "series" | "anime" | null;
  /** Titles only: the base addon id ("tt0111161", "kitsu:11") */
  catalogId: string | null;
  title: string;
  year: number | null;
  poster: string | null;
  /** ms since epoch */
  addedAt: number;
}

/** A catalog title to put on the Watch later list (CMD:watchlist {action: "add"}) */
interface WatchlistTitleInput {
  type: "movie" | "series" | "anime";
  catalogId: string;
  title: string;
  year?: number | null;
  poster?: string | null;
}

/** CMD:watchlist (mirrors parseWatchlistCommand in server/watchlist.ts) */
type WatchlistCommand =
  | { action: "add"; item: WatchlistTitleInput }
  | { action: "addLink"; url: string; name?: string }
  | { action: "remove"; id: string }
  | { action: "move"; id: string; toIndex: number }
  /** Links: play it now for the room (it leaves the list) */
  | { action: "play"; id: string }
  /** Links: move it to the end of the queue */
  | { action: "queue"; id: string }
  /** Titles: where to start (REC:watchlistOpen to this socket): the movie, or the next unwatched episode */
  | { action: "open"; id: string }
  /** The list again (REC:watchlist to this socket), e.g. after it changed in another tab or on Home */
  | { action: "list" };

/** POST /watchlist/:id/open: where Home opened a saved item. A title opens its streams there (`open: true`). */
interface WatchlistOpenRoom {
  roomId: string;
  /** A title: open the source picker on it in the room (a link already plays there) */
  open: boolean;
}

/** REC:watchlistOpen: the answer to CMD:watchlist {action: "open"}; meta null = unknown, open the title instead */
interface WatchlistOpen {
  id: string;
  meta: VideoMeta | null;
}

interface SearchResult extends PlaylistVideo {
  type: "youtube" | "file";
  url: string;
  name: string;
  duration: number;
}

interface HostState {
  video: string;
  videoTS: number;
  subtitle: string;
  paused: boolean;
  playbackRate: number;
  loop: boolean;
  /** Room-wide subtitle offset in seconds (positive = later). Missing from older servers. */
  subtitleOffset?: number;
  /** Room-wide subtitle time scale (frame-rate drift), shown = original × scale + offset; 1 when absent */
  subtitleScale?: number;
}

/** Who sent a room-wide playback change (REC:play / REC:pause / REC:subtitleOffset) */
interface PlaybackActor {
  id: string;
  name?: string;
}

/** REC:roomDeleted: the host deleted the room (`by` is null for Home's delete button and the inactivity sweep) */
interface RoomDeletedInfo {
  by: PlaybackActor | null;
}

/**
 * What the room's current video is, when it came from the AIOStreams picker (CMD:videoMeta / REC:videoMeta).
 * Cleared whenever a different video is hosted. Used for "Pick another", next episode, history and subtitles.
 */
interface VideoMeta {
  source: "aiostreams";
  type: "movie" | "series" | "anime";
  /** Addon id the stream was resolved with: "tt0111161", "tt0903747:2:4" or "kitsu:11:5" */
  id: string;
  imdbId: string | null;
  season: number | null;
  episode: number | null;
  /** Movie or show name */
  title: string;
  episodeTitle: string | null;
  poster: string | null;
  bingeGroup: string | null;
}

/** REC:playbackIssue: a viewer's browser can't play the room's video */
interface PlaybackIssue {
  userId: string;
  name: string;
  reason: string;
}

/** Room-wide settings (CMD:roomSettings patch / REC:roomSettings full object). Defaults in server/roomSettings.ts. */
interface RoomSettings {
  /** "" = use the generated room name */
  title: string;
  readyCheck: boolean;
  /**
   * Seconds before the end to show the next-episode card when the episode has no credits timestamps, 5–300 (with
   * them, it shows when the credits start, see server/nextEpisodeWindow.ts)
   */
  nextEpisodeOffset: number;
  /** Align newly loaded subtitles to the audio once (one viewer computes it, see server/subtitleAutoSync.ts) */
  autoSyncSubtitles: boolean;
  /**
   * Skip intro: intros of catalog episodes with community timestamps (server/episodeSegments.ts) are skipped for
   * everyone automatically; off = a "Skip intro" button appears instead
   */
  skipIntro: boolean;
  /**
   * While skipIntro is on, a video the room switches to from the beginning starts this many seconds in when it has no
   * timestamps, 0–600 (0 = none; undone when timestamps arrive), see server/introSkip.ts
   */
  skipIntroFallback: number;
  /** SponsorBlock: the segment categories YouTube videos skip for everyone ([] = off), see server/sponsorBlock.ts */
  sponsorBlock: SponsorCategory[];
  /** Browser notifications and the tab title's unread count while the tab is hidden (each person still opts in on
   * their own device); off by default */
  notifications: boolean;
}

/** SponsorBlock's categories with the "skip" action */
type SponsorCategory =
  | "sponsor"
  | "selfpromo"
  | "interaction"
  | "intro"
  | "outro"
  | "preview"
  | "hook"
  | "filler"
  | "music_offtopic";

/** One SponsorBlock segment of a YouTube video (seconds) */
interface SponsorSegment {
  uuid: string;
  category: SponsorCategory;
  start: number;
  end: number;
}

/**
 * REC:sponsorSegments: the current YouTube video's SponsorBlock segments (every category; clients skip the ones in
 * roomSettings.sponsorBlock) and the ones someone chose to watch. null = none (or not a YouTube video).
 */
interface SponsorSegmentsInfo {
  video: string;
  segments: SponsorSegment[];
  unskipped: string[];
}

/** REC:sponsorSkip: the room just skipped this segment (the "Skipped sponsor · Undo" notice); null hides it */
interface SponsorSkipInfo {
  uuid: string;
  category: SponsorCategory;
  start: number;
  end: number;
}

/** What part of an episode a segment is (server/episodeSegments.ts) */
type EpisodeSegmentKind = "intro" | "recap" | "credits";

/** One intro/recap/credits segment of a catalog video (seconds; id is stable per provider, e.g. "introdb:intro") */
interface EpisodeSegment {
  id: string;
  kind: EpisodeSegmentKind;
  start: number;
  end: number;
}

/**
 * REC:episodeSegments: the current catalog video's intro/recap/credits segments (IntroDB, TheIntroDB, AniSkip) and
 * the ones someone chose to watch. null = none (or no VideoMeta).
 */
interface EpisodeSegmentsInfo {
  video: string;
  segments: EpisodeSegment[];
  unskipped: string[];
}

/** REC:episodeSkip: the room just skipped this segment (the "Skipped intro · Undo" notice); null hides it */
interface EpisodeSkipInfo {
  id: string;
  kind: EpisodeSegmentKind;
  start: number;
  end: number;
  /** Someone pressed the Skip intro/recap button (rather than the room skipping it on its own) */
  manual: boolean;
}

/** REC:introSkip: the new video started `seconds` in (skip intro); null hides the notice (undone, seeked, live) */
interface IntroSkipInfo {
  seconds: number;
}

/**
 * REC:ghost, sent only to a ghost's own socket on connect (GHOST_SPECTATE, see server/ghost.ts): this socket is an
 * invisible, read-only spectator. Visible sockets never get it.
 */
interface GhostInfo {
  active: boolean;
}

/** A room in Home's lists for a signed-in account (GET /rooms/mine, server/utils/accountRooms.ts) */
interface AccountRoom {
  /** Without the leading slash */
  roomId: string;
  /** The room settings title ("" = show the generated name) */
  title: string;
  /** ms since epoch: the last time people were in it */
  lastUpdateTime: number;
  createdAt: number;
  /** Visible people in it right now (never ghosts) */
  peopleNow: number;
  /** A readable title of the current video (never a URL), null when nothing is playing */
  nowPlaying: string | null;
  passwordEnabled: boolean;
  /** The room's notifications setting (Home notifies its host when someone joins while it's in the background) */
  notifications: boolean;
  /** When the room plans to watch (null = not scheduled or over) */
  schedule: RoomSchedule | null;
  /** A readable title of what played last when nothing is playing now (never a URL), else null */
  lastPlayed: string | null;
  /** The poster of what's playing, or of what played last */
  poster: string | null;
  /** The catalog title of what's playing or played last (Home fetches its background art), null for links */
  art: { type: "movie" | "series" | "anime"; id: string } | null;
  /** Display names of the people in it right now, at most 5 (never ghosts) */
  people: string[];
  /** The host's username for a room someone else hosts (Home's "Hosted by X"), else null */
  hostName: string | null;
}

/**
 * A scheduled watch session (CMD:schedule / REC:schedule, server/schedule.ts). `at` is absolute (ms since the
 * epoch); clients show it in their own timezone. Cleared 6 h after it starts.
 */
interface RoomSchedule {
  at: number;
  /** ≤ 80 characters, e.g. "Movie night" */
  note?: string;
}

/** GET /rooms/:roomId/info (public: the join screen) */
interface RoomPublicInfo {
  title: string;
  passwordRequired: boolean;
  schedule: RoomSchedule | null;
}

/** GET /rooms/mine */
interface MyRooms {
  /** Rooms the account hosts, most active first (at most 100) */
  hosted: AccountRoom[];
  /** How many rooms the account hosts in all (what the room limit counts) */
  hostedTotal: number;
  /** Rooms it joined recently without hosting them, newest first */
  joined: AccountRoom[];
  /** MAX_ROOMS_PER_USER for this account, null = no limit (the platform owner, or 0) */
  limit: number | null;
}

/** One entry of a room's History tab (REC:history, server/room/history.ts). Never carries the video URL. */
interface RoomHistoryItem {
  /** Use it in CMD:historyPlay / historyQueue / historyRemove (the server resolves the URL) */
  id: number;
  kind: "aiostreams" | "youtube" | "url";
  title: string;
  /** "S02E04 · Episode title", "E05" or null */
  subtitle: string | null;
  poster: string | null;
  /** Seconds */
  position: number;
  /** Seconds, null when no viewer reported it */
  duration: number | null;
  /** ms since epoch */
  updatedAt: number;
  finished: boolean;
  /** Same title (a series' episodes share one) */
  group: string;
}

/** REC:history: the room's watch history, newest first (at most 50) */
interface RoomHistoryInfo {
  items: RoomHistoryItem[];
}

/**
 * An account's progress in one series, across every room it watched in (GET /history/series,
 * server/utils/seriesProgress.ts). Only that account ever sees it; never carries a URL.
 */
interface SeriesProgressItem {
  /** "meta:tt0903747" / "meta:kitsu:11" (= a history item's `group`) */
  seriesId: string;
  title: string;
  poster: string | null;
  /** The episode it last watched */
  season: number | null;
  episode: number;
  episodeTitle: string | null;
  /** Seconds */
  position: number;
  duration: number | null;
  finished: boolean;
  /** ms since epoch */
  updatedAt: number;
  /** The episode after it when it's finished and the catalog knows one; null otherwise */
  next: { season: number | null; episode: number; title: string | null } | null;
}

/**
 * CMD:subtitleSync (room auto-sync, see server/subtitleAutoSync.ts). `key` names the subtitle (e.g. "room:<url>").
 * claim: "I can compute it"; result: what it found (offset null = no confident match); failed: couldn't compute.
 */
type SubtitleSyncCommand =
  | { action: "claim"; video: string; key: string }
  | {
      action: "result";
      video: string;
      key: string;
      offset: number | null;
      /** Time scale for frame-rate drift (0.9–1.1): shown = original × scale + offset; default 1 */
      scale?: number;
      confidence?: number;
    }
  | { action: "failed"; video: string; key: string };

/**
 * REC:subtitleSync: `running` (to everyone: `by` is computing it), `done` (to everyone; `offset` was applied room-wide,
 * or null = no confident match), `released` (to everyone: the computing viewer failed or left, someone else may claim),
 * `denied` (to the claimer only: someone else has it, it's done, or the offset was set by hand).
 */
interface SubtitleSyncEvent {
  status: "running" | "done" | "released" | "denied";
  video: string;
  key: string;
  by?: PlaybackActor;
  offset?: number | null;
  /** With `done`: the time scale applied when it isn't 1 */
  scale?: number;
  reason?: "off" | "stale" | "manual" | "busy" | "done";
}

/**
 * REC:roomAccess: the room password state. Owners get `password`; guests only `enabled` (never the password).
 * Sent on connect and after every change (CMD:roomPassword).
 */
interface RoomAccessInfo {
  /** Whether guests need the password to join */
  enabled: boolean;
  password?: string;
}

/** Why a ready check started: someone stalled, or someone joined mid-play */
type ReadyCheckReason = "buffering" | "join";
/** How a ready check ended: everyone ready, timed out, "Resume now", or a manual pause/play/video change */
type ReadyCheckOutcome = "ready" | "timeout" | "skipped" | "cancelled";

/** REC:readyCheck: the room is paused until these viewers have enough buffered (see server/readyCheck.ts) */
interface ReadyCheckState {
  active: boolean;
  /** clientIds still buffering */
  waitingFor: string[];
  /** Server time (ms) when it resumes anyway */
  deadline?: number;
  reason?: ReadyCheckReason;
  /** Who stalled or joined */
  trigger?: string;
  /** Set once a check has ended */
  outcome?: ReadyCheckOutcome;
  /** Who pressed "Resume now" (outcome "skipped") */
  actorId?: string;
}

/** The episode the next-episode card offers. No stream URL: the server keeps that until it plays. */
interface NextEpisodeInfo {
  /** VideoMeta of the next episode (what the room gets when it plays) */
  meta: VideoMeta;
  thumbnail: string | null;
}

/** REC:nextEpisode: the room-wide next-episode card (see server/nextEpisodeController.ts) */
type NextEpisodeState =
  | { state: "none" }
  /** Show the card. `startAt` is in video seconds (the video's end): countdown = startAt - currentTime */
  | { state: "offered"; next: NextEpisodeInfo; startAt: number }
  | { state: "cancelled"; by: PlaybackActor | null }
  /** The next episode is being hosted (REC:host follows) */
  | { state: "starting"; next: NextEpisodeInfo; by: PlaybackActor | null }
  /** It couldn't be found or has no playable stream (`next` is set when the episode itself is known) */
  | { state: "failed"; next: NextEpisodeInfo | null };

/** CMD:episodePlay: play an episode of the current show for everyone, or add it to the queue (server/room/episodes.ts) */
interface EpisodePlayCommand {
  /** The catalog's episode id, "tt0903747:1:2" or "kitsu:11:5" */
  id: string;
  mode: "play" | "queue";
}

/** REC:episodePlay: how that went, only to who asked. Never a URL. */
type EpisodePlayResult = EpisodePlayCommand &
  (
    | { status: "done" }
    | {
        status: "failed";
        /** `changed`: the room's video changed (or someone chose another episode) during the lookup */
        reason:
          | "not_found"
          | "not_aired"
          | "no_stream"
          | "unavailable"
          | "busy"
          | "queue_full"
          | "changed";
      }
  );

/** Someone in the room's voice call (REC:callState). Call membership is separate from the roster. */
interface CallMember {
  clientId: string;
  /** The member's call instance (new per page load): a new session means a new peer connection */
  session: string;
  muted: boolean;
  /** Their camera is on (they send video). Off by default on join. */
  camera: boolean;
  /**
   * They show the video tiles (not hidden or collapsed, tab visible): the others send them their camera only while
   * this is true (older clients that don't say get true)
   */
  wantsVideo: boolean;
  /** Server time (ms) they joined; kept across a rejoin */
  joinedAt: number;
  /** Their socket dropped; they stay listed for a short grace period (see server/callState.ts) */
  reconnecting: boolean;
}

/** REC:callState: everyone in the voice call, in join order (sent on connect and on every change) */
interface CallState {
  members: CallMember[];
}

/** WebRTC session description or ICE candidate for the voice call (CMD:callSignal / REC:callSignal) */
interface CallSignalPayload {
  description?: { type: "offer" | "answer" | "rollback"; sdp: string };
  /** null = end of candidates */
  candidate?: {
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
    usernameFragment: string | null;
  } | null;
}

/** REC:callSignal: relayed from another call member (the server sets `from` and `session`) */
interface CallSignalEvent extends CallSignalPayload {
  from: string;
  /** The sender's session */
  session: string;
  /** The recipient session it was meant for (drop it if that isn't ours anymore) */
  toSession: string;
}

/**
 * REC:callModerated: the host asked you to mute or to turn your camera off (your client does it), or removed you from
 * the call
 */
interface CallModeratedEvent {
  action: "mute" | "camera" | "remove";
  by: PlaybackActor;
}

// --- Pick together (server/pickTogether.ts, src/components/App/pick/) ---

/** What a Pick together session can include: Cinemeta movies and series, Kitsu anime */
type PickContentType = "movie" | "series" | "anime";

/**
 * A swipe: "seen" counts as neither yes nor no (and marks it watched for that person's taste); "later" (catalog
 * titles only, accounts only) counts as neither too and saves the title to the swiper's own Watch later list
 */
type PickVote = "yes" | "no" | "seen" | "later";

/** One card of a Pick together deck. Never carries a URL. */
interface PickCard {
  /**
   * Unique within the session: the addon id ("tt0111161", "kitsu:11") of a catalog title, or an opaque
   * "queue:…" / "continue:…" / "watch:…" id for the room's own queue, half-watched history and the participants'
   * Watch later links (a title on a Watch later list keeps its addon id)
   */
  id: string;
  source: "catalog" | "queue" | "continue" | "watchlist";
  /** null for links and YouTube videos from the room's queue/history (shown whatever types the session has) */
  type: PickContentType | null;
  /** A film (runtime) rather than a show (seasons) */
  movie: boolean;
  name: string;
  year: number | null;
  poster: string | null;
  description: string | null;
  genres: string[];
  /** IMDb-style 0–10 */
  rating: number | null;
  /** "120 min" */
  runtime: string | null;
  /** "In the queue", "Continue · S02E04", "On Watch later" */
  note: string | null;
}

/** Progress of one person in the session (REC:pick). Never their votes. */
interface PickParticipant {
  clientId: string;
  /** Cards swiped so far */
  swiped: number;
  /** Went through their whole deck */
  done: boolean;
  /** Still picking genres */
  choosing: boolean;
  /** Disconnected, kept for a few seconds in case they come back */
  away: boolean;
}

/** A no-match shortlist entry: counts only, never who */
interface PickShortlistItem {
  card: PickCard;
  yes: number;
  no: number;
}

/** How the room plays the picked title */
type PickPlay =
  /** From the room's queue or history: CMD:pick {action: "play"} hosts it (the server keeps the URL) */
  | { kind: "room" }
  /**
   * A catalog title: open the source picker on `meta`'s streams (the movie, the series' first episode or the room's
   * next unwatched one). `resolving` while the episode is looked up; `meta` null = unknown, search by name instead.
   */
  | { kind: "streams"; meta: VideoMeta | null; resolving: boolean };

interface PickResult {
  card: PickCard;
  /** Everyone said yes, or someone chose it from the shortlist */
  via: "match" | "shortlist";
  play: PickPlay;
  /** Who chose it from the shortlist (null for a match) */
  by: PlaybackActor | null;
}

interface PickSessionInfo {
  id: string;
  startedBy: PlaybackActor;
  /** The types the starter allowed */
  types: PickContentType[];
  /** ms since epoch: the shortlist shows by then at the latest */
  deadline: number;
  participants: PickParticipant[];
  poolSize: number;
  /** Catalogs are still being fetched */
  loading: boolean;
}

/** REC:pick (to everyone, also on connect): the session's status and progress, never anyone's votes */
type PickState =
  | {
      status: "none";
      /** Why the last session ended (absent on connect) */
      ended?: "ended" | "empty" | "played";
      by?: PlaybackActor | null;
    }
  | ({ status: "active" } & PickSessionInfo)
  | ({
      status: "shortlist";
      shortlist: PickShortlistItem[];
      /** Share of agreeing votes between participants, 0–100; null when too few to say */
      overlap: number | null;
    } & PickSessionInfo)
  | ({
      status: "matched";
      result: PickResult;
      overlap: number | null;
    } & PickSessionInfo);

/** REC:pickDeck (only to that person): the next cards of their private deck */
interface PickDeck {
  /** The session id */
  id: string;
  cards: PickCard[];
  /** Replace the cards we hold (reconnect) instead of appending */
  replace: boolean;
  /** No more cards will come */
  done: boolean;
}

/** CMD:pick (mirrors parsePickCommand in server/pickTogether.ts) */
type PickCommand =
  | { action: "start"; types: PickContentType[] }
  | { action: "join" }
  /** `genres` empty = anything; `types` within the session's */
  | { action: "genres"; genres: string[]; types: PickContentType[] }
  | { action: "swipe"; id: string; vote: PickVote }
  | { action: "leave" }
  | { action: "end" }
  /** Pick from the shortlist */
  | { action: "choose"; id: string }
  /** After a match: keep swiping for another one */
  | { action: "continue" }
  /** Play a picked queue/history item for the room */
  | { action: "play" };

/** One title in Home's Explore (GET /explore, server/explore.ts) */
interface ExploreItem {
  /** Addon id: "tt0111161" or "kitsu:11" */
  id: string;
  kind: "movie" | "series" | "anime";
  /** Anime films are movies */
  type: "movie" | "series";
  name: string;
  year: number | null;
  poster: string | null;
  /** 0–10, null when unknown */
  rating: number | null;
  genres: string[];
}

/** A hero carousel pick: with its description and art (the client falls back to /addon/meta for missing art) */
interface ExploreHeroItem extends ExploreItem {
  description: string | null;
  runtime: string | null;
  background: string | null;
  logo: string | null;
}

/** One row of Explore: `items` null until loaded with GET /explore/row/:id */
interface ExploreRow {
  id: string;
  title: string;
  kind: "movie" | "series" | "anime" | "mixed";
  items: ExploreItem[] | null;
  /** The `skip` of the next page, null at the end */
  next: number | null;
}

/** GET /explore */
interface ExploreResponse {
  hero: ExploreHeroItem[];
  rows: ExploreRow[];
  /** Whether the account has any taste data (else the picks are just popular) */
  personalized: boolean;
}

/** GET /explore/row/:id?skip= */
interface ExploreRowPage {
  items: ExploreItem[];
  next: number | null;
}

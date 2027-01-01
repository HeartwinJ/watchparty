import type { AudioTrackInfo } from "../../utils/clientTranscode";
import type { Store } from "./hooks/useStore";
import type { SyncStatus } from "./logic/sync";
import { DEFAULT_SPONSOR_CATEGORIES } from "./logic/sponsorBlock";
import type { SubtitleScope } from "./logic/subtitles";
import { initialCallState, type CallUiState } from "./call/callReducer";
import { CALL_PREFS, readPref } from "./call/logic";
import { parseStripPrefs } from "./call/tileLayout";
import {
  readBoostSettings,
  type BoostSettings,
  type BoostStatus,
} from "./audioBoost";
import { deviceStorage } from "../../utils/storage";

const readCallPrefs = () => ({
  pushToTalk: readPref(CALL_PREFS.pushToTalk) === "1",
  ducking: readPref(CALL_PREFS.ducking) === "1",
  tilesHidden: readPref(CALL_PREFS.tilesHidden) === "1",
  tilesCollapsed: parseStripPrefs(readPref(CALL_PREFS.tiles)).collapsed,
});

/**
 * A subtitle the menu can offer besides the room's own (e.g. auto subtitles found for an AIOStreams title). Picking
 * one makes it the room subtitle (CMD:subtitle).
 */
export interface SubtitleTrackOption {
  id: string;
  label: string;
  /** ISO 639-1 where known */
  lang?: string;
  url: string;
  /** Secondary line, e.g. "OpenSubtitles · hearing impaired" */
  detail?: string;
  /** "auto" tracks get an Auto badge and are listed first */
  source?: "auto" | "manual";
}

/** Everything the room page renders. Hooks read/write it through a shared Store (see hooks/useStore.ts). */
export interface RoomState {
  connection: "starting" | "connected";
  // Synced room state (from REC:* events)
  roomMedia: string;
  roomSubtitle: string;
  roomPaused: boolean;
  roomLoop: boolean;
  /** 0 means automatic (catch-up sync) */
  roomPlaybackRate: number;
  participants: User[];
  tsMap: NumberDict;
  nameMap: StringDict;
  pictureMap: StringDict;
  playlist: PlaylistVideo[];
  /** The History tab's list (REC:history), null until the tab first asks for it */
  history: RoomHistoryItem[] | null;
  /** Your account's Watch later list (REC:watchlist, only to your own sockets; always [] for guests) */
  watchlist: WatchlistItem[];
  /** The latest REC:watchlistOpen (where a saved title starts) + when it arrived */
  watchlistOpen: (WatchlistOpen & { at: number }) | null;
  // Chat
  chat: ChatMessage[];
  /** Changes when the chat should scroll to the bottom (if the user is near it) */
  scrollTimestamp: number;
  unreadCount: number;
  /** Bumped by every REC:chatinit (history load), so views counting new messages can tell history from arrivals */
  chatInitCount: number;
  /** The visible sidebar tab ("chat" | "queue" | "history" | "people"), or "none" when the sidebar/sheet is hidden */
  currentTab: string;
  myName: string;
  // Local player state
  loading: boolean;
  isAutoPlayable: boolean;
  nonPlayableMedia: boolean;
  isLiveStream: boolean;
  /** AIOStreams metadata of the current video (REC:videoMeta), null for anything else */
  videoMeta: VideoMeta | null;
  /** The latest REC:playbackIssue, with a receive timestamp so repeats are distinct */
  playbackIssue: (PlaybackIssue & { at: number }) | undefined;
  /** REC:readyCheck (null until the server sends it) */
  readyCheck: ReadyCheckState | null;
  /** The latest REC:nextEpisode, with a receive timestamp (see nextEpisode/) */
  nextEpisode: NextEpisodeState & { at: number };
  /** The latest REC:episodePlay (how our own pick in the episode list went), with a receive timestamp */
  episodePlay: (EpisodePlayResult & { at: number }) | null;
  /** Pick together (pick/): the latest REC:pick */
  pick: PickState;
  /** Our own Pick together cards (REC:pickDeck), for session `id`; `done` = no more will come */
  pickDeck: { id: string | null; cards: PickCard[]; done: boolean };
  /** The Pick together dialog is open on this device */
  pickOpen: boolean;
  /** The latest REC:introSkip for the current video (skip intro), with a receive timestamp; cleared by REC:host */
  introSkip: (IntroSkipInfo & { at: number }) | null;
  /**
   * Where skip intro started the current video (seconds), until anyone moves it (REC:seek, our own seek) or the
   * video changes. Unlike `introSkip` (the notice, which the server hides with REC:introSkip null), it outlives an
   * undone skip, so an "ended" from that start past the end is never taken for the real end.
   */
  introSkipStart: number | null;
  /** SponsorBlock segments of the current YouTube video (REC:sponsorSegments); cleared by REC:host */
  sponsorSegments: SponsorSegmentsInfo | null;
  /** The latest REC:sponsorSkip (the "Skipped sponsor · Undo" notice), with a receive timestamp */
  sponsorSkip: (SponsorSkipInfo & { at: number }) | null;
  /** Intro/recap/credits segments of the current catalog video (REC:episodeSegments); cleared by REC:host */
  episodeSegments: EpisodeSegmentsInfo | null;
  /** The latest REC:episodeSkip (the "Skipped intro · Undo" notice), with a receive timestamp */
  episodeSkip: (EpisodeSkipInfo & { at: number }) | null;
  // Client-side conversion (see useConvert)
  /** Per-device "Auto-convert when needed" (default on). Kept as `convertEnabled` for compatibility. */
  convertEnabled: boolean;
  /** How this device plays the current direct link (see useConvert.playUrl / logic/playback.ts) */
  playback: PlaybackState | undefined;
  convertProgress: number | undefined;
  audioTracks: AudioTrackInfo[] | undefined;
  audioTrackId: number | undefined;
  /** Per-device volume boost and Night mode (audioBoost.ts; <video> only, not YouTube) */
  audioBoost: BoostSettings;
  audioBoostStatus: BoostStatus;
  /**
   * This socket is a ghost (REC:ghost, GHOST_SPECTATE): an invisible, read-only spectator. The page is view-only and
   * `cmd` drops every command but CMD:askHost (see socketEvents.ts).
   */
  ghost: boolean;
  /** Whether this device is sharing its screen or a file (see useShare) */
  isPublishing: boolean;
  // Messages
  overlayMsg: string;
  errorMessage: string;
  successMessage: string;
  /** How many of each there were: the same message again is a new one */
  errorMessageCount: number;
  successMessageCount: number;
  warningMessage: string;
  // Layout (sidebar collapse, picker and settings live in ui/RoomUi.tsx)
  fullScreen: boolean;
  isScreenShareModalOpen: boolean;
  isFileShareModalOpen: boolean;
  isSubtitleModalOpen: boolean;
  /** "Search subtitles…" (subtitleSearch/SubtitleSearch.tsx) */
  isSubtitleSearchOpen: boolean;
  // Player redesign (player/)
  /** Socket connected (false while reconnecting) */
  socketConnected: boolean;
  /** This device's <video>/YouTube player is waiting for data */
  buffering: boolean;
  /** What the sync indicator shows (see logic/sync.ts) */
  syncStatus: SyncStatus;
  /** Room-wide subtitle offset in seconds (REC:host / REC:subtitleOffset) */
  roomSubtitleOffset: number;
  /** "Just me" override, null when following the room */
  localSubtitleOffset: number | null;
  /** Room-wide subtitle time scale (frame-rate drift): cues show at original × scale + offset */
  roomSubtitleScale: number;
  /** "Just me" time scale, set together with localSubtitleOffset (null when following the room) */
  localSubtitleScale: number | null;
  subtitleScope: SubtitleScope;
  /** Subtitle auto-sync running on this device (subsync/): manual wand or the room's auto-sync, progress 0..1 */
  subtitleSyncJob: { auto: boolean; progress: number } | null;
  /** Someone else's device is computing the room's subtitle auto-sync */
  subtitleSyncRemote: { by: string } | null;
  /**
   * The last auto-sync outcome, shown in the subtitles menu for a while (toasts are invisible in element fullscreen)
   */
  subtitleSyncOutcome: {
    text: string;
    tone: "success" | "warning" | "danger";
  } | null;
  /** Extra subtitle tracks for the menu (slot for auto subtitles; optional) */
  subtitleTracks?: SubtitleTrackOption[];
  /** The videoMeta id `subtitleTracks` were found for (useAutoSubtitles) */
  subtitleTracksFor?: string;
  /** A short message for the player's on-screen display (e.g. "Alex paused" in fullscreen) */
  playerNotice: { text: string; at: number } | null;
  /** Room-wide settings (REC:roomSettings), the default until the server sends them */
  roomSettings: RoomSettings;
  /** The scheduled watch session (REC:schedule), null = none */
  schedule: RoomSchedule | null;
  /** REC:roomAccess: whether the room password is on, and (host only) the password. Null until it arrives. */
  roomAccess: RoomAccessInfo | null;
  /** REC:roomHost: whether we're the host / may use the room controls. Null until it arrives (= no controls). */
  roomHost: RoomHostInfo | null;
  /** Set when the host deleted the room while we were in it (REC:roomDeleted): the room page shows RoomDeleted */
  roomDeleted: { by: string | null } | null;
  /** The voice call: membership (REC:callState) and this device's status, peers and speaking (call/) */
  call: CallUiState;
}

/** Mirrors DEFAULT_ROOM_SETTINGS in server/roomSettings.ts */
export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  title: "",
  readyCheck: true,
  nextEpisodeOffset: 25,
  autoSyncSubtitles: false,
  skipIntro: false,
  skipIntroFallback: 0,
  sponsorBlock: [...DEFAULT_SPONSOR_CATEGORIES],
  notifications: false,
};

export type RoomStore = Store<RoomState>;

export type PlaybackState =
  | { mode: "probing" }
  | { mode: "direct"; note?: string }
  | { mode: "convert"; heavy: boolean; reason: string }
  | { mode: "fail"; reason: string };

/**
 * Whether this person may use the room controls (settings, room password, removing people, deleting the room,
 * call moderation, making someone else the host): the room's host and the platform owner, as the server says
 * (REC:roomHost). False until it arrives.
 */
export function canControlRoom(
  state: Pick<RoomState, "roomHost" | "ghost">,
): boolean {
  // A ghost (GHOST_SPECTATE) is the platform owner but only watches
  return state.roomHost?.canControl === true && !state.ghost;
}

/** localStorage key of the per-device auto-convert setting ("0" = off) */
export const AUTO_CONVERT_KEY = "wp-auto-convert";

function readAutoConvert(): boolean {
  try {
    return window.localStorage.getItem(AUTO_CONVERT_KEY) !== "0";
  } catch {
    return true;
  }
}

export function createInitialRoomState(): RoomState {
  return {
    connection: "starting",
    roomMedia: "",
    roomSubtitle: "",
    roomPaused: false,
    roomLoop: false,
    roomPlaybackRate: 0,
    participants: [],
    tsMap: {},
    nameMap: {},
    pictureMap: {},
    playlist: [],
    history: null,
    watchlist: [],
    watchlistOpen: null,
    chat: [],
    scrollTimestamp: 0,
    unreadCount: 0,
    chatInitCount: 0,
    currentTab:
      new URLSearchParams(window.location.search).get("tab") ?? "chat",
    myName: deviceStorage.getItem("watchparty-username") ?? "",
    loading: true,
    isAutoPlayable: true,
    nonPlayableMedia: false,
    isLiveStream: false,
    videoMeta: null,
    playbackIssue: undefined,
    readyCheck: null,
    nextEpisode: { state: "none", at: 0 },
    episodePlay: null,
    pick: { status: "none" },
    pickDeck: { id: null, cards: [], done: false },
    pickOpen: false,
    introSkip: null,
    introSkipStart: null,
    sponsorSegments: null,
    sponsorSkip: null,
    episodeSegments: null,
    episodeSkip: null,
    convertEnabled: readAutoConvert(),
    playback: undefined,
    convertProgress: undefined,
    audioTracks: undefined,
    audioTrackId: undefined,
    audioBoost: readBoostSettings(),
    audioBoostStatus: "off",
    isPublishing: false,
    ghost: false,
    overlayMsg: "",
    errorMessage: "",
    successMessage: "",
    errorMessageCount: 0,
    successMessageCount: 0,
    warningMessage: "",
    fullScreen: false,
    isScreenShareModalOpen: false,
    isFileShareModalOpen: false,
    isSubtitleModalOpen: false,
    isSubtitleSearchOpen: false,
    socketConnected: false,
    buffering: false,
    syncStatus: { kind: "in-sync" },
    roomSubtitleOffset: 0,
    localSubtitleOffset: null,
    roomSubtitleScale: 1,
    localSubtitleScale: null,
    subtitleScope: "everyone",
    playerNotice: null,
    roomSettings: { ...DEFAULT_ROOM_SETTINGS },
    schedule: null,
    subtitleSyncJob: null,
    subtitleSyncRemote: null,
    subtitleSyncOutcome: null,
    roomAccess: null,
    roomHost: null,
    roomDeleted: null,
    call: initialCallState(readCallPrefs()),
  };
}

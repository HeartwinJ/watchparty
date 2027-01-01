// Typed Socket.IO events for a room namespace. Names and payloads mirror server/room.ts and server/room/*.ts (docs/protocol.md); don't change them here
// without changing the server.
import type { Socket } from "socket.io-client";

/** WebRTC signaling message relayed by the server between the sharer and viewers */
export type SignalMessage = {
  ice?: RTCIceCandidateInit;
  sdp?: RTCSessionDescriptionInit | null;
};

export interface ServerToClientEvents {
  errorMessage: (err: string) => void;
  successMessage: (msg: string) => void;
  kicked: () => void;
  /** The answer to our CMD:joinScreenShare when it can't start: stop capturing and say why */
  "REC:shareRefused": (info: { message: string }) => void;
  /** `actor` (who pressed play) is sent by newer servers */
  "REC:play": (video?: string, actor?: PlaybackActor) => void;
  "REC:pause": (actor?: PlaybackActor) => void;
  /** Someone else changed the room-wide subtitle offset (not echoed to the sender) */
  "REC:subtitleOffset": (data: {
    offset: number;
    /** Time scale for frame-rate drift (cues at original × scale + offset); missing from older servers */
    scale?: number;
    actor?: PlaybackActor;
    /** Applied by the room's auto-sync (sent to everyone, including `actor`) */
    auto?: boolean;
  }) => void;
  /** Room auto-sync of subtitles: who's computing it, and the outcome (see server/subtitleAutoSync.ts) */
  "REC:subtitleSync": (event: SubtitleSyncEvent) => void;
  "REC:seek": (time: number) => void;
  "REC:playbackRate": (rate: number) => void;
  "REC:subtitle": (url: string) => void;
  "REC:loop": (loop: boolean) => void;
  "REC:host": (state: HostState) => void;
  "REC:chat": (msg: ChatMessage) => void;
  "REC:addReaction": (reaction: Reaction) => void;
  "REC:removeReaction": (reaction: Reaction) => void;
  "REC:tsMap": (tsMap: NumberDict) => void;
  "REC:nameMap": (nameMap: StringDict) => void;
  "REC:pictureMap": (pictureMap: StringDict) => void;
  roster: (users: User[]) => void;
  chatinit: (chat: ChatMessage[]) => void;
  playlist: (playlist: PlaylistVideo[]) => void;
  /** The room's Watch later list (connect and every change; never a URL) */
  "REC:watchlist": (items: WatchlistItem[]) => void;
  /** Where a saved title starts (only to us, after CMD:watchlist {action: "open"}) */
  "REC:watchlistOpen": (info: WatchlistOpen) => void;
  /** AIOStreams metadata of the current video, null when it has none (cleared on every host change) */
  "REC:videoMeta": (meta: VideoMeta | null) => void;
  /** Someone's browser can't play the current video */
  "REC:playbackIssue": (issue: PlaybackIssue) => void;
  /** The full room-wide settings: sent on connect and after every change (to everyone, including the sender) */
  "REC:roomSettings": (settings: RoomSettings) => void;
  /** The scheduled watch session (connect and every change; null = none, also when the server cleared it) */
  "REC:schedule": (schedule: RoomSchedule | null) => void;
  /** Ready check state (sent on connect and whenever it changes) */
  "REC:readyCheck": (state: ReadyCheckState) => void;
  /** The room password state: the host gets the password, everyone else only whether it's on (connect and change) */
  "REC:roomAccess": (info: RoomAccessInfo) => void;
  /** Whether we're the room's host / may use the room controls (sent on connect and after a host transfer) */
  "REC:roomHost": (info: RoomHostInfo) => void;
  /** Guests: the host changed the room password or turned it on, so this guest's access ended (then disconnected) */
  "REC:accessRevoked": () => void;
  /** The host deleted the room; the server disconnects everyone right after */
  "REC:roomDeleted": (info: RoomDeletedInfo) => void;
  /** The room-wide next-episode card (also sent on connect) */
  "REC:nextEpisode": (state: NextEpisodeState) => void;
  /** How our CMD:episodePlay went (only to us) */
  "REC:episodePlay": (result: EpisodePlayResult) => void;
  /** The new video started past its intro (skip intro, right after REC:host); null hides the notice */
  "REC:introSkip": (info: IntroSkipInfo | null) => void;
  /** SponsorBlock segments of the current YouTube video (connect, lookup, undo); null = none */
  "REC:sponsorSegments": (info: SponsorSegmentsInfo | null) => void;
  /** The room skipped a SponsorBlock segment (a REC:seek to its end comes with it); null hides the notice */
  "REC:sponsorSkip": (info: SponsorSkipInfo | null) => void;
  /** Intro/recap/credits segments of the current catalog video (connect, lookup, duration, undo); null = none */
  "REC:episodeSegments": (info: EpisodeSegmentsInfo | null) => void;
  /** The room skipped an intro/recap (a REC:seek to its end comes with it); null hides the notice */
  "REC:episodeSkip": (info: EpisodeSkipInfo | null) => void;
  signalSS: (data: {
    msg: SignalMessage;
    from: string;
    sharer: boolean;
  }) => void;
  /** Everyone in the voice call (sent on connect and on every change) */
  "REC:callState": (state: CallState) => void;
  /** A WebRTC signal from another call member (see call/transport.ts) */
  "REC:callSignal": (signal: CallSignalEvent) => void;
  /** The host asked us to mute, or removed us from the call */
  "REC:callModerated": (event: CallModeratedEvent) => void;
  /** The room's History tab (after CMD:historyList, then on every change): titles only, never URLs */
  "REC:history": (info: RoomHistoryInfo) => void;
  /** Only to a ghost's own socket (GHOST_SPECTATE): we're an invisible, read-only spectator */
  "REC:ghost": (info: GhostInfo) => void;
  /** Pick together: the session's status and progress (to everyone, also on connect; never anyone's votes) */
  "REC:pick": (state: PickState) => void;
  /** Pick together: the next cards of our own deck (only to us) */
  "REC:pickDeck": (deck: PickDeck) => void;
}

type ReactionPayload = Omit<Reaction, "user">;

/** A queue item with a readable name (and AIOStreams metadata), as sent by the source picker */
export type PlaylistAddItem = {
  url: string;
  name?: string;
  img?: string;
  meta?: VideoMeta;
};

/**
 * `offer`: this player is within the card's window of the end (the server keeps the first one per video).
 * `ended`: this player reached the end. `playNow` / `cancel`: the card's buttons, for the whole room.
 */
export type NextEpisodeCommand =
  | { action: "offer"; url: string; time: number; duration: number }
  | { action: "ended"; url: string }
  | { action: "playNow" }
  | { action: "cancel" };

/** CMD:roomPassword (mirrors parseRoomPasswordCommand in server/roomAccess.ts) */
export type RoomPasswordCommand =
  | { action: "regenerate" }
  | { action: "set"; password: string }
  | { action: "enable"; enabled: boolean };

/** CMD:call (mirrors parseCallCommand in server/callState.ts) */
export type CallCommand =
  | {
      action: "join";
      session: string;
      muted: boolean;
      camera: boolean;
      /** We show the video tiles (the others send us their camera only then) */
      wantsVideo: boolean;
    }
  | { action: "leave" }
  | {
      action: "state";
      muted?: boolean;
      camera?: boolean;
      wantsVideo?: boolean;
    };

/** CMD:callModerate actions (host only) */
export type CallModerationAction = "mute" | "camera" | "remove";

export interface ClientToServerEvents {
  "CMD:name": (name: string) => void;
  "CMD:host": (url: string) => void;
  "CMD:play": () => void;
  "CMD:pause": () => void;
  "CMD:seek": (time: number) => void;
  /** `hold`: a temporary change while Space is held (no chat line) */
  "CMD:playbackRate": (
    rate: number,
    opts?: { hold?: boolean; end?: boolean },
  ) => void;
  "CMD:loop": (loop: boolean) => void;
  "CMD:ts": (time: number) => void;
  /** The current video's duration in seconds (watch history's finished flag) */
  "CMD:duration": (seconds: number) => void;
  "CMD:chat": (msg: string) => void;
  "CMD:chatV2": (payload: ChatPayload) => void;
  "CMD:addReaction": (reaction: ReactionPayload) => void;
  "CMD:removeReaction": (reaction: ReactionPayload) => void;
  "CMD:joinScreenShare": (data: { file: boolean }) => void;
  "CMD:leaveScreenShare": () => void;
  "CMD:subtitle": (url: string) => void;
  /** Room-wide subtitle offset in seconds (server clamps to ±24 h, rounds to 0.05 s) */
  "CMD:subtitleOffset": (offset: number) => void;
  /** Room-wide offset and time scale together (scale 0.9–1.1); Reset sends {offset: 0, scale: 1} */
  /** `auto`: the result of this person's auto-sync wand (announced as an auto-sync chat line) */
  "CMD:subtitleTiming": (timing: {
    offset: number;
    scale: number;
    auto?: boolean;
  }) => void;
  /** Room auto-sync: claim the job, report its result, or give it back */
  "CMD:subtitleSync": (cmd: SubtitleSyncCommand) => void;
  "CMD:askHost": () => void;
  /** SponsorBlock: our player reached a segment (the first report skips the room), or "undo" (watch it after all) */
  "CMD:sponsorSkip": (data: { uuid: string; action?: "undo" }) => void;
  /**
   * Episode segments: our player reached an intro while the room skips intros (`{id}`), someone pressed Skip
   * intro/recap (`manual`), or "undo" (watch it after all)
   */
  "CMD:episodeSkip": (data: {
    id: string;
    manual?: boolean;
    action?: "undo";
  }) => void;
  "CMD:playlistNext": (endedUrl: string) => void;
  "CMD:playlistAdd": (item: string | PlaylistAddItem) => void;
  /**
   * Plays a queue item for the room and takes it out of the queue. `url` is the item's: the server does nothing when
   * another one is at `index` by now (also for a move or delete)
   */
  "CMD:playlistPlay": (data: { index: number; url: string }) => void;
  "CMD:playlistMove": (data: {
    index: number;
    toIndex: number;
    url: string;
  }) => void;
  "CMD:playlistDelete": (data: { index: number; url: string }) => void;
  /** History tab: send REC:history now and on every change (a read; ghosts may send it) */
  "CMD:historyList": () => void;
  /** Host this history entry for the room (where it was left off, or from 0 when finished) */
  "CMD:historyPlay": (data: { id: number }) => void;
  /** Add this history entry to the queue */
  "CMD:historyQueue": (data: { id: number }) => void;
  /** Host only: take this entry out of the room's history */
  "CMD:historyRemove": (data: { id: number }) => void;
  /** Watch later: add a title or link, remove, reorder, play/queue a saved link, where a saved title starts */
  "CMD:watchlist": (cmd: WatchlistCommand) => void;
  /** Ignored by the server unless `url` is still the room's video */
  "CMD:videoMeta": (data: { url: string; meta: VideoMeta | null }) => void;
  /** Rate limited server-side; broadcast as REC:playbackIssue */
  "CMD:playbackIssue": (data: { reason: string }) => void;
  /** Partial update; the server validates/normalizes it and answers everyone with REC:roomSettings */
  "CMD:roomSettings": (patch: Partial<RoomSettings>) => void;
  /** Host only: set (`at` in the future, ≤ 60 days ahead) or clear (null) the scheduled watch session */
  "CMD:schedule": (schedule: RoomSchedule | null) => void;
  /** Host only: change the room password (the server answers with REC:roomAccess and a chat line) */
  "CMD:roomPassword": (cmd: RoomPasswordCommand) => void;
  /** Host only: disconnect someone; they also lose access to the room until the password changes */
  "CMD:kickUser": (data: { userToBeKicked: string }) => void;
  /** Host only: delete the room for good (everyone gets REC:roomDeleted and is disconnected) */
  "CMD:deleteRoom": () => void;
  /** Host only: make a signed-in person in the room the host (REC:roomHost, roster and a hostTransfer chat line) */
  "CMD:transferHost": (data: { clientId: string }) => void;
  /** This device's readiness for the ready check; sent when it changes */
  "CMD:readyState": (data: {
    ready: boolean;
    buffering?: boolean;
    time?: number;
  }) => void;
  /** "Resume now": end the ready check and play for everyone */
  "CMD:readyCheckSkip": () => void;
  /** Next-episode card: see server/nextEpisodeController.ts */
  "CMD:nextEpisode": (data: NextEpisodeCommand) => void;
  /** Episode list: play (for everyone) or queue an episode of the current show; the server picks the stream */
  "CMD:episodePlay": (data: EpisodePlayCommand) => void;
  signalSS: (data: {
    to: string;
    msg: SignalMessage;
    sharer?: boolean;
  }) => void;
  /** Join/leave the call or change our mute / camera / wantsVideo state */
  "CMD:call": (cmd: CallCommand) => void;
  /** Relayed to `to` only while both are call members (size capped, rate limited) */
  "CMD:callSignal": (
    data: { to: string; toSession: string } & CallSignalPayload,
  ) => void;
  /** Host only: ask a call member to mute or turn their camera off, or remove them from the call */
  "CMD:callModerate": (data: {
    action: CallModerationAction;
    clientId: string;
  }) => void;
  /** Pick together: start, join, genres, swipes, leave/end, shortlist choice, keep swiping, play a room item */
  "CMD:pick": (cmd: PickCommand) => void;
}

export type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** What a ghost may still send (mirrors GHOST_ALLOWED_EVENTS in server/ghost.ts): pure reads */
export const GHOST_ALLOWED_COMMANDS: ReadonlySet<keyof ClientToServerEvents> =
  new Set<keyof ClientToServerEvents>(["CMD:askHost", "CMD:historyList"]);

/**
 * The only commands that wait for the connection when it drops and go out once it's back. Everything else would
 * surprise the room later (a pause pressed in a tunnel, minutes ago), so it's dropped.
 */
const SENT_AFTER_RECONNECT: ReadonlySet<string> = new Set<
  keyof ClientToServerEvents
>([
  // Something a person typed
  "CMD:chat",
  "CMD:chatV2",
  // A read
  "CMD:historyList",
]);
export const isSentAfterReconnect = (event: unknown) =>
  typeof event === "string" && SENT_AFTER_RECONNECT.has(event);

/**
 * Whether the page sends this by itself rather than because someone pressed something: dropping it offline needs no
 * notice. The name is here because connecting sends the current one anyway, and ending our share because the page does
 * it after reconnecting (useShare's endLostShare).
 */
function isAutomatic(event: keyof ClientToServerEvents, arg: unknown) {
  const { action, manual } = (
    arg && typeof arg === "object" ? arg : {}
  ) as Record<string, unknown>;
  switch (event) {
    case "CMD:name":
    case "CMD:leaveScreenShare":
    case "CMD:ts":
    case "CMD:duration":
    case "CMD:readyState":
    case "CMD:askHost":
    case "CMD:playlistNext":
    case "CMD:videoMeta":
    case "CMD:playbackIssue":
    case "CMD:subtitleSync":
    case "CMD:call":
    case "CMD:callSignal":
    case "signalSS":
      return true;
    case "CMD:sponsorSkip":
      return !action;
    case "CMD:episodeSkip":
      return !action && !manual;
    case "CMD:nextEpisode":
      return action === "offer" || action === "ended";
    case "CMD:watchlist":
      return action === "list";
    default:
      return false;
  }
}

/** How the emitters behave without a connection to the room (see useRoomSocket) */
export interface RoomConnection {
  /** No socket yet, or connected before but not right now */
  isOffline: () => boolean;
  /** Before the room let us in: true when this was kept for then */
  hold: (event: keyof ClientToServerEvents, arg: unknown) => boolean;
  /** Something a person did was dropped: tell them */
  onBlocked: () => void;
}

/**
 * Typed emitters for every client→server command. While `isGhost()`
 * every command outside GHOST_ALLOWED_COMMANDS is dropped (the server ignores them anyway). Before
 * the socket exists everything is dropped that `connection.hold` doesn't keep, and while `connection.isOffline()`
 * everything but SENT_AFTER_RECONNECT. They return false when the command was dropped.
 */
export function createRoomCommands(
  getSocket: () => RoomSocket | undefined,
  isGhost: () => boolean = () => false,
  connection?: RoomConnection,
) {
  const emit = <E extends keyof ClientToServerEvents>(
    event: E,
    ...args: Parameters<ClientToServerEvents[E]>
  ): boolean => {
    if (isGhost() && !GHOST_ALLOWED_COMMANDS.has(event)) {
      return false;
    }
    if (connection?.hold(event, args[0])) {
      return true;
    }
    const socket = getSocket();
    if (!socket || (connection?.isOffline() && !isSentAfterReconnect(event))) {
      if (!isAutomatic(event, args[0])) {
        connection?.onBlocked();
      }
      return false;
    }
    socket.emit(event, ...args);
    return true;
  };
  return {
    /** Before something that takes a while to start (a share): true, with the notice, when it couldn't be sent */
    blockedOffline: () => {
      const offline = connection?.isOffline() ?? false;
      if (offline) {
        connection?.onBlocked();
      }
      return offline;
    },
    setName: (name: string) => emit("CMD:name", name),
    setMedia: (url: string) => emit("CMD:host", url),
    /** Clears the room's video for everyone (an empty host change; the queue is left alone) */
    stopVideo: () => emit("CMD:host", ""),
    play: () => emit("CMD:play"),
    pause: () => emit("CMD:pause"),
    seek: (time: number) => emit("CMD:seek", time),
    setPlaybackRate: (
      rate: number,
      opts?: { hold?: boolean; end?: boolean },
    ) =>
      opts
        ? emit("CMD:playbackRate", rate, opts)
        : emit("CMD:playbackRate", rate),
    setLoop: (loop: boolean) => emit("CMD:loop", loop),
    reportTime: (time: number) => emit("CMD:ts", time),
    reportDuration: (seconds: number) => emit("CMD:duration", seconds),
    sendChat: (msg: string) => emit("CMD:chat", msg),
    sendChatV2: (payload: ChatPayload) => emit("CMD:chatV2", payload),
    addReaction: (reaction: ReactionPayload) =>
      emit("CMD:addReaction", reaction),
    removeReaction: (reaction: ReactionPayload) =>
      emit("CMD:removeReaction", reaction),
    joinScreenShare: (file: boolean) => emit("CMD:joinScreenShare", { file }),
    leaveScreenShare: () => emit("CMD:leaveScreenShare"),
    setSubtitle: (url: string) => emit("CMD:subtitle", url),
    setSubtitleOffset: (offset: number) => emit("CMD:subtitleOffset", offset),
    setSubtitleTiming: (timing: {
      offset: number;
      scale: number;
      auto?: boolean;
    }) => emit("CMD:subtitleTiming", timing),
    subtitleSync: (cmd: SubtitleSyncCommand) => emit("CMD:subtitleSync", cmd),
    askHost: () => emit("CMD:askHost"),
    sponsorSkip: (uuid: string) => emit("CMD:sponsorSkip", { uuid }),
    sponsorUndo: (uuid: string) =>
      emit("CMD:sponsorSkip", { uuid, action: "undo" }),
    /** Our player reached an intro the room skips */
    episodeSkip: (id: string) => emit("CMD:episodeSkip", { id }),
    /** The Skip intro / Skip recap button */
    episodeSkipNow: (id: string) =>
      emit("CMD:episodeSkip", { id, manual: true }),
    episodeUndo: (id: string) =>
      emit("CMD:episodeSkip", { id, action: "undo" }),
    playlistNext: (endedUrl: string) => emit("CMD:playlistNext", endedUrl),
    playlistAdd: (url: string) => emit("CMD:playlistAdd", url),
    playlistAddItem: (item: PlaylistAddItem) => emit("CMD:playlistAdd", item),
    playlistPlay: (index: number, url: string) =>
      emit("CMD:playlistPlay", { index, url }),
    playlistMove: (index: number, toIndex: number, url: string) =>
      emit("CMD:playlistMove", { index, toIndex, url }),
    playlistDelete: (index: number, url: string) =>
      emit("CMD:playlistDelete", { index, url }),
    historyList: () => emit("CMD:historyList"),
    historyPlay: (id: number) => emit("CMD:historyPlay", { id }),
    historyQueue: (id: number) => emit("CMD:historyQueue", { id }),
    historyRemove: (id: number) => emit("CMD:historyRemove", { id }),
    watchlist: (cmd: WatchlistCommand) => emit("CMD:watchlist", cmd),
    setVideoMeta: (url: string, meta: VideoMeta | null) =>
      emit("CMD:videoMeta", { url, meta }),
    reportPlaybackIssue: (reason: string) =>
      emit("CMD:playbackIssue", { reason }),
    setRoomSettings: (patch: Partial<RoomSettings>) =>
      emit("CMD:roomSettings", patch),
    setSchedule: (schedule: RoomSchedule | null) =>
      emit("CMD:schedule", schedule),
    setRoomPassword: (cmd: RoomPasswordCommand) =>
      emit("CMD:roomPassword", cmd),
    kickUser: (clientId: string) =>
      emit("CMD:kickUser", { userToBeKicked: clientId }),
    deleteRoom: () => emit("CMD:deleteRoom"),
    transferHost: (clientId: string) => emit("CMD:transferHost", { clientId }),
    reportReadyState: (data: {
      ready: boolean;
      buffering?: boolean;
      time?: number;
    }) => emit("CMD:readyState", data),
    skipReadyCheck: () => emit("CMD:readyCheckSkip"),
    nextEpisode: (data: NextEpisodeCommand) => emit("CMD:nextEpisode", data),
    episodePlay: (data: EpisodePlayCommand) => emit("CMD:episodePlay", data),
    signal: (to: string, msg: SignalMessage, sharer?: boolean) =>
      emit("signalSS", { to, msg, sharer }),
    call: (cmd: CallCommand) => emit("CMD:call", cmd),
    callSignal: (to: string, toSession: string, payload: CallSignalPayload) =>
      emit("CMD:callSignal", { to, toSession, ...payload }),
    moderateCall: (clientId: string, action: CallModerationAction) =>
      emit("CMD:callModerate", { action, clientId }),
    pick: (cmd: PickCommand) => emit("CMD:pick", cmd),
  };
}

export type RoomCommands = ReturnType<typeof createRoomCommands>;

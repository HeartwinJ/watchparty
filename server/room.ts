// The Room: one watch party, its own Socket.IO namespace (/roomId). This file is the core: the room's state,
// serialize/deserialize, saving and deleting, connecting and disconnecting sockets, host changes (cmdHost) and the
// helpers every feature shares (chat lines, actors, the roster, room-control checks, the wrapped `on`/`hostOnly`).
// The CMD:* handlers live by feature in server/room/*.ts; each exports a register…Handlers(room, handlers) that the
// connection handler below calls for every socket. Fields that those modules use are public, but they're internal
// to server/room.ts and server/room/: everything else goes through the public methods.
import { Server, Socket } from "socket.io";
import type { DatabaseSync } from "node:sqlite";
import { deleteRoomData, PLATFORM_OWNER_ID, saveRoomData } from "./utils/db.ts";
import {
  normalizeSubtitleOffset,
  normalizeSubtitleScale,
} from "./utils/subtitleOffset.ts";
import { fetchYoutubeVideo } from "./utils/youtube.ts";
import { canonicalYouTubeUrl } from "./utils/youtubeUrl.ts";
import { HistoryRecorder, type PlaybackSnapshot } from "./utils/history.ts";
import { usageFor, type UsageTracker } from "./usage.ts";
import { createIssueLimiter } from "./videoMeta.ts";
import {
  createSettingsLimiter,
  DEFAULT_ROOM_SETTINGS,
  normalizeRoomSettings,
} from "./roomSettings.ts";
import { FloodLimits } from "./floodLimits.ts";
import { ReadyCheck } from "./readyCheck.ts";
import type {
  EpisodeResolver,
  NextEpisodeResolver,
} from "./addons/nextEpisode.ts";
import { IntroSkipTracker, introSkipStart } from "./introSkip.ts";
import {
  SponsorSkipTracker,
  type SponsorBlockService,
} from "./sponsorBlock.ts";
import {
  EpisodeSegmentTracker,
  type EpisodeSegmentsService,
} from "./episodeSegments.ts";
import { RoomAccess, type RoomPasswordCommand } from "./roomAccess.ts";
import { recordAudit } from "./audit.ts";
import { normalizeStoredSchedule } from "./schedule.ts";
import { nowPlayingChatLine, type NowPlayingVia } from "./nowPlaying.ts";
import { SubtitleAutoSync } from "./subtitleAutoSync.ts";
import {
  CALL_LIMITS,
  CallMembership,
  createWindowLimiter,
} from "./callState.ts";
import type { Discover } from "./addons/discover.ts";
import type { Catalog } from "./addons/catalog.ts";
import {
  GHOST_ALLOWED_EVENTS,
  GHOST_ROOM,
  isGhostConnection,
  wantsVisible,
} from "./ghost.ts";
import type { HostOnly, On, SocketHandlers } from "./room/types.ts";
import { registerChatHandlers } from "./room/chat.ts";
import { endRateHold, registerPlaybackHandlers } from "./room/playback.ts";
import { playlistAdd, registerQueueHandlers } from "./room/queue.ts";
import {
  announceSubtitleSyncEnds,
  hasSubtitleTiming,
  loadSubtitleTiming,
  registerSubtitleHandlers,
  setLoadedTiming,
} from "./room/subtitles.ts";
import {
  loadSponsorSegments,
  registerSponsorBlockHandlers,
} from "./room/sponsorBlock.ts";
import {
  loadEpisodeSegments,
  registerEpisodeSegmentHandlers,
} from "./room/episodeSegments.ts";
import {
  expireShare,
  registerScreenShareHandlers,
} from "./room/screenShare.ts";
import {
  applyRoomPassword,
  expireSchedule,
  kickPerson,
  registerRoomControlHandlers,
} from "./room/controls.ts";
import {
  createNextEpisodeController,
  registerNextEpisodeHandlers,
} from "./room/nextEpisode.ts";
import {
  applyReadyCheck,
  readyCheckContext,
  registerReadyCheckHandlers,
} from "./room/readyCheck.ts";
import {
  EPISODE_PLAY_LIMIT,
  registerEpisodeHandlers,
} from "./room/episodes.ts";
import { createPickController, registerPickHandlers } from "./room/pick.ts";
import { callSocketGone, registerCallHandlers } from "./room/call.ts";
import {
  accountsInRoom,
  HISTORY_LIST_LIMIT,
  registerHistoryHandlers,
  scheduleHistoryBroadcast,
} from "./room/history.ts";
import { recordSeriesProgress } from "./utils/seriesProgress.ts";
import {
  connectWatchlist,
  createWatchlistLimiter,
  registerWatchlistHandlers,
} from "./room/watchlist.ts";

// Extend the interface
declare module "socket.io" {
  interface Socket {
    clientId: string;
  }
}

// clientId spoof protection: clientIds are visible to everyone in the room, so the
// first connection claims it with a secret sessionId (generated and stored by the client)
// and later connections must present the same one. Kept in memory: after a restart the
// first connection re-claims it.
const SESSION_CLAIM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const sessionClaims = new Map<
  string,
  { sessionId: string; expiresAt: number }
>();
export function claimClientId(
  clientId: string,
  sessionId: string,
  now = Date.now(),
): boolean {
  const existing = sessionClaims.get(clientId);
  if (
    existing &&
    existing.expiresAt > now &&
    existing.sessionId !== sessionId
  ) {
    return false;
  }
  if (!existing && sessionClaims.size >= 50000) {
    for (const [k, v] of sessionClaims) {
      if (v.expiresAt <= now) {
        sessionClaims.delete(k);
      }
    }
  }
  sessionClaims.set(clientId, {
    sessionId,
    expiresAt: now + SESSION_CLAIM_TTL_MS,
  });
  return true;
}

export class Room {
  // Serialized state
  public video: string | null = "";
  public videoTS = 0;
  public subtitle = "";
  public playbackRate = 1;
  public paused = false;
  public loop = false;
  public chat: ChatMessage[] = [];
  public nameMap: StringDict = {};
  public pictureMap: StringDict = {};
  public playlist: PlaylistVideo[] = [];
  /** Room-wide subtitle offset in seconds (positive = later), see room/subtitles.ts */
  public subtitleOffset = 0;
  /** Room-wide subtitle time scale (frame-rate drift): shown time = original × scale + offset, see room/subtitles.ts */
  public subtitleScale = 1;
  /** AIOStreams metadata for the current video (see CMD:videoMeta) */
  public videoMeta: VideoMeta | null = null;
  /**
   * Whether the current video is an AIOStreams stream, decided on the server when the video is set
   * (`Room.isAioStream`): "Download video" (server/videoDownload.ts) only serves these. Never sent to clients.
   */
  public videoIsAioStream = false;
  /** Room-wide settings (see CMD:roomSettings) */
  public roomSettings: RoomSettings = { ...DEFAULT_ROOM_SETTINGS };
  /** Guest access: room password, on/off, epoch, revoked guests (roomAccess.ts). Only sent to room controllers. */
  public access: RoomAccess = RoomAccess.create();
  /**
   * The account that hosts the room (room controls, the room limit). Rooms from before accounts belong to the
   * platform owner. Null would mean nobody but the platform owner controls the room.
   */
  public hostUserId: string | null = PLATFORM_OWNER_ID;
  /** A scheduled watch session (room/controls.ts, schedule.ts), null = none; cleared 6 h after it starts */
  public schedule: RoomSchedule | null = null;

  // Non-serialized state (the fields without `private` are shared with the feature modules in room/)
  public roomId: string;
  public roster: User[] = [];
  public lastTsMap = Date.now();
  public tsMap: NumberDict = {};
  public io: Server;
  public socketIdMap: StringDict = {};
  private tsInterval: NodeJS.Timeout | undefined = undefined;
  /** Last activity: moved forward by the save loop while people are in the room (see persistRooms) */
  public lastUpdateTime: Date = new Date();
  /** When this Room was loaded into memory (ms) */
  public readonly loadedAt = Date.now();
  /** Set by destroy(): no more saves, emits or host changes (late async work must not recreate the namespace) */
  public destroyed = false;
  /** Called after the room deleted itself (app.ts removes it from its `rooms` Map) */
  public static onDeleted: ((roomId: string) => void) | null = null;
  /** Counts host changes, so slow async work can tell that the room moved on meanwhile */
  public hostChanges = 0;
  /**
   * "Ended" reports (CMD:playlistNext) for this URL are ignored until `until` (ms): a lagging report from before a
   * host change or an undone intro skip, when the room is now showing the same URL again (a different URL never
   * matches the current video anyway)
   */
  public ignoreEnded: { url: string | null; until: number } | null = null;
  /** Who holds Space (the room plays faster until they all let go) and the speed to go back to; null = nobody */
  public rateHold: { holders: Set<string>; rate: number } | null = null;
  /** When the share's sharer was first missing from the room (ms), see room/screenShare.ts expireShare */
  public sharerGoneSince: number | null = null;
  /** Positions reported before this time (ms) are ignored: they were sent before a seek or a new video reached the player */
  public ignoreTsUntil = 0;
  public db: DatabaseSync;
  public subtitleOffsetChatTimer: NodeJS.Timeout | undefined = undefined;
  /** How long the subtitle offset has to stay unchanged before it's announced in chat */
  public static SUBTITLE_OFFSET_CHAT_DELAY_MS = 1500;
  /** Whether everyone is the same account (open mode); set by app.ts */
  public static sharedAccount = false;
  /** How fast a person can chat, rename themselves and change the video (floodLimits.ts) */
  public floodLimits = new FloodLimits(Room.sharedAccount);
  public issueLimiter = createIssueLimiter();
  public settingsLimiter = createSettingsLimiter();
  /** CMD:schedule changes: 10 per minute per room */
  public scheduleLimiter = createSettingsLimiter({ max: 10, windowMs: 60_000 });
  /** Pending chat announcement of settings changes: who changed them and what they were before */
  public settingsChat:
    | { actorId: string; before: RoomSettings; timer: NodeJS.Timeout }
    | undefined = undefined;
  /** How long the settings have to stay unchanged before the change is announced in chat */
  public static ROOM_SETTINGS_CHAT_DELAY_MS = 1500;
  /** Watch history / continue watching (utils/history.ts) */
  public history: HistoryRecorder;
  /** The History tab: CMD:historyList per socket, and the pending REC:history to its subscribers (room/history.ts) */
  public historyLimiter = createWindowLimiter(
    HISTORY_LIST_LIMIT.max,
    HISTORY_LIST_LIMIT.windowMs,
  );
  public historyBroadcastTimer: NodeJS.Timeout | undefined = undefined;
  /** Usage for the admin page (usage.ts): sessions, watched time, plays */
  public usage: UsageTracker;
  public readyCheck = new ReadyCheck();
  /** Skip intro for the current video (introSkip.ts) */
  public introSkip = new IntroSkipTracker();
  /** SponsorBlock segments of the current YouTube video and what was skipped (sponsorBlock.ts), in memory only */
  public sponsor = new SponsorSkipTracker();
  public sponsorLimiter = createWindowLimiter(20, 10_000);
  /** Settles once the latest CMD:playlistAdd so far is in the queue (room/queue.ts takeTurn) */
  public queueTurn: Promise<void> = Promise.resolve();
  public watchlistLimiter = createWatchlistLimiter();
  /** SponsorBlock lookups (set by app.ts; null = SPONSORBLOCK_URL is off) */
  public static sponsorBlock: SponsorBlockService | null = null;
  /** Intro/recap/credits timestamps of catalog videos (episodeSegments.ts), in memory only */
  public episodes = new EpisodeSegmentTracker();
  public episodeLimiter = createWindowLimiter(20, 10_000);
  /** IntroDB / TheIntroDB / AniSkip lookups (app.ts; null when every provider is off) */
  public static episodeSegments: EpisodeSegmentsService | null = null;
  /** Room auto-sync of subtitles: who computes it, whether the result may be applied (subtitleAutoSync.ts) */
  public subtitleSync = new SubtitleAutoSync();
  /** How long a voice call member whose socket dropped stays in the call (tests shorten it) */
  public static CALL_GRACE_MS = CALL_LIMITS.graceMs;
  /** Voice call membership (callState.ts), in memory only: separate from the roster, never serialized */
  public call = new CallMembership({ graceMs: Room.CALL_GRACE_MS });
  /** clientId → socket.data of who joined the call with it, so a kick finds every tab, reconnecting ones too */
  public callPeople = new Map<string, Record<string, unknown>>();
  public callExpiryTimer: NodeJS.Timeout | undefined = undefined;
  public callCommandLimiter = createWindowLimiter(
    CALL_LIMITS.commandMax,
    CALL_LIMITS.commandWindowMs,
  );
  public callSignalLimiter = createWindowLimiter(
    CALL_LIMITS.signalMax,
    CALL_LIMITS.signalWindowMs,
  );
  /** Ghost spectate (ghost.ts): set by app.ts from GHOST_SPECTATE, and only while auth is on */
  public static ghostSpectate = false;
  /**
   * Loaded by a ghost's connection and no one visible has connected since: unloading it logs nothing either
   * (app.ts sets it, a visible connection clears it)
   */
  public quiet = false;
  /** Next-episode lookups (set by app.ts when AIOStreams is configured) */
  public static nextEpisodeResolver: NextEpisodeResolver | null = null;
  /** The episode list's stream lookups (set by app.ts when AIOStreams is configured) */
  public static episodeResolver: EpisodeResolver | null = null;
  public episodePlayLimiter = createWindowLimiter(
    EPISODE_PLAY_LIMIT.max,
    EPISODE_PLAY_LIMIT.windowMs,
  );
  /** Counts the episode list's plays: only the latest one still being looked up starts */
  public episodePlays = 0;
  /**
   * Whether a URL is an AIOStreams stream (handed out by AIOStreams recently; see addons/routes.ts). Set by
   * app.ts; without it (tests, no AIOStreams) nothing is.
   */
  public static isAioStream: ((url: string) => boolean) | null = null;
  private static aioStream = (url: string | null) =>
    Boolean(url) && (Room.isAioStream?.(url!) ?? false);
  /**
   * Whether an account may become a room's host (CMD:transferHost): null when it may, else the message for the
   * person transferring (disabled account, room limit). Set in app.ts; without it (tests) anyone may.
   */
  public static hostPolicy: ((userId: string) => string | null) | null = null;
  /**
   * An account's visible socket joined this room (Home's "Recently joined", utils/accountRooms.ts). Set in app.ts
   * when accounts are on; never called for ghosts or anonymous guests.
   */
  public static onAccountJoin:
    ((userId: string, roomId: string) => void) | null = null;
  /** Pick together's catalogs (set by app.ts; without them a session only has the room's queue and history) */
  public static pickServices: { discover: Discover; catalog: Catalog } | null =
    null;
  /** Pick together (pickController.ts, wired in room/pick.ts): in memory only */
  public pick = createPickController(this);
  /** The next-episode card (nextEpisodeController.ts, wired in room/nextEpisode.ts) */
  public nextEpisode = createNextEpisodeController(this);

  constructor(
    io: Server,
    db: DatabaseSync,
    roomId: string,
    roomData?: string | null | undefined,
    /** The stored lastUpdateTime (ms) of a room loaded from the database, so loading it doesn't count as activity */
    lastUpdateTime?: number,
  ) {
    this.roomId = roomId;
    this.io = io;
    this.db = db;
    if (lastUpdateTime !== undefined && Number.isFinite(lastUpdateTime)) {
      this.lastUpdateTime = new Date(lastUpdateTime);
    }
    this.history = new HistoryRecorder(db, roomId, {
      lookupYoutube: fetchYoutubeVideo,
      // Each signed-in person in the room keeps their own place in a series (utils/seriesProgress.ts)
      onWrite: (write) => {
        if (write.meta) {
          recordSeriesProgress(this.db, accountsInRoom(this), {
            ...write,
            meta: write.meta,
          });
        }
      },
      onChange: () => scheduleHistoryBroadcast(this),
    });
    this.usage = usageFor(db);

    if (roomData) {
      if (!this.deserialize(roomData)) {
        // A room from before room passwords just got one generated: persist it right away
        this.saveRoom();
      }
    }
    this.sponsor.reset(this.video);
    loadSponsorSegments(this);
    this.episodes.reset(this.video);
    loadEpisodeSegments(this);

    this.tsInterval = setInterval(async () => {
      // console.log(roomId, this.video, this.roster, this.tsMap, this.nameMap);
      // Clean up the data of users who aren't in the room anymore
      const memberIds = this.roster.map((p) => p.id);
      Object.keys(this.tsMap).forEach((key) => {
        if (!memberIds.includes(key)) {
          delete this.tsMap[key];
        }
      });
      if (this.video) {
        this.lastTsMap = Date.now();
        io.of(roomId).emit("REC:tsMap", this.tsMap);
      }
      if (this.roster.length) {
        this.history.tick(this.historySnapshot());
      }
      this.usage.tick(roomId, Boolean(this.video) && !this.paused);
      applyReadyCheck(this, this.readyCheck.tick(Date.now(), memberIds));
      // Auto-sync claims that never sent a result: announce the end so "X is syncing…" clears everywhere
      announceSubtitleSyncEnds(this, this.subtitleSync.expireStale(Date.now()));
      this.pick.tick();
      expireSchedule(this);
      expireShare(this, Date.now());
    }, 1000);

    // clientId identifies a user within rooms (chat, names, signaling). See claimClientId.
    io.of(roomId).use(async (socket, next) => {
      try {
        const clientId = socket.handshake.query?.clientId;
        const sessionId = socket.handshake.auth.sessionId;
        if (typeof clientId !== "string") {
          next(new Error("Invalid clientId type"));
          return;
        }
        // validate clientId is UUID, prevents prototype pollution
        if (!isValidUUID(clientId)) {
          next(new Error("Invalid clientId format"));
          return;
        }
        if (
          typeof sessionId !== "string" ||
          sessionId.length < 16 ||
          sessionId.length > 200
        ) {
          next(new Error("Missing or invalid sessionId"));
          return;
        }
        if (
          isGhostConnection({
            enabled: Room.ghostSpectate,
            platformOwner: socket.data?.platformOwner,
            userId: socket.data?.userId,
            hostUserId: this.hostUserId,
            visible: wantsVisible(socket.handshake.query),
          })
        ) {
          // Invisible (ghost.ts): no clientId claim, socketIdMap or roster entry, so a visible session of the same
          // person is neither refused nor disconnected, and nothing shows that anyone joined
          socket.data.ghost = true;
          socket.join(GHOST_ROOM);
          next();
          return;
        }
        if (!claimClientId(clientId, sessionId)) {
          next(new Error("Incorrect sessionId"));
          return;
        }

        // Disconnect other sockets with this clientId
        if (this.socketIdMap[clientId]) {
          io.of(roomId).sockets.get(this.socketIdMap[clientId])?.disconnect();
        }
        // Keep track of the current socketID associated with this client (only used for signaling and kicking)
        this.socketIdMap[clientId] = socket.id;
        if (!this.roster.find((user) => user.id === clientId)) {
          this.roster.push({ id: clientId });
        }

        next();
      } catch (e) {
        // Refuse the connection instead of leaving it hanging
        console.warn("socket auth failed for room %s:", this.roomId, e);
        next(new Error("Internal error"));
      }
    });
    io.of(roomId).on("connection", async (socket: Socket) => {
      const clientId = socket.handshake.query?.clientId;
      if (typeof clientId !== "string") {
        // We already validated in middleware above, this is just to satisfy TS
        return;
      }

      const ghost = this.isGhost(socket);
      if (ghost) {
        // Only this socket learns it's a ghost (the room page goes view-only)
        const info: GhostInfo = { active: true };
        socket.emit("REC:ghost", info);
      } else {
        this.quiet = false;
        const userId = socket.data?.userId;
        if (typeof userId === "string") {
          try {
            Room.onAccountJoin?.(userId, roomId);
          } catch (e) {
            console.warn("failed to record a join of room %s:", roomId, e);
          }
        }
        // Joining mid-play may pause the room first (ready check), so REC:host already says paused
        applyReadyCheck(
          this,
          this.readyCheck.join(clientId, readyCheckContext(this)),
        );
      }
      socket.emit("REC:host", this.getHostState());
      socket.emit("REC:nameMap", this.nameMap);
      socket.emit("REC:pictureMap", this.pictureMap);
      socket.emit("REC:tsMap", this.tsMap);
      socket.emit("chatinit", this.chat);
      socket.emit("playlist", this.playlist);
      socket.emit("REC:videoMeta", this.videoMeta);
      socket.emit("REC:roomSettings", this.roomSettings);
      this.emitRoomAccess(socket);
      this.emitRoomHost(socket);
      socket.emit("REC:readyCheck", this.readyCheck.getState());
      socket.emit("REC:nextEpisode", this.nextEpisode.snapshot());
      socket.emit("REC:pick", this.pick.snapshot());
      socket.emit("REC:sponsorSegments", this.sponsor.snapshot());
      socket.emit("REC:episodeSegments", this.episodes.snapshot());
      if (!ghost) {
        // The account's own Watch later list (guests have none)
        connectWatchlist(this, socket);
      }
      socket.emit("REC:schedule", this.schedule);
      if (!ghost) {
        // Ghosts never see the call (and the roster didn't change)
        socket.emit("REC:callState", this.call.snapshot());
        io.of(roomId).emit("roster", this.getRosterForApp());
        // Back in a Pick together session: their cards again
        this.pick.connected(clientId);
      }
      // Skips ghosts on its own
      this.usage.join(roomId, socket, this.nameMap[clientId]);

      socket.clientId = clientId;
      // Handlers run on untrusted input and are registered through the wrapped `on` (see socketHandlers), so errors
      // are contained and ghosts only reach GHOST_ALLOWED_EVENTS. Each feature registers its own (room/*.ts).
      const handlers = this.socketHandlers(socket, ghost);
      registerChatHandlers(this, handlers);
      registerPlaybackHandlers(this, handlers);
      registerQueueHandlers(this, handlers);
      registerWatchlistHandlers(this, handlers);
      registerSubtitleHandlers(this, handlers);
      registerSponsorBlockHandlers(this, handlers);
      registerEpisodeSegmentHandlers(this, handlers);
      registerScreenShareHandlers(this, handlers);
      registerRoomControlHandlers(this, handlers);
      registerNextEpisodeHandlers(this, handlers);
      registerEpisodeHandlers(this, handlers);
      registerReadyCheckHandlers(this, handlers);
      registerPickHandlers(this, handlers);
      registerCallHandlers(this, handlers);
      registerHistoryHandlers(this, handlers);
      handlers.on("disconnect", () => this.onDisconnect(socket));
    });
  }

  /**
   * The wrapped `on` and `hostOnly` for one socket. `on` contains any throw/rejection, so one bad message can't crash
   * the whole process (and every room with it). Ghosts are read-only: only GHOST_ALLOWED_EVENTS reach a handler, so
   * every new command is blocked for them by default (their disconnect is ignored too: they were never in the roster
   * or the call). `hostOnly`: room controls are for the room's host and the platform owner only (socket.data is set by
   * the namespace auth middleware, admitRoomSockets in utils/roomAuth.ts; anyone else, and unknown sockets, are
   * refused).
   */
  private socketHandlers = (socket: Socket, ghost: boolean): SocketHandlers => {
    const on: On = (event, handler) => {
      if (ghost && !GHOST_ALLOWED_EVENTS.has(event)) {
        return;
      }
      socket.on(event, async (...args: any[]) => {
        try {
          await handler(...args);
        } catch (e) {
          console.warn("[%s] handler failed:", event, e);
        }
      });
    };
    const hostOnly: HostOnly = (handler) => (data) => {
      if (!this.canControl(socket)) {
        socket.emit("errorMessage", "Only the room's host can do that.");
        return;
      }
      return handler(data);
    };
    return { socket, on, hostOnly };
  };

  public serialize = () => {
    // Get the set of IDs with messages in chat
    // Only serialize roster and picture ID for those people, to save space
    const chatIDs = new Set(this.chat.map((msg) => msg.id));
    const abbrNameMap: StringDict = {};
    Object.keys(this.nameMap).forEach((id) => {
      if (chatIDs.has(id)) {
        abbrNameMap[id] = this.nameMap[id];
      }
    });
    const abbrPictureMap: StringDict = {};
    Object.keys(this.pictureMap).forEach((id) => {
      if (chatIDs.has(id)) {
        abbrPictureMap[id] = this.pictureMap[id];
      }
    });
    return JSON.stringify({
      video: this.video,
      videoTS: this.videoTS,
      subtitle: this.subtitle,
      // 2x while someone holds Space isn't the room's speed
      playbackRate: this.rateHold?.rate ?? this.playbackRate,
      paused: this.paused,
      chat: this.chat,
      nameMap: abbrNameMap,
      pictureMap: abbrPictureMap,
      playlist: this.playlist,
      loop: this.loop,
      subtitleOffset: this.subtitleOffset,
      subtitleScale: this.subtitleScale,
      videoMeta: this.videoMeta,
      videoIsAioStream: this.videoIsAioStream,
      roomSettings: this.roomSettings,
      access: this.access.serialize(),
      hostUserId: this.hostUserId,
      schedule: this.schedule,
    });
  };

  /** Returns whether the stored data had room access data (rooms from before room passwords don't) */
  private deserialize = (roomData: string): boolean => {
    const roomObj = JSON.parse(roomData);
    this.video = roomObj.video;
    this.videoTS = roomObj.videoTS;
    if (roomObj.subtitle) {
      this.subtitle = roomObj.subtitle;
    }
    if (roomObj.paused) {
      this.paused = roomObj.paused;
    }
    if (roomObj.chat) {
      this.chat = roomObj.chat;
    }
    if (roomObj.nameMap) {
      this.nameMap = roomObj.nameMap;
    }
    if (roomObj.pictureMap) {
      this.pictureMap = roomObj.pictureMap;
    }
    if (roomObj.playlist) {
      this.playlist = roomObj.playlist;
    }
    // `watchlist` (the old per-room Watch later list) moved to the host's account list in migration 11: ignored
    if (roomObj.playbackRate) {
      this.playbackRate = roomObj.playbackRate;
    }
    if (roomObj.loop) {
      this.loop = roomObj.loop;
    }
    this.subtitleOffset = normalizeSubtitleOffset(roomObj.subtitleOffset) ?? 0;
    this.subtitleScale = normalizeSubtitleScale(roomObj.subtitleScale) ?? 1;
    if (roomObj.videoMeta) {
      this.videoMeta = roomObj.videoMeta;
    }
    // Rooms saved before it was stored: ask again (counts only if AIOStreams handed the URL out since the restart)
    this.videoIsAioStream =
      typeof roomObj.videoIsAioStream === "boolean"
        ? roomObj.videoIsAioStream
        : Room.aioStream(this.video);
    this.roomSettings = normalizeRoomSettings(roomObj.roomSettings);
    this.subtitleSync.reset(this.video, hasSubtitleTiming(this));
    this.access = RoomAccess.from(roomObj.access);
    // Old rooms have none; one that's over is dropped
    this.schedule = normalizeStoredSchedule(roomObj.schedule);
    // Rooms from before accounts belong to the platform owner
    const hostUserId: string =
      typeof roomObj.hostUserId === "string" && roomObj.hostUserId
        ? roomObj.hostUserId
        : PLATFORM_OWNER_ID;
    this.hostUserId = hostUserId;
    // Rooms saved when a kick could still lock the host out
    this.access.restoreUser(hostUserId);
    return Boolean(roomObj.access);
  };

  public saveRoom = () => {
    if (this.destroyed) {
      return;
    }
    try {
      saveRoomData(
        this.db,
        this.roomId,
        this.serialize(),
        Number(this.lastUpdateTime ?? new Date()),
        this.hostUserId ?? PLATFORM_OWNER_ID,
      );
    } catch (e) {
      console.warn("failed to save room %s:", this.roomId, e);
    }
  };

  /**
   * Deletes the room for good (CMD:deleteRoom from the host, DELETE /rooms/:roomId, the inactivity sweep): removes
   * its database rows (room + watch history), tells everyone connected (`REC:roomDeleted {by}`), disconnects them,
   * destroys the Room and calls Room.onDeleted so the server forgets it. The link 404s afterwards.
   */
  public deleteRoom = (
    by: PlaybackActor | null,
    audit: { actorId?: string | null; reason?: string } = {},
  ): boolean => {
    if (this.destroyed) {
      return false;
    }
    try {
      deleteRoomData(this.db, this.roomId);
    } catch (e) {
      console.warn("failed to delete room %s:", this.roomId, e);
      return false;
    }
    recordAudit(this.db, {
      kind: "room.deleted",
      actorId: audit.actorId ?? null,
      roomId: this.roomId,
      detail: audit.reason ?? (this.roomSettings.title || null),
    });
    const ns = this.io.of(this.roomId);
    const info: RoomDeletedInfo = { by };
    ns.emit("REC:roomDeleted", info);
    ns.disconnectSockets();
    this.destroy();
    Room.onDeleted?.(this.roomId);
    return true;
  };

  /** Removes a person from the room like the host's Remove (the admin page). False when they aren't in it. */
  public kick = (clientId: string, actorId: string | null): boolean =>
    kickPerson(this, clientId, actorId);

  /** This room's history was changed from outside (the /history routes): open History tabs get the new list */
  public historyChanged = () => scheduleHistoryBroadcast(this);

  /** Applies a room password command for the admin page (a chat line without a person) */
  public applyPassword = (
    cmd: RoomPasswordCommand,
    clientId: string,
    actorId: string | null,
  ) => applyRoomPassword(this, cmd, clientId, actorId);

  /**
   * What the admin page shows about a loaded room: who's in it (never ghosts), the call size, whether the password
   * is on and where the video is. Never the password or the video's URL.
   */
  public adminSnapshot = () => ({
    members: this.getRosterForApp().map((u) => ({
      clientId: u.id,
      name: this.nameMap[u.id] || null,
      account: Boolean(u.isAccount),
      host: Boolean(u.isHost),
    })),
    inCall: this.call.snapshot().members.length,
    passwordEnabled: this.access.enabled,
    position: this.video ? Math.max(0, this.videoTS) : null,
    duration: this.video ? this.history.durationOf(this.video) : null,
  });

  public destroy = () => {
    this.destroyed = true;
    this.usage.closeRoom(this.roomId);
    // Unloaded with only ghosts left (persistRooms): let them go rather than leave them on a dead namespace
    this.io._nsps.get(this.roomId)?.disconnectSockets(true);
    if (this.tsInterval) {
      clearInterval(this.tsInterval);
    }
    clearTimeout(this.subtitleOffsetChatTimer);
    clearTimeout(this.settingsChat?.timer);
    clearTimeout(this.callExpiryTimer);
    clearTimeout(this.historyBroadcastTimer);
    // Unregister the namespace so it doesn't linger (or get duplicated on reload)
    this.io._nsps.delete(this.roomId);
  };

  public getSharerId = (): string => {
    let sharerId = "";
    if (this.video?.startsWith("screenshare://")) {
      sharerId = this.video?.slice("screenshare://".length).split("@")[0];
    } else if (this.video?.startsWith("fileshare://")) {
      sharerId = this.video?.slice("fileshare://".length).split("@")[0];
    }
    return sharerId;
  };

  public getRosterForApp = (): User[] => {
    return this.roster.map((p) => {
      const userId = this.socketOf(p.id)?.data?.userId;
      return {
        ...p,
        isScreenShare: p.id === this.getSharerId(),
        isAccount: typeof userId === "string",
        isHost: typeof userId === "string" && userId === this.hostUserId,
      };
    });
  };

  /** The current socket of a person in the room (none once it's deleted: io.of() would recreate its namespace) */
  public socketOf = (clientId: string): Socket | undefined =>
    this.destroyed
      ? undefined
      : this.io.of(this.roomId).sockets.get(this.socketIdMap[clientId]);

  public historySnapshot = (): PlaybackSnapshot => ({
    video: this.video,
    meta: this.videoMeta,
    position: this.videoTS,
    paused: this.paused,
  });

  /** Starts a new room on a video, paused at `position` (POST /createRoom preload, POST /history/:id/resume) */
  public preloadVideo = (
    video: string,
    meta: VideoMeta | null = null,
    position = 0,
    /** The readable title, for usage */
    name?: string | null,
  ) => {
    const url = canonicalYouTubeUrl(video);
    this.video = url;
    this.videoIsAioStream = Room.aioStream(this.video);
    this.videoMeta = meta;
    this.videoTS = position;
    this.paused = true;
    setLoadedTiming(this, loadSubtitleTiming(this, url, meta));
    this.subtitleSync.reset(url, hasSubtitleTiming(this));
    this.sponsor.reset(this.video);
    this.episodes.reset(this.video);
    this.usage.play(this.roomId, url, meta, null, name);
    loadSponsorSegments(this);
    loadEpisodeSegments(this);
  };

  public getHostState = (): HostState => {
    return {
      video: this.video ?? "",
      videoTS: this.videoTS,
      subtitle: this.subtitle,
      playbackRate: this.playbackRate,
      paused: this.paused,
      loop: this.loop,
      subtitleOffset: this.subtitleOffset,
      subtitleScale: this.subtitleScale,
    };
  };

  /**
   * Changes the room's video. `socket` is who chose it (chat: "Alex changed the video to …"); without one, `auto`
   * says why it changed on its own (the queue advanced, the next episode started), which posts a `nowPlaying` chat
   * line without a person. "" leaves the room without a video ("Alex stopped the video"); the queue stays as it is.
   */
  public cmdHost = (
    socket: Socket | null,
    data: string,
    meta: VideoMeta | null = null,
    auto?: {
      via: NowPlayingVia;
      name?: string | null;
      /** Seconds, when the queue item knows it (YouTube); a too-short video isn't skipped into */
      duration?: number;
    },
    /** `start`: begin here (seconds) instead of 0 or past the intro */
    opts: { start?: number } = {},
  ) => {
    if ((data && data.length > 50000) || this.destroyed) {
      return;
    }
    this.hostChanges++;
    const hadVideo = Boolean(this.video);
    this.history.beforeHostChange(this.historySnapshot());
    // A late "ended" for the previous video only matters when the new video is the same URL
    this.ignoreEnded = { url: this.video, until: Date.now() + 1000 };
    this.video = data;
    this.videoIsAioStream = Room.aioStream(data);
    this.videoMeta = meta;
    // From the beginning, or past the intro when the room skips intros (the room's start time is authoritative:
    // every client seeks to REC:host's videoTS)
    // (Pick together's "Continue" cards start where the room left off instead)
    const skipped =
      opts.start === undefined
        ? introSkipStart({
            skipIntro: this.roomSettings.skipIntro
              ? this.roomSettings.skipIntroFallback
              : 0,
            video: data,
            knownDuration: auto?.duration,
          })
        : 0;
    this.videoTS = opts.start ?? skipped;
    this.introSkip.start(data, skipped);
    this.history.setIntroSkip(data, skipped);
    this.paused = false;
    this.subtitle = "";
    // Not announced yet, and it was about the previous video
    clearTimeout(this.subtitleOffsetChatTimer);
    this.loop = false;
    this.playbackRate = 1;
    this.rateHold = null;
    this.sharerGoneSince = null;
    setLoadedTiming(this, loadSubtitleTiming(this, data, meta));
    this.subtitleSync.reset(data, hasSubtitleTiming(this));
    this.sponsor.reset(data);
    this.episodes.reset(data);
    applyReadyCheck(this, this.readyCheck.reset(Date.now()));
    this.tsMap = {};
    this.ignoreTsUntil = Date.now() + 1000;
    this.nextEpisode.reset();
    this.usage.play(this.roomId, data, meta, socket, auto?.name);
    this.io.of(this.roomId).emit("REC:tsMap", this.tsMap);
    this.io.of(this.roomId).emit("REC:host", this.getHostState());
    this.io.of(this.roomId).emit("REC:videoMeta", this.videoMeta);
    if (skipped > 0) {
      const info: IntroSkipInfo = { seconds: skipped };
      this.io.of(this.roomId).emit("REC:introSkip", info);
    }
    loadSponsorSegments(this);
    loadEpisodeSegments(this);
    if (socket && (data || hadVideo)) {
      const chatMsg = { id: socket.clientId, cmd: "host", msg: data };
      this.addChatMessage(socket, chatMsg);
    } else if (!socket && data && auto) {
      this.addChatMessage(
        null,
        nowPlayingChatLine(auto.via, data, meta, auto.name),
      );
    }
    // Resend the roster (updates screenshare state etc)
    this.io.of(this.roomId).emit("roster", this.getRosterForApp());
    // Playing what Pick together picked ends the session
    this.pick.hostChanged();
  };

  public addChatMessage = (socket: Socket | null, chatMsg: ChatMessageBase) => {
    const chatWithTime: ChatMessage = {
      ...chatMsg,
      timestamp: new Date().toISOString(),
      videoTS: socket?.clientId ? this.tsMap[socket.clientId] : undefined,
    };
    this.chat.push(chatWithTime);
    this.chat = this.chat.splice(-100);
    this.io.of(this.roomId).emit("REC:chat", chatWithTime);
  };
  /** Adds a URL to the queue (POST /createRoom's playlist; CMD:playlistAdd goes through room/queue.ts too) */
  public playlistAdd = (
    socket: Socket | null,
    data: string,
    extra?: { name: string | null; img: string | null; meta: VideoMeta | null },
  ) => playlistAdd(this, socket, data, extra);

  /** Who sent a play/pause, so the others can show "Alex paused" (older clients ignore the extra argument) */
  public getActor = (socket: Socket): PlaybackActor => ({
    id: socket.clientId,
    name: this.nameMap[socket.clientId],
  });

  private onDisconnect = (socket: Socket) => {
    const { clientId } = socket;
    this.usage.leave(socket.id);
    if (this.destroyed) {
      // The room was deleted: io.of() would recreate its namespace
      return;
    }
    callSocketGone(this, socket);
    // Disconnecting socket is the current one
    if (socket.id === this.socketIdMap[clientId]) {
      let index = this.roster.findIndex((user) => user.id === clientId);
      if (index > -1) {
        this.roster.splice(index, 1);
      }
      this.io.of(this.roomId).emit("roster", this.getRosterForApp());
      delete this.tsMap[clientId];
      delete this.socketIdMap[clientId];
      applyReadyCheck(this, this.readyCheck.leave(clientId, Date.now()));
      endRateHold(this, clientId);
      announceSubtitleSyncEnds(this, this.subtitleSync.leave(clientId));
      this.pick.disconnected(clientId);
    }
    // Keep namemap/picturemap so old chat messages still render correctly after disconnect
    // When serializing we only write values with messages in chat
    // This will keep growing in memory until the room is unloaded
  };

  // --- Host and room controls (the CMD:* handlers are in room/controls.ts) ---

  /** The room's host (by account) */
  private isHost = (socket: Socket) =>
    typeof socket.data?.userId === "string" &&
    socket.data.userId === this.hostUserId;

  /** Room controls: the host and the platform owner. Fail-closed: anything else in socket.data is refused. */
  public canControl = (socket: Socket) =>
    socket.data?.platformOwner === true || this.isHost(socket);

  /** REC:roomHost: whether this socket is the host / may use the room controls */
  private emitRoomHost = (socket: Socket) => {
    const info: RoomHostInfo = {
      isHost: this.isHost(socket),
      canControl: this.canControl(socket),
    };
    socket.emit("REC:roomHost", info);
  };

  /**
   * Makes an account the host, after the caller checked it may be (CMD:transferHost, the admin page): saves the room
   * and sends everyone the roster, REC:roomHost and REC:roomAccess (the password follows the host). Lifts their kick,
   * if they had one. No chat line.
   */
  public setHost = (userId: string) => {
    if (this.destroyed) {
      return;
    }
    this.hostUserId = userId;
    // Nobody is locked out of a room they host
    this.access.restoreUser(userId);
    this.saveRoom();
    const ns = this.io.of(this.roomId);
    ns.emit("roster", this.getRosterForApp());
    for (const s of ns.sockets.values()) {
      this.emitRoomHost(s);
      this.emitRoomAccess(s);
    }
  };

  /** An invisible, read-only platform owner (ghost.ts) */
  private isGhost = (socket: Socket) => socket.data?.ghost === true;

  /** REC:roomAccess: the host (and platform owner) get the password, everyone else only whether one is required */
  public emitRoomAccess = (socket: Socket) => {
    const info: RoomAccessInfo = this.canControl(socket)
      ? { enabled: this.access.enabled, password: this.access.password }
      : { enabled: this.access.enabled };
    socket.emit("REC:roomAccess", info);
  };
}

function isValidUUID(id: string) {
  return /^[0-9A-F]{8}-[0-9A-F]{4}-[4][0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/i.test(
    id,
  );
}

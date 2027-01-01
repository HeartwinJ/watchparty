import defaultConfig from "./config.ts";
import fs from "node:fs";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import compression from "compression";
import cors from "cors";
import https from "node:https";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { Server, type Socket } from "socket.io";
import {
  fetchYoutubeVideo,
  parseYoutubeQuery,
  searchYoutube,
  youtubePlaylist,
  expandYouTubeLink,
} from "./utils/youtube.ts";
import { Room } from "./room.ts";
import { removeFromCall } from "./room/call.ts";
import {
  isGhostConnection,
  parseGhostSpectate,
  wantsVisible,
} from "./ghost.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  countHostedRooms,
  getRoom,
  getRoomHost,
  getSubtitle,
  insertRoom,
  openDatabase,
  PLATFORM_OWNER_ID,
  pruneSubtitles,
  saveSubtitle,
} from "./utils/db.ts";
import { makeRoomName, makeUserName } from "./utils/moniker.ts";
import { assertPublicUrl, limitBody, safeFetch } from "./utils/ssrf.ts";
import {
  PROXY_PLAYLIST_MAX_BYTES,
  proxyVodSegments,
} from "./utils/hlsProxy.ts";
import { createAuth, type Account } from "./utils/auth.ts";
import { createAdminRouter } from "./utils/adminRoutes.ts";
import { storageInfo } from "./utils/backups.ts";
import {
  effectiveRoomLimit,
  getUserById,
  parseRoomLimit,
} from "./utils/users.ts";
import { pruneAudit, recordAudit } from "./audit.ts";
import { createVideoDownloadRouter } from "./videoDownload.ts";
import { createHealth, type IntegrationDef } from "./health.ts";
import { admitRoomSockets, createRoomAuth } from "./utils/roomAuth.ts";
import {
  SESSION_COOKIE,
  createRateLimiter,
  limitKey,
  parseCookies,
} from "./utils/session.ts";
import { isOwnOrigin, type TrustsProxy } from "./utils/socketOrigin.ts";
import { createIceServerProvider } from "./utils/iceServers.ts";
import { createAddonRouter, createAddonServices } from "./addons/routes.ts";
import { createExploreRouter } from "./explore.ts";
import { CINEMETA_URL, KITSU_URL } from "./addons/catalog.ts";
import {
  createSponsorBlock,
  SPONSORBLOCK_URL,
  sponsorBlockUrl,
} from "./sponsorBlock.ts";
import {
  ANISKIP_URL,
  createEpisodeSegments,
  INTRODB_URL,
  KITSU_API_URL,
  segmentsProviderUrl,
  THEINTRODB_URL,
} from "./episodeSegments.ts";
import { routeFetch } from "./addons/http.ts";
import {
  createHistoryRouter,
  type OpenRoomResult,
} from "./utils/historyRoutes.ts";
import { subtitleOffsetKey } from "./utils/subtitleOffset.ts";
import { createWatchlistRouter } from "./utils/watchlistRoutes.ts";
import { listWatchlist } from "./utils/watchlistStore.ts";
import {
  createMyRoomsRouter,
  recordAccountRoom,
} from "./utils/accountRooms.ts";
import {
  parseMaxIdleDays,
  deleteStoredRoom,
  persistRooms,
  sweepInactiveRooms,
} from "./roomLifecycle.ts";
import { pruneUsage, usageFor } from "./usage.ts";
import { pruneEndedSessions } from "./utils/endedSessions.ts";
import { createPasswordResetRouter } from "./utils/passwordResets.ts";
import {
  openSubtitlesError,
  openSubtitlesHeaders,
} from "./utils/opensubtitles.ts";
import { NO_SPA_FALLBACK, staticCacheControl } from "./utils/staticFiles.ts";

export type AppConfig = typeof defaultConfig;

const SUBTITLE_TTL_MS = 24 * 60 * 60 * 1000;
/** Subtitle uploads per address in 10 minutes (choosing one from the search is an upload too) */
export const SUBTITLE_UPLOADS_MAX = 100;
/** The biggest subtitle file taken from OpenSubtitles (text; big styled ones are a few MB) */
export const SUBTITLE_DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Builds the HTTP server, Socket.IO and every route without listening or starting timers (server.ts does that), so
 * tests can drive the real routes. `db` defaults to $DATA_DIR/watchparty.db.
 */
export function createApp(
  opts: { config?: AppConfig; db?: DatabaseSync } = {},
) {
  const config = opts.config ?? defaultConfig;
  const isDev = config.NODE_ENV === "development";
  const db =
    opts.db ?? openDatabase(path.resolve(config.DATA_DIR, "watchparty.db"));

  // Accounts (platform owner from ADMIN_USERNAME/ADMIN_PASSWORD, members from invites), see utils/auth.ts
  const auth = createAuth({
    db,
    adminUsername: String(config.ADMIN_USERNAME ?? ""),
    adminPassword: String(config.ADMIN_PASSWORD ?? ""),
    sessionSecret: config.SESSION_SECRET,
  });
  const maxRoomsPerUser = parseRoomLimit(config.MAX_ROOMS_PER_USER);
  /**
   * The room limit `user` has reached, or null while they may host another room (the platform owner: always). An
   * account's own limit (set on the admin page) replaces MAX_ROOMS_PER_USER.
   */
  const roomLimitReached = (user: {
    id: string;
    platformOwner: boolean;
  }): number | null => {
    if (user.platformOwner) {
      return null;
    }
    const limit = effectiveRoomLimit(getUserById(db, user.id), maxRoomsPerUser);
    return limit > 0 && countHostedRooms(db, user.id) >= limit ? limit : null;
  };
  const iceServers = createIceServerProvider({
    keyId: config.CF_TURN_KEY_ID,
    apiToken: config.CF_TURN_API_TOKEN,
  });

  const app = express();
  app.set("trust proxy", config.TRUST_PROXY);
  app.disable("x-powered-by");
  let server: https.Server | http.Server;
  if (config.SSL_KEY_FILE && config.SSL_CRT_FILE) {
    const key = fs.readFileSync(config.SSL_KEY_FILE);
    const cert = fs.readFileSync(config.SSL_CRT_FILE);
    server = https.createServer({ key: key, cert: cert }, app);
  } else {
    server = new http.Server(app);
  }

  const rooms = new Map<string, Room>();
  // A room that deleted itself (CMD:deleteRoom, DELETE /rooms/:roomId, the inactivity sweep) is forgotten
  Room.onDeleted = (roomId) => rooms.delete(roomId);

  // Home's "Recently joined" (utils/accountRooms.ts). Not in open mode, where everyone is the same account.
  Room.onAccountJoin = auth.authRequired
    ? (userId, roomId) => recordAccountRoom(db, userId, roomId)
    : null;

  // Limits per person go by browser when everyone is the same account
  Room.sharedAccount = !auth.authRequired;

  // Ghost spectate (ghost.ts): never in open mode, where everyone is the platform owner
  Room.ghostSpectate =
    parseGhostSpectate(config.GHOST_SPECTATE) && auth.authRequired;

  /**
   * The room with namespace id `key` ("/name"), loaded from SQLite if it isn't in memory. Undefined if unknown.
   * `quiet(room)`: whether this load is for a ghost's connection, which must not be logged.
   */
  function loadRoom(
    key: string,
    quiet?: (room: Room) => boolean,
  ): Room | undefined {
    let room = rooms.get(key);
    if (room) {
      return room;
    }
    try {
      const row = getRoom(db, key);
      if (row) {
        // Keep the stored lastUpdateTime: loading a room (join screen, info lookup) isn't activity
        room = new Room(io, db, key, row.data, row.lastUpdateTime);
        rooms.set(key, room);
        room.quiet = quiet?.(room) ?? false;
        if (!room.quiet) {
          console.log("loading room %s into memory", key);
        }
      }
    } catch (e) {
      // Not the message: JSON.parse quotes the stored data, which has the room's password and video URL
      console.warn(
        "failed to load room %s:",
        key,
        e instanceof Error ? e.name : "error",
      );
    }
    return room;
  }

  // Accounts (sessions) vs anonymous room guests (per-room password grants), see utils/roomAuth.ts
  const roomAuth = createRoomAuth({
    auth,
    guestKey: auth.guestKey,
    getRoom: (roomId) => {
      const room = loadRoom(roomId);
      return room
        ? {
            access: room.access,
            title: room.roomSettings.title,
            schedule: room.schedule,
          }
        : undefined;
    },
    audit: (event) => recordAudit(db, event),
  });
  // Signed-in accounts: creating rooms, deleting them (host checked in the route) and the watch history
  const requireAccount = roomAuth.requireAccount;
  // The platform owner: /admin/*
  const requirePlatformOwner = roomAuth.requirePlatformOwner;
  // Accounts, or guests with a valid grant for a room: everything the room page itself uses
  const requireMember = roomAuth.requireMember;
  // Who may become a room's host (CMD:transferHost): an enabled account under the room limit
  Room.hostPolicy = (userId) => {
    const user = getUserById(db, userId);
    if (auth.authRequired && (!user || user.disabled)) {
      return "That account can't host rooms.";
    }
    const limit = roomLimitReached({
      id: userId,
      platformOwner: user?.platformOwner ?? !auth.authRequired,
    });
    return limit === null
      ? null
      : `They already host ${limit} rooms, the most a member can.`;
  };

  const io = new Server(server, {
    // Production is same-origin. The Vite dev server runs on another port, so reflect it in dev.
    cors: isDev ? { origin: true, credentials: true } : undefined,
    transports: ["websocket"],
  });

  // Engine-level: make sure the requested room is loaded from SQLite. Existing rooms are loaded
  // even for unauthenticated requests so the namespace exists and the client gets a clear
  // "unauthorized" connect_error instead of "Invalid namespace".
  io.engine.use((req: any, _res: unknown, next: () => void) => {
    const roomId = req._query?.roomId;
    if (typeof roomId === "string" && roomId && roomId.length <= 200) {
      // If it doesn't exist, the connection fails later with "invalid namespace". A ghost's connection loads it
      // without a log line (the same check as the room's own middleware, see ghost.ts).
      loadRoom("/" + roomId, (room) => {
        const user = Room.ghostSpectate
          ? roomAuth.getUser(req.headers?.cookie)
          : null;
        return isGhostConnection({
          enabled: Room.ghostSpectate,
          platformOwner: user?.platformOwner,
          userId: user?.id,
          hostUserId: room.hostUserId,
          visible: wantsVisible(req._query),
        });
      });
    }
    next();
  });
  // Admission, checked on every connection (see admitRoomSockets in utils/roomAuth.ts).
  // Registered before any room exists, so it runs before each room's own middleware.
  admitRoomSockets(
    io,
    roomAuth,
    // In dev the page comes from the Vite server's port
    isDev
      ? undefined
      : (req) => isOwnOrigin(req, app.get("trust proxy fn") as TrustsProxy),
  );

  if (isDev) {
    app.use(cors({ origin: true, credentials: true }));
  }
  app.use(express.json());
  app.use(express.raw({ type: "text/plain", limit: 1000000 }));
  // A body they couldn't read. Express's own answer has a stack trace outside production, and logs the error, which
  // can quote the body.
  app.use(
    (
      err: { status?: unknown },
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      const { status } = err;
      res
        .status(typeof status === "number" && status >= 400 ? status : 400)
        .json({ error: "invalid_body" });
    },
  );

  app.get("/ping", (_req, res) => {
    res.json("pong");
  });

  /** Sockets whose browser got a new session cookie since they connected (it signed the others out) */
  const renewedSessions = new WeakMap<Socket, string>();
  /** The session cookie of a socket's browser */
  const sessionOf = (s: Socket): string | undefined =>
    renewedSessions.get(s) ??
    parseCookies(s.handshake.headers.cookie)[SESSION_COOKIE];

  auth.register(app, {
    guestRooms: roomAuth.guestRooms,
    disconnectOtherSessions: (userId, keepToken, newToken) =>
      disconnectUser(userId, (s) => {
        if (!keepToken || sessionOf(s) !== keepToken) {
          return true;
        }
        renewedSessions.set(s, newToken);
        return false;
      }),
    disconnectSession: (userId, token) =>
      disconnectUser(userId, (s) => sessionOf(s) === token),
  });
  // GET /rooms/:roomId/info and POST /rooms/:roomId/join (public, rate limited)
  roomAuth.register(app);

  app.get("/iceServers", requireMember, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await iceServers.get());
  });

  // Data's already compressed so go before the compression middleware
  app.get("/subtitle/:hash", requireMember, (req, res) => {
    if (!/^[0-9a-f]{64}$/.test(req.params.hash)) {
      res.status(404).end("not found");
      return;
    }
    const buf = getSubtitle(db, req.params.hash, SUBTITLE_TTL_MS);
    if (!buf) {
      res.status(404).end("not found");
      return;
    }
    // User-uploaded content served from our origin: make sure it can never be rendered as HTML
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    res.setHeader("Content-Encoding", "gzip");
    res.end(Buffer.from(buf));
  });

  app.use(compression());

  function storeSubtitle(data: Buffer) {
    const hash = crypto.createHash("sha256").update(data).digest("hex");
    saveSubtitle(db, hash, gzipSync(data), SUBTITLE_TTL_MS);
    return hash;
  }

  // Each upload is kept for a day, so a guest can't fill the disk with them
  const uploadLimiter = createRateLimiter({
    max: SUBTITLE_UPLOADS_MAX,
    windowMs: 10 * 60 * 1000,
  });
  app.post("/subtitle", requireMember, (req, res) => {
    const ip = limitKey(req.ip);
    if (!uploadLimiter.hit(ip, Date.now())) {
      const retryAfter = Math.max(
        1,
        uploadLimiter.retryAfterSec(ip, Date.now()),
      );
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "rate_limited", retryAfter });
      return;
    }
    const data = req.body;
    // body-parser only produces a Buffer for text/plain bodies
    if (!Buffer.isBuffer(data) || data.length === 0) {
      res.status(400).json({ error: "expected a non-empty text/plain body" });
      return;
    }
    res.json({ hash: storeSubtitle(data) });
  });

  app.get("/downloadSubtitles", requireMember, async (req, res) => {
    if (!config.OPENSUBTITLES_KEY) {
      res.status(503).json({ error: "opensubtitles_not_configured" });
      return;
    }
    const fileId = Number(req.query.file_id);
    if (!Number.isInteger(fileId) || fileId <= 0) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    try {
      // Request the URL from OpenSubtitles
      const urlResp = await fetch(
        "https://api.opensubtitles.com/api/v1/download",
        {
          method: "POST",
          headers: openSubtitlesHeaders({
            Accept: "application/json",
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({ file_id: fileId }),
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!urlResp.ok) {
        const err = await openSubtitlesError(urlResp);
        console.warn(
          "[downloadSubtitles] OpenSubtitles %s: %s",
          err.status,
          err.message,
        );
        res.status(502).json(err);
        return;
      }
      const urlData: { link: string } = await urlResp.json();
      // Cache the contents locally (the OpenSubtitles link only lasts a few hours)
      const subResp = await fetch(urlData.link, {
        signal: AbortSignal.timeout(15000),
      });
      if (!subResp.ok) {
        throw new Error(`Subtitle file fetch failed: ${subResp.status}`);
      }
      const data = Buffer.from(
        await limitBody(subResp, SUBTITLE_DOWNLOAD_MAX_BYTES).arrayBuffer(),
      );
      res.json({ link: "/subtitle/" + storeSubtitle(data) });
    } catch (e: any) {
      console.warn("[downloadSubtitles]", e?.message);
      res.status(502).json({ error: "subtitle download failed" });
    }
  });

  // Whether OpenSubtitles search is available (the player's subtitle menu hides it otherwise)
  app.get("/searchSubtitles/status", requireMember, (_req, res) => {
    res.json({ configured: Boolean(config.OPENSUBTITLES_KEY) });
  });

  app.get("/searchSubtitles", requireMember, async (req, res) => {
    if (!config.OPENSUBTITLES_KEY) {
      res.status(503).json({ error: "opensubtitles_not_configured" });
      return;
    }
    let result: unknown = [];
    try {
      const title =
        typeof req.query.title === "string"
          ? req.query.title.slice(0, 200)
          : "";
      if (title) {
        // URLSearchParams URL-encodes these, so titles like "Law & Order" survive intact
        const params = new URLSearchParams({ languages: "en", query: title });
        const response = await fetch(
          `https://api.opensubtitles.com/api/v1/subtitles?${params}`,
          {
            headers: openSubtitlesHeaders(),
            signal: AbortSignal.timeout(15000),
          },
        );
        if (!response.ok) {
          const err = await openSubtitlesError(response);
          console.warn(
            "[searchSubtitles] OpenSubtitles %s: %s",
            err.status,
            err.message,
          );
          res.status(502).json(err);
          return;
        }
        const data = await response.json();
        result = data.data;
      }
    } catch (e: any) {
      console.error(e.message);
      result = [];
    }
    res.json(result ?? []);
  });

  app.get("/youtube", requireMember, async (req, res) => {
    const q = parseYoutubeQuery(req.query.q);
    if (q === undefined) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    try {
      res.json(await searchYoutube(q));
    } catch (e: any) {
      console.warn("[youtube]", e?.message);
      res.status(500).json({ error: "youtube error" });
    }
  });

  app.get("/youtubePlaylist/:playlistId", requireMember, async (req, res) => {
    try {
      const items = await youtubePlaylist(req.params.playlistId);
      res.json(items);
    } catch (e: any) {
      console.warn("[youtubePlaylist]", e?.message);
      res.status(500).json({ error: "youtube error" });
    }
  });

  // Title search/meta/subtitles/next episode (/addon/*, keyless public addons) and AIOStreams streams
  // (/addon/streams, 503 when AIOSTREAMS_MANIFEST_URL is unset).
  const cinemetaUrl =
    String(config.CINEMETA_URL || "").replace(/\/+$/, "") || CINEMETA_URL;
  const kitsuUrl =
    String(config.KITSU_URL || "").replace(/\/+$/, "") || KITSU_URL;
  // A catalog mirror the owner configured may be on a private network: only the public addons go through the guard
  const addonFetch = routeFetch(
    [cinemetaUrl, kitsuUrl].filter(
      (u) => u !== CINEMETA_URL && u !== KITSU_URL,
    ),
    safeFetch,
    fetch,
  );
  const addonServices = createAddonServices({
    manifestUrl: config.AIOSTREAMS_MANIFEST_URL,
    subtitleLangs: config.SUBTITLE_LANGS,
    fetchFn: addonFetch,
    cinemetaUrl,
    kitsuUrl,
  });
  app.use(
    createAddonRouter(
      {
        manifestUrl: config.AIOSTREAMS_MANIFEST_URL,
        subtitleLangs: config.SUBTITLE_LANGS,
        requireAuth: requireMember,
        fetchFn: addonFetch,
      },
      addonServices,
    ),
  );
  // Home's Explore: GET /explore and /explore/row/:id (catalog rows personalised by the account's taste)
  app.use(
    createExploreRouter({
      db,
      requireAccount,
      discover: addonServices.discover,
      genresOf: async (type, id) =>
        (await addonServices.catalog.meta(type, id)).genres,
      savedIds: (userId) =>
        listWatchlist(db, userId).flatMap((i) =>
          i.catalogId ? [i.catalogId] : [],
        ),
    }),
  );
  // Rooms resolve the next episode with the same clients/caches (null without AIOStreams)
  Room.nextEpisodeResolver = addonServices.nextEpisode;
  Room.episodeResolver = addonServices.episode;
  // Which room videos are AIOStreams streams ("Download video" only serves those)
  Room.isAioStream = addonServices.isAioStream;
  // Pick together's catalogs and episode lookups (keyless public addons)
  Room.pickServices = {
    discover: addonServices.discover,
    catalog: addonServices.catalog,
  };
  // SponsorBlock segments for YouTube videos (keyless; SPONSORBLOCK_URL=off disables it, a mirror skips the guard)
  const sponsorUrl = sponsorBlockUrl(config.SPONSORBLOCK_URL);
  Room.sponsorBlock = sponsorUrl
    ? createSponsorBlock({
        baseUrl: sponsorUrl,
        fetchFn: sponsorUrl === SPONSORBLOCK_URL ? safeFetch : fetch,
      })
    : null;
  // Intro/recap/credits timestamps of catalog episodes (keyless; each URL: blank = the public server, "off" disables
  // it, a mirror skips the guard)
  const segmentUrls = {
    introDb: segmentsProviderUrl(config.INTRODB_URL, INTRODB_URL),
    theIntroDb: segmentsProviderUrl(config.THEINTRODB_URL, THEINTRODB_URL),
    aniSkip: segmentsProviderUrl(config.ANISKIP_URL, ANISKIP_URL),
  };
  const segmentsProvider = (url: string | null, publicUrl: string) =>
    url
      ? { baseUrl: url, fetchFn: url === publicUrl ? safeFetch : fetch }
      : null;
  Room.episodeSegments =
    segmentUrls.introDb || segmentUrls.theIntroDb || segmentUrls.aniSkip
      ? createEpisodeSegments({
          introDb: segmentsProvider(segmentUrls.introDb, INTRODB_URL),
          theIntroDb: segmentsProvider(segmentUrls.theIntroDb, THEINTRODB_URL),
          aniSkip: segmentsProvider(segmentUrls.aniSkip, ANISKIP_URL),
          // The Kitsu → MyAnimeList mapping for AniSkip always goes to Kitsu's public API, through the guard
          kitsu: { baseUrl: KITSU_API_URL, fetchFn: safeFetch },
        })
      : null;

  /**
   * The Server tab's integrations (health.ts): whether each is set up, and a live check. Never a URL or key: details
   * are fixed words, and a failed check is reduced to "failed" / "timeout".
   */
  function integrationChecks(): IntegrationDef[] {
    const sample = "dQw4w9WgXcQ";
    const custom = (url: string, fallback: string) =>
      url === fallback ? "public" : "mirror";
    return [
      {
        id: "accounts",
        label: "Accounts",
        configured: auth.authRequired,
        detail: auth.authRequired ? null : "open mode",
      },
      {
        id: "aiostreams",
        label: "AIOStreams",
        configured: Boolean(addonServices.aio),
        test: async () => {
          const streams = await addonServices.aio!.rawStreams(
            "movie",
            "tt0111161",
          );
          return `${streams.length} streams`;
        },
      },
      {
        id: "turn",
        label: "TURN relay",
        configured: Boolean(config.CF_TURN_KEY_ID && config.CF_TURN_API_TOKEN),
        detail: config.CF_TURN_KEY_ID ? null : "STUN only",
        test: async () => {
          const servers = await iceServers.get();
          const urls = servers.flatMap((s) =>
            Array.isArray(s.urls) ? s.urls : [s.urls],
          );
          if (!urls.some((u) => /^turns?:/.test(String(u)))) {
            throw new Error("no relay");
          }
        },
      },
      {
        id: "youtube",
        label: "YouTube search",
        configured: Boolean(config.YOUTUBE_API_KEY),
        test: async () => {
          if (!(await fetchYoutubeVideo(sample))) {
            throw new Error("no result");
          }
        },
      },
      {
        id: "opensubtitles",
        label: "OpenSubtitles.com",
        configured: Boolean(config.OPENSUBTITLES_KEY),
        test: async () => {
          const resp = await fetch(
            "https://api.opensubtitles.com/api/v1/infos/formats",
            {
              headers: openSubtitlesHeaders(),
              signal: AbortSignal.timeout(8000),
            },
          );
          await resp.body?.cancel();
          if (!resp.ok) {
            throw new Error("failed");
          }
        },
      },
      {
        id: "sponsorblock",
        label: "SponsorBlock",
        configured: Room.sponsorBlock !== null,
        detail: sponsorUrl ? custom(sponsorUrl, SPONSORBLOCK_URL) : null,
        test: async () => {
          const segments = await Room.sponsorBlock!.segments(sample);
          return `${segments.length} segments`;
        },
      },
      {
        id: "episodesegments",
        label: "Episode timestamps (IntroDB, TheIntroDB, AniSkip)",
        configured: Room.episodeSegments !== null,
        detail: Room.episodeSegments
          ? segmentUrls.introDb === INTRODB_URL &&
            segmentUrls.theIntroDb === THEINTRODB_URL &&
            segmentUrls.aniSkip === ANISKIP_URL
            ? "public"
            : "mirror"
          : null,
        test: async () => {
          // Breaking Bad S1E2 (on IntroDB/TheIntroDB, or AniSkip with Cowboy Bebop when only that is on)
          const found = await Room.episodeSegments!.lookup(
            segmentUrls.introDb || segmentUrls.theIntroDb
              ? "tt0903747:1:2"
              : "kitsu:1:1",
          );
          return `${found?.segments.length ?? 0} segments`;
        },
      },
      {
        id: "catalog",
        label: "Title search (Cinemeta, Kitsu)",
        configured: true,
        detail:
          custom(cinemetaUrl, CINEMETA_URL) === "public" &&
          custom(kitsuUrl, KITSU_URL) === "public"
            ? "public"
            : "mirror",
        test: async () => {
          const found = await addonServices.catalog.search("matrix");
          return `${found.movies.length + found.series.length + found.anime.length} results`;
        },
      },
      {
        id: "ghost",
        label: "Ghost spectate",
        configured: Room.ghostSpectate,
      },
    ];
  }

  /**
   * Allocates a room name and loads a new Room hosted by `hostUserId`, or returns undefined if no free name was
   * found. The row is inserted with its host right away, so the room limit counts it at once.
   */
  function createNewRoom(hostUserId = PLATFORM_OWNER_ID): Room | undefined {
    // Pick a name nobody else is using. Collisions just retry.
    let name = "";
    for (let attempt = 0; attempt < 5 && !name; attempt++) {
      const candidate = "/" + makeRoomName();
      if (
        !rooms.has(candidate) &&
        insertRoom(db, candidate, Date.now(), hostUserId)
      ) {
        name = candidate;
      }
    }
    if (!name) {
      return undefined;
    }
    console.log("createRoom: ", name);
    // Only construct the Room once the name is secured, since it registers a namespace and a timer
    const newRoom = new Room(io, db, name);
    newRoom.hostUserId = hostUserId;
    rooms.set(name, newRoom);
    return newRoom;
  }

  /**
   * Whether people in a room are playing this video already (the same episode counts, whatever its stream): resuming it
   * there from Home leaves playback alone
   */
  function isWatching(
    roomId: unknown,
    video: string,
    meta: VideoMeta | null,
  ): boolean {
    const room =
      typeof roomId === "string" ? rooms.get("/" + roomId) : undefined;
    const key = subtitleOffsetKey(video, meta);
    return Boolean(
      room?.roster.length &&
      // Waiting for someone (ready check) isn't a pause
      (!room.paused || room.readyCheck.getState().active) &&
      key &&
      key === subtitleOffsetKey(room.video, room.videoMeta),
    );
  }

  /**
   * Home's Continue watching and Watch later: starts `video` (when given) in a new room hosted by `user` (paused at
   * `position`, 403 room_limit like /createRoom) or, with `roomId` (no slash, untrusted), in one of the caller's
   * rooms: fail closed, only the room's host and the platform owner (403 forbidden), 404 for an unknown room. In a room
   * with people in it the video starts for everyone at `position`, with a personless "Now playing … (started from
   * Home)" chat line; an empty room gets it paused. `resume`: a room that's watching it already is left alone. Never
   * logs or returns the URL.
   */
  function openRoom(opts: {
    user: Account;
    roomId: unknown;
    video: string | null;
    meta: VideoMeta | null;
    position: number;
    resume?: boolean;
    hint: { name: string | null; img: string | null } | null;
  }): OpenRoomResult {
    const { user, video, meta, position, hint } = opts;
    if (opts.roomId === undefined) {
      const limit = roomLimitReached(user);
      if (limit !== null) {
        return { limit };
      }
      const room = createNewRoom(user.id);
      if (!room) {
        return undefined;
      }
      if (video) {
        room.preloadVideo(video, meta, position, hint?.name);
        if (hint) {
          room.history.setHint(video, hint);
        }
      }
      room.saveRoom();
      return room.roomId;
    }
    if (
      typeof opts.roomId !== "string" ||
      !/^[\w.~-]{1,200}$/.test(opts.roomId)
    ) {
      return { status: 400, error: "invalid_params" };
    }
    const room = loadRoom("/" + opts.roomId);
    if (!room || room.destroyed) {
      return { status: 404, error: "room_not_found" };
    }
    if (!user.platformOwner && room.hostUserId !== user.id) {
      return { status: 403, error: "forbidden" };
    }
    if (video && !(opts.resume && isWatching(opts.roomId, video, meta))) {
      room.cmdHost(
        null,
        video,
        meta,
        { via: "home", name: hint?.name },
        { start: position },
      );
      if (hint) {
        room.history.setHint(video, hint);
      }
      if (!room.roster.length) {
        // Nobody's there: wait for them, like a new room
        room.paused = true;
        // They're on their way, so the inactivity sweep must not delete it
        room.lastUpdateTime = new Date();
      }
      room.saveRoom();
    }
    return room.roomId;
  }

  // The platform owner's /admin/* routes: invites, users, rooms and usage (utils/adminRoutes.ts)
  app.use(
    createAdminRouter({
      db,
      requirePlatformOwner,
      authRequired: auth.authRequired,
      manage: {
        loadRoom,
        rooms,
        disconnectUser,
        roomLimitReached,
        roomLimit: maxRoomsPerUser,
        ghostSpectate: () => Room.ghostSpectate,
        storage: () => storageInfo(path.resolve(config.DATA_DIR)),
        maxIdleDays: parseMaxIdleDays(config.ROOM_MAX_IDLE_DAYS),
        health: createHealth({
          db,
          dbFile: opts.db
            ? null
            : path.resolve(config.DATA_DIR, "watchparty.db"),
          backupDir: path.resolve(config.DATA_DIR, "backups"),
          loadedRooms: () => rooms.size,
          integrations: integrationChecks(),
        }),
      },
    }),
  );
  // Public: the /reset/:token page's API (single-use links from the admin page)
  app.use(
    createPasswordResetRouter({
      db,
      onReset: (userId) => disconnectUser(userId),
    }),
  );

  // Continue watching: GET /history, DELETE /history/:id, POST /history/:id/resume and the account's series progress
  // (GET /history/series, DELETE /history/series/:seriesId, POST /history/series/:seriesId/resume)
  app.use(
    createHistoryRouter({
      db,
      requireAuth: requireAccount,
      createRoom: ({ user, roomId, video, meta, position, name, img }) =>
        openRoom({
          user,
          roomId,
          video,
          meta,
          position,
          resume: true,
          hint: { name: name ?? null, img: img ?? null },
        }),
      isWatching,
      onChange: (roomId) => rooms.get(roomId)?.historyChanged(),
      nextEpisode: async (meta) => {
        const ep = await addonServices.catalog.nextEpisode(meta.type, meta.id);
        return ep
          ? { season: ep.season, episode: ep.episode, title: ep.title }
          : null;
      },
      resolveNext: () => Room.nextEpisodeResolver,
    }),
  );

  // Home's Watch later: GET /watchlist, DELETE /watchlist/:id, POST /watchlist/:id/open
  app.use(
    createWatchlistRouter({
      db,
      requireAccount,
      createRoom: ({ user, roomId, link }) =>
        openRoom({
          user,
          roomId,
          video: link?.url ?? null,
          meta: null,
          position: 0,
          resume: true,
          hint: link ? { name: link.title, img: link.poster } : null,
        }),
    }),
  );

  // Home's room lists for the signed-in account: GET /rooms/mine
  app.use(
    createMyRoomsRouter({
      db,
      requireAccount,
      loadedRoom: (roomId) => rooms.get(roomId),
      maxRoomsPerUser,
    }),
  );

  app.post("/createRoom", requireAccount, async (req, res) => {
    const user: Account = res.locals.user;
    const limit = roomLimitReached(user);
    if (limit !== null) {
      res.status(403).json({ error: "room_limit", limit });
      return;
    }
    const newRoom = createNewRoom(user.id);
    if (!newRoom) {
      res.status(503).json({ error: "could not allocate a room name" });
      return;
    }
    const name = newRoom.roomId;
    const preload =
      typeof req.body?.video === "string" ? req.body.video.slice(0, 20000) : "";
    if (preload) {
      // A YouTube playlist link starts on its first (or linked) video with the rest queued
      const expanded = await expandYouTubeLink(preload);
      if (!expanded) {
        newRoom.preloadVideo(preload);
      } else if ("videos" in expanded) {
        const [first, ...rest] = expanded.videos;
        newRoom.preloadVideo(first.url, null, 0, first.name);
        newRoom.playlist.push(...rest);
      }
      // A link that can't play (a private playlist, a channel) just opens an empty room
    }
    newRoom.saveRoom();
    // Only accept reasonably sized strings, cap the number of items
    const prePlaylist: string[] = Array.isArray(req.body?.playlist)
      ? req.body.playlist
          .filter(
            (item: unknown): item is string =>
              typeof item === "string" &&
              item.length > 0 &&
              item.length <= 20000,
          )
          .slice(0, 25)
      : [];
    if (prePlaylist.length) {
      // Add in order in the background, a failing item shouldn't affect the others or the request
      (async () => {
        for (const item of prePlaylist) {
          try {
            await newRoom.playlistAdd(null, item);
            // Nobody may join before a restart
            newRoom.saveRoom();
          } catch (e) {
            console.warn(e);
          }
        }
      })();
    }
    res.json({ name });
  });

  /** Deletes a room that can't be loaded. False when that fails. */
  function deleteUnloadable(roomId: string, actorId: string | null): boolean {
    try {
      return deleteStoredRoom(db, roomId, { actorId });
    } catch (e) {
      console.warn("failed to delete room %s:", roomId, e);
      return false;
    }
  }

  // The host or the platform owner: delete a room for good (Home's room lists). The room page uses the
  // CMD:deleteRoom socket command.
  app.delete("/rooms/:roomId", requireAccount, (req, res) => {
    const raw = req.params.roomId;
    if (typeof raw !== "string" || !/^[\w.~-]{1,200}$/.test(raw)) {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    const roomId = "/" + raw;
    const room = loadRoom(roomId);
    // A room whose saved data is corrupt can't be loaded, but its host can still delete it
    const hostUserId = room ? room.hostUserId : getRoomHost(db, roomId);
    if (hostUserId === undefined) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const user: Account = res.locals.user;
    if (!user.platformOwner && hostUserId !== user.id) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (!(room ? room.deleteRoom(null) : deleteUnloadable(roomId, user.id))) {
      res.status(500).json({ error: "delete_failed" });
      return;
    }
    res.status(204).end();
  });

  // "Download video": the room's current AIOStreams stream as a file, for its host or the platform owner
  app.use(
    createVideoDownloadRouter({
      db,
      requireAccount,
      loadRoom,
      configured: Boolean(addonServices.aio),
      aioOrigin: addonServices.aioOrigin,
    }),
  );

  app.get("/generateName", requireMember, (_req, res) => {
    res.send(makeUserName());
  });

  // Proxy HLS playlists and segments
  // Hostname only: no scheme, port, userinfo or path, so it can't be used to redirect the request elsewhere
  const PROXY_HOST_RE =
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
  app.get("/proxy/*splat", requireMember, async (req, res) => {
    try {
      const parsed = new URL("http://localhost" + req.url);
      const pathname = parsed.pathname.slice("/proxy".length);
      const host = parsed.searchParams.get("host") ?? "";
      if (!PROXY_HOST_RE.test(host)) {
        res.status(400).end();
        return;
      }
      const upstream = new URL("https://" + host + pathname);
      if (upstream.hostname !== host.toLowerCase()) {
        res.status(400).end();
        return;
      }
      // Refuse private/loopback addresses (safeFetch checks what hostnames resolve to)
      assertPublicUrl(upstream);
      // Upstream content is untrusted, never let it be interpreted as HTML on our origin
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (pathname.endsWith("index-dvr.m3u8")) {
        // VOD
        const resp = await safeFetch(upstream, undefined, {
          maxContentLength: PROXY_PLAYLIST_MAX_BYTES,
        });
        let repl = proxyVodSegments(await resp.text(), host);
        // Mark this as a VOD
        repl += "#EXT-X-ENDLIST";
        res.type("application/vnd.apple.mpegurl").send(repl);
      } else if (pathname.endsWith(".m3u8")) {
        // Stream
        const resp = await safeFetch(upstream, undefined, {
          maxContentLength: PROXY_PLAYLIST_MAX_BYTES,
        });
        res.type("application/vnd.apple.mpegurl").send(await resp.text());
      } else if (pathname.endsWith(".ts")) {
        // Segment, passed on as it arrives (never held in memory as a whole)
        const resp = await safeFetch(upstream);
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        if (resp.body) {
          await pipeline(Readable.fromWeb(resp.body as WebReadableStream), res);
        } else {
          res.end();
        }
      } else {
        res.status(404).end();
      }
    } catch {
      console.log("proxy failed: %s", req.path);
      // Always answer, otherwise the client hangs until it times out
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        // Cut off, so a partial segment doesn't look complete
        res.destroy();
      }
    }
  });

  // Static assets and the SPA shell are public, the login screen is part of the app
  const buildRoot = path.resolve(config.BUILD_DIRECTORY);
  app.use(
    express.static(config.BUILD_DIRECTORY, {
      setHeaders: (res, filePath) => {
        const cacheControl = staticCacheControl(
          path.relative(buildRoot, filePath),
        );
        if (cacheControl) {
          res.setHeader("Cache-Control", cacheControl);
        }
      },
    }),
  );
  // Build files that must never get the SPA shell instead (a missing chunk or service worker is a plain 404)
  app.use(NO_SPA_FALLBACK, (_req, res) => {
    res.status(404).end();
  });
  // Send index.html for all other requests (SPA)
  app.use("/*splat", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    // root keeps send's dotfile check to the relative path only
    res.sendFile("index.html", {
      root: path.resolve(import.meta.dirname, "..", config.BUILD_DIRECTORY),
    });
  });

  // Whatever else went wrong in a request (a malformed URL parameter, a route that threw). Express's own answer has a
  // stack trace outside production, and logs the error, which can quote the request.
  app.use(
    (
      err: { status?: unknown; name?: unknown } | null,
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      const status =
        typeof err?.status === "number" &&
        err.status >= 400 &&
        err.status <= 599
          ? err.status
          : 500;
      if (status >= 500) {
        console.warn("[http] request failed:", String(err?.name));
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res
        .status(status)
        .json({ error: status >= 500 ? "internal_error" : "invalid_request" });
    },
  );

  /** Saves rooms with people in them and unloads idle empty ones (roomLifecycle.ts). Run every second. */
  function persist() {
    try {
      persistRooms(rooms);
    } catch (e) {
      console.warn("[saveRooms] failed:", e);
    }
  }

  /** Deletes expired subtitles. Run hourly. */
  function prune() {
    try {
      pruneSubtitles(db);
    } catch (e) {
      console.warn("[pruneSubtitles] failed:", e);
    }
    try {
      pruneEndedSessions(db);
    } catch (e) {
      console.warn("[pruneEndedSessions] failed:", e);
    }
  }

  /** Deletes rooms nobody has been in for `maxIdleDays` (roomLifecycle.ts) */
  function sweepRooms(maxIdleDays: number) {
    try {
      const deleted = sweepInactiveRooms({ db, rooms, maxIdleDays });
      if (deleted) {
        console.log("deleted %d inactive rooms", deleted);
      }
    } catch (e) {
      console.warn("[sweepInactiveRooms] failed:", e);
    }
  }

  /**
   * Disconnects every socket of an account (after disabling it or bumping its session epoch, so it can't keep using
   * rooms it's already in), or only those `which` picks. They're out of the voice call right away, like after a kick
   * (with every socket gone, also a member who was reconnecting). Returns how many were disconnected.
   */
  function disconnectUser(
    userId: string,
    which?: (s: Socket) => boolean,
  ): number {
    const sockets: Socket[] = [];
    for (const nsp of io._nsps.values()) {
      for (const s of nsp.sockets.values()) {
        if (s.data?.userId === userId && (!which || which(s))) {
          sockets.push(s);
        }
      }
    }
    for (const room of rooms.values()) {
      removeFromCall(room, (data) =>
        which ? sockets.some((s) => s.data === data) : data?.userId === userId,
      );
    }
    for (const s of sockets) {
      s.disconnect();
    }
    return sockets.length;
  }

  /** Deletes usage and audit events older than `retentionDays` (usage.ts, audit.ts; 0 keeps them by age) */
  function pruneUsageData(retentionDays: number) {
    try {
      const deleted =
        (retentionDays > 0 ? pruneUsage(db, retentionDays) : 0) +
        pruneAudit(db, retentionDays);
      if (deleted) {
        console.log("deleted %d old usage rows", deleted);
      }
    } catch (e) {
      console.warn("[pruneUsage] failed:", e);
    }
  }

  /** Saves every room, closes the open usage sessions and closes the database (graceful shutdown) */
  function saveAndClose() {
    for (const room of rooms.values()) {
      room.saveRoom();
    }
    usageFor(db).closeAll();
    try {
      db.close();
    } catch (e) {
      console.warn("[shutdown] closing the database failed:", e);
    }
  }

  return {
    app,
    server,
    io,
    db,
    rooms,
    auth,
    roomAuth,
    requirePlatformOwner,
    disconnectUser,
    loadRoom,
    createNewRoom,
    persist,
    prune,
    sweepRooms,
    pruneUsageData,
    saveAndClose,
  };
}

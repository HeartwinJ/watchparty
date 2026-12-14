import { loadEnvFile } from "node:process";

try {
  loadEnvFile();
} catch {
  // No .env file, rely on the real environment
}

const defaults = {
  NODE_ENV: "", // Usually, you should let process.env.NODE_ENV override this ("development" enables dev CORS)
  PORT: 8080, // Port to use for server
  HOST: "0.0.0.0", // Host interface to bind server to
  SSL_KEY_FILE: "", // Optional, Filename of SSL key (to use https)
  SSL_CRT_FILE: "", // Optional, Filename of SSL cert (to use https)
  BUILD_DIRECTORY: "build", // Name of the directory where the built React UI is served from
  DATA_DIR: "./data", // Directory holding the SQLite database (watchparty.db); the compose stack's backup sidecar writes into backups/ inside it
  // The platform owner account, created on first start. Both are applied on every start: changing ADMIN_PASSWORD
  // resets the owner's password (and logs it out everywhere), changing ADMIN_USERNAME renames it.
  // If ADMIN_PASSWORD is blank, auth is disabled ("open mode") and everyone who can reach the server is the owner.
  ADMIN_USERNAME: "admin", // 3–32 characters: letters, digits, _ . -
  ADMIN_PASSWORD: "",
  // Rooms a member can host at the same time (the platform owner has no limit). 0 = no limit.
  MAX_ROOMS_PER_USER: 3,
  // Removed: the old instance password. If it's still set without ADMIN_PASSWORD the server refuses to start.
  APP_PASSWORD: "",
  SESSION_SECRET: "", // Secret used to sign session cookies. If blank, a random one is generated per process (sessions reset on restart)
  TRUST_PROXY: "loopback, linklocal, uniquelocal", // Express "trust proxy" setting, so req.ip/req.secure honor X-Forwarded-* from cloudflared
  CF_TURN_KEY_ID: "", // Optional, Cloudflare Realtime TURN key ID (enables TURN relay for voice calls and screen/file share; strongly recommended for calls)
  CF_TURN_API_TOKEN: "", // Optional, Cloudflare Realtime TURN API token. Server-side only, never sent to clients
  YOUTUBE_API_KEY: "", // Optional: YouTube search and titles, and pasted playlists up to 200 videos (without it, the first 100 come from the public playlist page)
  OPENSUBTITLES_KEY: "", // Optional, API key of an OpenSubtitles.com API consumer (profile -> API Consumers)
  OPENSUBTITLES_USER_AGENT: "watchparty v1", // Sent as User-Agent to OpenSubtitles; use your API consumer's app name + version
  // Optional, AIOStreams manifest URL (https://host/stremio/<uuid>/<config>/manifest.json). Enables /addon/streams
  // (the other /addon/* routes use keyless public addons and work without it).
  // SECRET: it embeds the AIOStreams config and debrid credentials. Server-side only, never log/return/commit it.
  AIOSTREAMS_MANIFEST_URL: "",
  // Rooms nobody has been in for this many days are deleted (room + its watch history), checked at startup and daily.
  // Rooms pinned on the admin page are kept. 0 disables it.
  ROOM_MAX_IDLE_DAYS: 60,
  // Usage for the admin page (sessions, watch time, videos played) and its activity log older than this many days are
  // deleted, checked at startup and daily. 0 keeps them forever (the activity log still keeps only the newest 20,000).
  USAGE_RETENTION_DAYS: 365,
  // Ghost spectate: the platform owner (ADMIN_USERNAME) joins rooms they don't host invisibly and read-only (not in
  // the roster, chat, ready checks or calls; no logs). "Join visibly" (or ?visible=1) joins normally. Ignored in open
  // mode (no ADMIN_PASSWORD), where everyone is the platform owner. "true" to enable.
  GHOST_SPECTATE: false as boolean | string,
  // Where title search, metadata and Pick together's catalogs come from: the public Cinemeta and Anime Kitsu
  // addons. Only change them to point at a mirror you run (they're then fetched without the private-network guard;
  // the e2e tests point them at a local fake).
  CINEMETA_URL: "https://v3-cinemeta.strem.io",
  KITSU_URL: "https://anime-kitsu.strem.fun",
  // SponsorBlock for YouTube videos: where segments come from (the public server, keyless; only a hash prefix of the
  // video id is sent). A mirror you run is fetched without the private-network guard. "off" disables it.
  SPONSORBLOCK_URL: "https://sponsor.ajay.app",
  // Intro/recap/credits timestamps for catalog episodes (keyless; only the IMDb/MyAnimeList id + season/episode is
  // sent, by the server): IntroDB first, TheIntroDB when IntroDB has no intro, AniSkip for Kitsu anime (its Kitsu →
  // MyAnimeList id mapping asks Kitsu's public API). Blank = the public server; a mirror you run is fetched without
  // the private-network guard; "off" disables that source.
  INTRODB_URL: "",
  THEINTRODB_URL: "",
  ANISKIP_URL: "",
  SUBTITLE_LANGS: "en", // Preferred subtitle languages for /addon/subtitles, ISO 639-1, comma-separated, e.g. "en,es"
};

export default {
  ...defaults,
  ...process.env,
};

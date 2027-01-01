// Starts the real server (serving build/) for the e2e tests, with a fresh data dir and
// every optional integration off, so nothing reaches an external service (Pick together's
// catalogs come from e2e/media-server.ts).
// Usage: node e2e/serve.ts <port> [adminPassword] (no password: open mode, everyone is the platform owner)
import fs from "node:fs";
import path from "node:path";
import { MEDIA_PORT } from "./env.ts";

const [port, password = ""] = process.argv.slice(2);
const root = path.join(import.meta.dirname, "..");
const dataDir = path.join(root, "e2e", ".data", port);
if (!process.env.E2E_KEEP_DATA) {
  // Kept when a test starts its own server again (reconnect.spec.ts)
  fs.rmSync(dataDir, { recursive: true, force: true });
}
fs.mkdirSync(dataDir, { recursive: true });
if (!fs.existsSync(path.join(root, "build", "index.html"))) {
  console.error("build/ is missing: run `npx vite build` first");
  process.exit(1);
}

Object.assign(process.env, {
  NODE_ENV: "production",
  PORT: port,
  HOST: "127.0.0.1",
  DATA_DIR: dataDir,
  ADMIN_USERNAME: "admin",
  ADMIN_PASSWORD: password,
  APP_PASSWORD: "",
  SESSION_SECRET: password ? "e2e-session-secret" : "",
  AIOSTREAMS_MANIFEST_URL: "",
  YOUTUBE_API_KEY: "",
  OPENSUBTITLES_KEY: "",
  CF_TURN_KEY_ID: "",
  CF_TURN_API_TOKEN: "",
  ROOM_MAX_IDLE_DAYS: "0",
  SPONSORBLOCK_URL: "off",
  // Episode timestamps: the fake IntroDB in e2e/media-server.ts (episode-segments.spec.ts)
  INTRODB_URL: `http://127.0.0.1:${MEDIA_PORT}/introdb`,
  THEINTRODB_URL: "off",
  ANISKIP_URL: "off",
  // Pick together's catalogs: the fake ones in e2e/media-server.ts
  CINEMETA_URL: `http://127.0.0.1:${MEDIA_PORT}/cinemeta`,
  KITSU_URL: `http://127.0.0.1:${MEDIA_PORT}/kitsu`,
  // Ghost spectate on the accounts server (ghost.spec.ts); the platform owner's own rooms are unaffected
  GHOST_SPECTATE: password ? "true" : "",
});
process.chdir(root);
await import("../server/server.ts");

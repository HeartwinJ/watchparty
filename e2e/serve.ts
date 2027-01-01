// Starts the real server (serving build/) for the e2e tests, with a fresh data dir and
// every optional integration off, so nothing reaches an external service (Pick together's
// catalogs come from e2e/media-server.ts).
// Usage: node e2e/serve.ts <port> [adminPassword] (no password: open mode, everyone is the platform owner)
import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { AIO_PORT, AIO_SECRET, MEDIA_PORT } from "./env.ts";

// Whatever a feature looks up (subtitles for a title, a YouTube link), nothing leaves this machine: no other host name
// resolves. Patched before the server (and the modules that import it) loads.
const realLookup = dns.lookup;
const local = (host: string) => host === "localhost" || /^[\d.:]+$/.test(host);
const refused = (host: string) =>
  Object.assign(new Error(`e2e: no lookups (${host})`), { code: "ENOTFOUND" });
dns.lookup = ((host: string, ...args: any[]) =>
  local(host)
    ? (realLookup as any)(host, ...args)
    : process.nextTick(args.at(-1), refused(host))) as typeof dns.lookup;
const realPromiseLookup = dns.promises.lookup;
dns.promises.lookup = (async (host: string, ...args: any[]) => {
  if (!local(host)) {
    throw refused(host);
  }
  return (realPromiseLookup as any)(host, ...args);
}) as typeof dns.promises.lookup;
syncBuiltinESMExports();

const [port, password = ""] = process.argv.slice(2);
const root = path.join(import.meta.dirname, "..");
const dataDir = path.join(root, "e2e", ".data", port);
if (!process.env.E2E_KEEP_DATA) {
  // Kept when a test starts its own server again (startServer in helpers.ts)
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
  // The fake addon in e2e/media-server.ts, on a server of its own: everywhere else AIOStreams isn't set up
  AIOSTREAMS_MANIFEST_URL:
    Number(port) === AIO_PORT
      ? `http://127.0.0.1:${MEDIA_PORT}/aio/${AIO_SECRET}/manifest.json`
      : "",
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

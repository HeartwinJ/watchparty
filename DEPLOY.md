# Deploying WatchParty

One `compose.yaml` runs the whole stack on a VPS that already has Docker:

| Service       | What it does                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `app`         | WatchParty, built on the host from this checkout: API, Socket.IO and the built client on `:8080`, SQLite in the `watchparty_data` volume |
| `cloudflared` | Cloudflare Tunnel. Dials out to Cloudflare and forwards your hostname to `http://app:8080`. Provides HTTPS                               |
| `backup`      | Nightly consistent SQLite backup into `backups/` in the same volume, keeping the last 7 (built locally from `backup/`, ~12 MB)           |

**No ports are published on the host.** The stack has its own private network (`watchparty_watchparty`), so it doesn't touch your other services. WebRTC media (voice calls, screen/file share) goes peer-to-peer, or through Cloudflare's TURN relay when P2P fails, so no UDP ports are needed either.

## 1. Get the files onto the VPS

You need `compose.yaml`, `backup/` and a `.env`. The easiest way is to clone the repo:

```bash
git clone https://github.com/HeartwinJ/watchparty.git && cd watchparty
cp .env.example .env
chmod 600 .env
```

## 2. Create the Cloudflare Tunnel

1. In the Cloudflare dashboard open **Zero Trust → Networks → Tunnels** and click **Create a tunnel**.
2. Choose **Cloudflared**, give it a name (e.g. `watchparty`) and save.
3. On the "Install and run connectors" page pick **Docker**. The command shown ends in `--token eyJ...`. Copy only that token into `.env`:
   ```
   TUNNEL_TOKEN=eyJ...
   ```
   (Don't run the command shown; the compose stack runs cloudflared for you.)
4. Next, add a **public hostname** (called "Published application routes" in newer dashboards):
   - Subdomain/domain: e.g. `watch.example.com` (the domain must be on your Cloudflare account)
   - Service type: **HTTP**, URL: **`app:8080`** (i.e. `http://app:8080`, the compose service name)
5. Save. WebSockets are enabled by default on Cloudflare (Network → WebSockets for the zone); Socket.IO needs them, so leave that on.

## 3. Create the TURN key (calls and screen/file share across strict networks)

Voice/video calls and screen/file share are peer-to-peer WebRTC. Between some networks (mobile carriers, corporate NAT) P2P fails and traffic has to be relayed. Cloudflare Realtime TURN does that for free within its limits (check Cloudflare's pricing page).

1. In the Cloudflare dashboard (account level, not Zero Trust) open **Realtime → TURN Server** and click **Create** (name it e.g. `watchparty`).
2. Cloudflare shows a **Turn Token ID** and an **API Token** once. Put them in `.env`:
   ```
   CF_TURN_KEY_ID=<Turn Token ID>
   CF_TURN_API_TOKEN=<API Token>
   ```

The API token stays on the server. Browsers only get short-lived credentials from `GET /iceServers`. If you skip this step, calls and screen share still work when P2P succeeds (STUN only). **For voice calls it's strongly recommended:** a call is a connection between every pair of people, so one person on mobile data or a strict NAT can otherwise drop out of the call for everyone. When a call connection keeps failing, the browser switches it to relay-only, which only helps with TURN configured. Cameras in a call use far more data than voice (up to ~1.2 Mbps per camera per person receiving it, capped lower as the call grows), so relayed video counts against Cloudflare's TURN allowance much faster than voice.

## 4. Fill in the rest of `.env`

```bash
# Generate a session secret (keeps logins valid across restarts)
openssl rand -hex 32
```

```
ADMIN_USERNAME=admin           # your account's username
ADMIN_PASSWORD=<your password: only you need it>
SESSION_SECRET=<output of openssl rand -hex 32>
TUNNEL_TOKEN=eyJ...
CF_TURN_KEY_ID=...
CF_TURN_API_TOKEN=...
# Optional
YOUTUBE_API_KEY=...
OPENSUBTITLES_KEY=...          # optional: adds search by file name; title search needs no key
AIOSTREAMS_MANIFEST_URL=...   # contains credentials, keep .env private
SUBTITLE_LANGS=en              # preferred subtitle languages, e.g. en,es
ROOM_MAX_IDLE_DAYS=60          # delete rooms nobody has used for this many days (0 = never)
MAX_ROOMS_PER_USER=3           # rooms each member can host (0 = no limit)
```

`.env` is read by compose (for `TUNNEL_TOKEN`) and passed to the app. Never commit it.

## 5. Start it

The app and backup images are **built on the VPS** from this checkout (`pull_policy: build` in `compose.yaml`); no registry is involved. Only `cloudflared` is pulled from Docker Hub.

```bash
docker compose up -d     # builds app + backup, pulls cloudflared, starts everything
docker compose ps        # app should become "healthy", then cloudflared starts
```

The build needs about **1 GB of free RAM** for a minute or two the first time (the client build alone peaks at ~700 MB; `npm ci` downloads the dependencies once and is cached afterwards). If the VPS is tight on memory, stop the stack's other heavy services or add swap during the first build.

Open `https://watch.example.com` and log in with `ADMIN_USERNAME` and `ADMIN_PASSWORD`. The account is created on the first start and updated from `.env` on every start (a new `ADMIN_PASSWORD` logs your old sessions out).

**Inviting people:** never share `ADMIN_PASSWORD`. There are two ways in:

- **Accounts** for people you watch with often: the People tab of the admin page (the **Admin** button in the top bar, which also lists and revokes invites) copies a single-use link that works for 7 days. Forgotten passwords: the People tab makes a single-use reset link (24 hours). They pick a username and password, then can start their own rooms (up to `MAX_ROOMS_PER_USER`), skip room passwords and see the history of the rooms they host. Whoever starts a room is its host and has its controls; they can hand that over (People → Make host). You can control every room.
- **Guests** for a single room: each room has its own password (generated automatically; the host can change it or turn it off in the room's settings). Use **Invite** in the room's top bar to copy either the plain link (guests type the room password) or a link that includes it. Guests pick a display name and can only reach that room.

## Updating

**Upgrading from a version with `APP_PASSWORD`:** replace it in `.env` with `ADMIN_USERNAME` and `ADMIN_PASSWORD` (the app refuses to start while `APP_PASSWORD` is set without `ADMIN_PASSWORD`). Everyone has to log in again once. Existing rooms are hosted by your account; room passwords and guest links keep working.

```bash
git pull
docker compose up -d     # rebuilds what changed (layer cache), then recreates the app
docker image prune -f    # optional: drop old image layers
```

Open tabs notice the new version on their own (within 30 minutes, or when someone switches back to the tab) and show **A newer version of WatchParty is available · Reload**; nothing reloads by itself. The app serves `sw.js`, `version.json` and `index.html` with `Cache-Control: no-cache`, which Cloudflare respects by default. If you add a Cloudflare cache rule such as "Cache Everything", exclude `/sw.js`, `/version.json` and `/` pages from it, or installed apps keep the old version until the edge cache expires.

`up -d` recreates the app container only if the image changed. It gets SIGTERM, saves every room to SQLite and exits; rooms come back on start. To run a specific version, `git checkout <commit>` before `docker compose up -d`.

## Logs

```bash
docker compose logs -f app
docker compose logs --tail 100 cloudflared
docker compose logs backup
```

Logs use the `json-file` driver capped at 3 × 10 MB per container.

## Backups and restore

The `backup` service uses `sqlite3 .backup` (SQLite's online backup API), which takes a consistent snapshot while the app keeps writing (WAL mode). It runs right away if the newest backup is missing or more than a day old, then every night at 03:00 UTC (`BACKUP_HOUR` in `compose.yaml`), and keeps the newest 7 (`BACKUP_KEEP`) as `backups/watchparty-YYYYMMDD-HHMMSS.db` inside the `watchparty_data` volume.

**Every copy is checked before it counts.** The new copy is written as a hidden `.partial` file and runs `PRAGMA integrity_check`; only an `ok` copy is renamed into place, and only then are old backups rotated out. If the copy or the check fails, the bad copy is deleted, nothing is rotated (the previous good backups all stay) and the log says so loudly:

```text
[backup] 2026-12-12T03:00:02Z ERROR: integrity_check of the new copy failed: ...
[backup] !!!!!!!!!! BACKUP FAILED: the previous backups were kept, nothing was rotated !!!!!!!!!!
```

Check `docker compose logs backup` for `ERROR` now and then. The admin page shows the database size and when the last backup was written under **Database**; "Last backup …" turns yellow when it's more than 2 days old, and it says "No backups found" when `backups/` is empty (normal outside the compose stack). Its **Server** tab also shows how many copies there are and the newest one's size.

Take one now: `docker compose exec backup backup.sh once`

**Check that a backup restores** (`restore-check`): it copies the backup to a temporary file, opens the copy, runs `PRAGMA integrity_check`, prints the row counts of the main tables and the backup's schema version next to the app's, and exits non-zero on a problem (failed integrity check, a schema newer than this app, tables missing). Without an argument it checks the newest backup; pass a path to check another one. It never modifies the backup.

```bash
# In the running stack (the image runs compiled JS, so call the script directly; there's no npm in it)
docker compose exec app node dist-server/restoreCheck.js
docker compose exec app node dist-server/restoreCheck.js /app/data/backups/watchparty-YYYYMMDD-HHMMSS.db
# With the app stopped (e.g. before a restore)
docker compose run --rm --no-deps app node dist-server/restoreCheck.js
# From a checkout (uses $DATA_DIR, default ./data)
npm run restore-check [-- path/to/backup.db]
```

A backup with an older schema version is fine: the app migrates it when it starts.

The database also holds the admin page's usage data (who was in which room, for how long, and the titles played; never video links) and its activity log (admin actions, host and password changes, failed sign-ins with their IP address). Both are in the backups like everything else and are pruned after `USAGE_RETENTION_DAYS` (default 365, `0` keeps them forever; the activity log never keeps more than 20,000 entries), so they stay small: about one row per visit, one per video and one per event.

Copy the backups out of the volume to the host (e.g. from a cron job, then sync them off-site with restic, rclone, ...):

```bash
docker compose cp backup:/data/backups ./backups
```

**Going back to an older version:** an older version won't start on a database that a newer one has updated. Restore a backup from before the update along with the older version (the server log names both schema versions).

**Restore:**

```bash
docker compose stop app backup
# List the backups and check the one you want (exits non-zero if it isn't restorable)
docker compose run --rm --no-deps --entrypoint sh backup -c 'ls /data/backups'
docker compose run --rm --no-deps app node dist-server/restoreCheck.js /app/data/backups/watchparty-YYYYMMDD-HHMMSS.db
# Copy it over the live database (runs as uid 1000)
docker compose run --rm --no-deps --entrypoint sh backup -c \
  'cp /data/backups/watchparty-YYYYMMDD-HHMMSS.db /data/watchparty.db && rm -f /data/watchparty.db-wal /data/watchparty.db-shm'
docker compose start app backup
```

Outside the compose stack, stop the app, run `npm run restore-check -- <backup>`, copy the backup over `$DATA_DIR/watchparty.db`, delete `watchparty.db-wal` and `watchparty.db-shm` next to it, and start the app.

## Resource expectations

Measured with `docker stats` (cgroup memory) on the stack itself:

| Service       | Memory                                          | Limit  |
| ------------- | ----------------------------------------------- | ------ |
| `app`         | ~27 MB idle, ~28 MB with a room and two clients | 256 MB |
| `cloudflared` | typically 20–40 MB                              | 128 MB |
| `backup`      | < 1 MB (sleeps between runs)                    | 32 MB  |

The node process's RSS reads higher (~85 MB) because it counts ~60 MB of the node binary that is mapped from disk; that's shared page cache, not private memory. The app image is ~140 MB (Alpine + stripped node binary + prod deps). CPU is negligible when idle. Video normally goes straight from its source to each browser; only HLS streams played through the `/proxy` route pass through the server.

## Troubleshooting

- **Login doesn't stick / you keep getting the password form:** always use the `https://` hostname from the tunnel. The app marks the session cookie `Secure` when the request arrived over HTTPS (it trusts cloudflared's `X-Forwarded-Proto` because cloudflared connects from a private address; see `TRUST_PROXY` in `server/config.ts` if you put another proxy in front). Screen/file share also need HTTPS (a secure context). And set `SESSION_SECRET`, otherwise every restart logs everyone out.
- **"This page's address isn't the one the server is reached at":** the app only accepts live connections from pages at its own address, which it compares with the `Host` header. cloudflared passes that on unchanged, so there's nothing to set; leave **HTTP Host Header** empty in the public hostname's HTTP settings. Another reverse proxy has to keep the `Host` (nginx: `proxy_set_header Host $http_host;`) or send `X-Forwarded-Host` and be covered by `TRUST_PROXY`.
- **Screen share or a voice call connects for some people but not others** (in a call, someone stays "Reconnecting…" or "Connecting…"): that's a strict NAT. Set `CF_TURN_KEY_ID`/`CF_TURN_API_TOKEN` (step 3). `curl` the app's `/iceServers` while logged in to check it returns `turn:` URLs.
- **`cloudflared` keeps restarting with "Provided Tunnel token is not valid":** recheck `TUNNEL_TOKEN` (no quotes, no `--token` prefix).
- **Cloudflare shows 502 / "Bad gateway":** the public hostname must point at `http://app:8080` (not `localhost`), and `docker compose ps` should show `app` as healthy.
- **App exits with "unable to open database file" / "is not writable by uid 1000":** the image's entrypoint fixes the data directory's ownership on start, and the default named volume doesn't need any host setup. If you changed the volume to a host folder (`./data:/app/data`), append `:z` on SELinux hosts (Fedora/RHEL) and make sure the folder is on a local filesystem.
- **Moving from an older `./data` folder to the volume:** `docker compose down`, then `docker compose run --rm --no-deps -v "$PWD/data:/old" --entrypoint sh backup -c 'cp -a /old/. /data/'` (add `:z` to the `-v` on SELinux hosts), then `docker compose up -d`.
- **The page loads but rooms never connect:** the client uses WebSocket transport only, so check that WebSockets are on under the zone's **Network** settings.

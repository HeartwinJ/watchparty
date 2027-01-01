# CLAUDE.md

Personal fork of [howardchung/watchparty](https://github.com/howardchung/watchparty): a site for watching videos together with synced playback, chat, screen share and file share. The goal is to add my own features and self-host it for personal use, not to run the public watchparty.me service.

The detailed specs live in `docs/`: read the one for the area you're changing before you change it.

| Doc                                                            | What's in it                                                                                                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [`docs/protocol.md`](docs/protocol.md)                         | The room's Socket.IO protocol by feature (every `CMD:*`/`REC:*` payload, limits, edge cases) and which `server/room/*.ts` file handles it |
| [`docs/api.md`](docs/api.md)                                   | HTTP routes: auth (accounts, sessions, invites, guests, cookies, guards), admin API, addon API, account rooms                             |
| [`docs/data.md`](docs/data.md)                                 | SQLite tables and migrations, room persistence and lifetime, usage, watch history, backups and the restore check                          |
| [`docs/server.md`](docs/server.md)                             | Server modules (`app.ts`, `utils/`, `addons/`), configuration, Dockerfile and compose details                                             |
| [`docs/client.md`](docs/client.md)                             | Client: routing and auth gate, admin page, Home, room page (call, camera, meeting view, subtitle auto-sync), subtitle search, styling     |
| [`docs/testing.md`](docs/testing.md)                           | CI, coverage thresholds, Vitest setup, the e2e suite and its scenarios                                                                    |
| [`src/components/App/README.md`](src/components/App/README.md) | The room page in depth                                                                                                                    |

## Git & PR rules (important)

- `origin` = `HeartwinJ/watchparty` (my fork, **public** repo, so never commit secrets). `upstream` = `howardchung/watchparty`, **fetch-only** (its push URL is deliberately disabled).
- **Never push to upstream and never open PRs/issues against `howardchung/watchparty`.** Because this is a fork, `gh pr create` may default to the parent repo, so **always** pass `--repo HeartwinJ/watchparty --base master`.
- Work on a feature branch (`feat/…`, `chore/…`, `fix/…`), open a PR to `master` on the fork, and merge only after CI is green.
- **Commit messages are small and human readable**: a short plain-English subject line (a conventional prefix like `fix:` or `feat:` is fine) and, only if needed, a few short body lines saying what changed for the user and why. No walls of text or implementation dumps. One commit per fix or feature is nice. Keep PR titles and bodies concise and readable too.
- Before opening a PR, run `npm run format:check && npm run check && npx vite build`.
- **Keep the docs in step with the code, in the same PR.** Any change to a feature or to behaviour that users, operators or future contributors need to know about must update the relevant docs:
  - `README.md`: the feature list, configuration table and deployment notes.
  - `DEPLOY.md`: setup, upgrades, backups and restore.
  - `.env.example` and `server/config.ts` comments: new or changed settings.
  - `docs/protocol.md`: socket events and their payloads, limits and edge cases (and which `server/room/*.ts` handles them).
  - `docs/api.md`: HTTP routes, auth, admin and addon API contracts.
  - `docs/data.md`: tables, migrations, persistence, usage, history and backups.
  - `docs/server.md`, `docs/client.md`, `docs/testing.md`: modules, configuration/deployment details, client architecture, tests and CI.
  - `CLAUDE.md`: only the overview, the rules and the gotchas (keep it short; details go in `docs/`).
  - `src/components/App/README.md`: the room page.

  Pure bug fixes, refactors and small internal changes don't need doc updates unless they change documented behaviour. A PR that changes documented behaviour without updating the docs isn't ready to merge.

- The fork has diverged heavily from upstream (paid features, accounts and Postgres/Redis removed; SQLite, password auth, redesigned UI, AIOStreams, compose stack with cloudflared). Cherry-pick specific upstream fixes rather than merging. Keep this file and `README.md` (feature list) up to date as features land.

## Commands

```bash
npm install            # node_modules is not checked in; run this first
npm run dev            # backend on :8080, restarts on changes under server/ (node runs .ts directly)
npm run ui             # Vite dev server for the React client (run in a second shell)
npm run typecheck      # client typecheck (src/tsconfig.json)
npm run typecheckServer# server typecheck (server/tsconfig.json)
npm run build          # vite build -> build/ + client typecheck, then the server compiled to dist-server/
npm test               # Vitest, run once (npm run test:watch for watch mode)
npm run check          # both typechecks + tests
npm run format:check   # Prettier check (CI enforces it); npm run prettier to fix
npm run coverage       # tests with V8 coverage (summary in the terminal, HTML in coverage/)
npm start              # production: serves the API and build/ from one process
npm run e2e            # Playwright end-to-end tests against build/ (run `npx vite build` first)
npm run restore-check  # checks the newest backup in $DATA_DIR/backups (or a path) opens and is restorable
```

- CI runs format check, both typechecks, unit tests with coverage and the Vite build (`.github/workflows/nodejs.yml`), plus the e2e suite (`e2e.yml`). Coverage thresholds per area are in `vite.config.ts`: add tests with new code, raise them when coverage goes up.
- Tests are **Vitest**, next to the code as `*.test.ts(x)` (`server/**` in node, `src/**` in happy-dom). Test new logic, especially pure helpers and socket handlers. Socket tests that use room controls must mark their sockets (`data.platformOwner` or the host's `data.userId`).
- E2E (`e2e/`, Playwright): needs `npx vite build` and `npx playwright install chromium`; it starts its own servers (`E2E_PORT` moves them) and never reaches an external service. Use the fixtures in `e2e/helpers.ts`, wait for conditions, never fixed sleeps. Details: [`docs/testing.md`](docs/testing.md).
- Node 24+. The server runs TypeScript directly, so server code must use only **erasable** TS syntax (no `enum`, `namespace` or constructor parameter properties) and relative imports with the `.ts` extension. Production runs the same code compiled to `dist-server/` (`npm run buildServer`), so keep both working. `typescript` is v7 (the native/Go compiler).

## Architecture (overview)

**Server (`server/`)**: Express 5 + Socket.IO (websocket only), one process, no sharding.

- `server.ts` is the process entry (listen, timers, shutdown); `app.ts` `createApp({config?, db?})` builds every route, Socket.IO and the in-memory `rooms` Map without listening, so tests drive it over HTTP. Details: [`docs/server.md`](docs/server.md).
- `room.ts`: the `Room` core (one Socket.IO namespace `/roomId` per room): state, `serialize`/`deserialize`, saving, deleting, connect/disconnect, host changes (`cmdHost`) and the shared helpers, including the wrapped `on(...)` and `hostOnly(...)`. The `CMD:*` handlers live by feature in `room/*.ts` (playback, queue, watchlist, chat, subtitles, sponsorBlock, episodeSegments, screenShare, controls, readyCheck, nextEpisode, episodes, pick, call), each exporting `register…Handlers(room, {socket, on, hostOnly})`. Pure feature logic sits next to `room.ts` (`readyCheck.ts`, `introSkip.ts`, `sponsorBlock.ts`, `episodeSegments.ts`, `subtitleAutoSync.ts`, `nextEpisodeController.ts`, `pickTogether.ts`/`pickController.ts`, `watchlist.ts`, `callState.ts`, `roomAccess.ts`, `roomSettings.ts`, `ghost.ts`, …). Protocol: [`docs/protocol.md`](docs/protocol.md).
- `explore.ts` (Home's hero and catalog rows, `GET /explore`), `usage.ts`/`usageReports.ts` (admin page usage), `audit.ts` (the admin page's activity log: `recordAudit` from admin routes, room controls and auth), `health.ts` (the admin page's Server tab), `roomLifecycle.ts` (save loop, unload, inactivity sweep), `config.ts` (**every server env var with its default and a comment**; add new config here). [`docs/data.md`](docs/data.md).
- `utils/`: SQLite (`db.ts`, schema in `MIGRATIONS`), accounts and guests (`auth.ts`, `session.ts`, `users.ts`, `roomAuth.ts`, `guestToken.ts`), admin API (`adminRoutes.ts`), history, account rooms, backups, ICE servers, YouTube, OpenSubtitles, the SSRF guard (`ssrf.ts`). `addons/`: AIOStreams + Stremio addons (search, meta, streams, subtitles, next episode, Pick together catalogs). [`docs/api.md`](docs/api.md), [`docs/server.md`](docs/server.md).
- Optional integrations are no-ops when their env var isn't set; keep it that way.

**Auth in one paragraph**: with `ADMIN_PASSWORD` blank (open mode) everyone is the platform owner. Otherwise there are accounts (the platform owner from `ADMIN_USERNAME`/`ADMIN_PASSWORD`, members only by invite) and anonymous **guests**, who hold a signed grant for one room (its password, or none while it's off). Every HTTP route picks a guard: public, `requireAccount`, `requirePlatformOwner` or `requireMember` (account or any valid guest grant); new routes must pick one (account-only unless the room page needs it). Rooms have a host account (`Room.hostUserId`); room controls are for the host and the platform owner. Details: [`docs/api.md`](docs/api.md#auth-accounts-and-room-guests), [`docs/protocol.md`](docs/protocol.md#hosts-accounts-and-guests-in-the-room).

**Client (`src/`)**: React 19 + Vite 8 + Mantine 9, a tiny router (`router.ts`; navigate with `navigate()`). `index.tsx` mounts `WatchParty.tsx`, which routes `/`, `/create`, `/watch/:roomId`, `/admin`, `/invite/:token`, `/reset/:token` inside `AuthGate`. The room page is `components/App/` (`hooks/useRoom.ts` composes the feature hooks; **read its README before changing it**); socket events are typed in `components/App/socketEvents.ts`, emit through `room.cmd.*`, never raw strings. Components live in `src/components/<Name>/<Name>.tsx` with CSS modules. Details: [`docs/client.md`](docs/client.md).

- **Always call the server through `apiFetch()` (`utils/api.ts`)**, never bare `fetch` (credentials, 401 handling); other origins use plain `fetch` without credentials.
- **Design system**: `src/theme/tokens.css` defines every `--wp-*` variable, `src/theme/theme.ts` maps them onto Mantine. Use the tokens; never hard-code colours. Copper is the only accent; status colours are `--wp-success`/`--wp-warning`/`--wp-danger`. Use `toast()` for notices.
- `global.d.ts` (repo root) has the types shared by client and server: update it when you change data sent over the socket or an API.

**Data**: one SQLite file `$DATA_DIR/watchparty.db` (WAL; no Postgres or Redis). Rooms live in memory and are saved every second while people are in them; idle rooms unload after 8 h and inactive ones are deleted after `ROOM_MAX_IDLE_DAYS` (unless pinned on the admin page). The compose stack's `backup` sidecar writes verified nightly copies to `$DATA_DIR/backups`. [`docs/data.md`](docs/data.md).

**Configuration / deployment**: copy `.env.example` to `.env`; see `server/config.ts`. `compose.yaml` runs `app` (built on the host, no published ports), `cloudflared` (HTTPS via a tunnel) and `backup`. The Docker image runs compiled JS from `dist-server/`; files the server reads at runtime (like `words/`) must be copied in the Dockerfile. HTTPS is required for camera, mic and screen share. [`DEPLOY.md`](DEPLOY.md), [`docs/server.md`](docs/server.md#build-and-deployment).

## Security rules (never break these)

- **AIOStreams**: `AIOSTREAMS_MANIFEST_URL` embeds the owner's debrid credentials. Use it only in `server/addons/aiostreams.ts`; never send it to the client, log it, put it in errors or commit it (tests use fake `https://aio.example.com/...` URLs). Stream playback URLs carry a reusable credential blob too: **never show them in the UI or logs**. The picker hosts them with a readable name in the fragment (`withDisplayName`), title helpers prefer it, and `src/components/App/noUrlLeak.test.tsx` guards this. History and usage store readable titles, never URLs (`history.url` is server-only). "Download video" (`server/videoDownload.ts`) takes the URL from the room on the server and streams the file through it; keep it that way.
- **Room passwords**: never send `Room.access.password` to a socket that can't control the room, or log it, or put it in anything a guest receives (`REC:roomSettings`, roster, chat). `REC:roomAccess` is emitted per socket (`emitRoomAccess`), not broadcast. Never return `passwordHash` or invite/reset tokens from an API (only the creating call returns a token).
- **Room controls** must go through `hostOnly(...)` (fail-closed `canControl`: the host account or `platformOwner === true`).
- **Every socket handler** goes through the wrapped `on(...)` (errors contained, ghosts blocked), takes its params as `unknown` and validates them.
- **SSRF**: anything that fetches a user-supplied URL must go through `utils/ssrf.ts` (`safeFetch`). Only owner-configured hosts (AIOStreams, custom catalog/SponsorBlock mirrors) use plain `fetch`.
- **Activity log and health**: never put a password, token, URL or key in an audit event's `detail`, and keep `/admin/health` and its integration tests free of keys, URLs and upstream error messages (only `timeout`/`failed`/`not_configured`).
- **Ghost spectate**: new socket commands are blocked for ghosts by default (`GHOST_ALLOWED_EVENTS` in `server/ghost.ts`, `GHOST_ALLOWED_COMMANDS` in `socketEvents.ts`); only add pure reads there. Never leak a ghost: don't add it to the roster, `socketIdMap`, name/picture/ts maps or the call, don't broadcast or log anything on its connect/disconnect, skip `socket.data.ghost` in anything that counts people, and send new private broadcasts `.except(GHOST_ROOM)`. Client: `state.ghost` makes the room view-only; hide new room-wide controls for ghosts.

## Gotchas

- **Voice/video calls** are a P2P full mesh (fine for < 5 people, `CALL_LIMITS.maxMembers` 8; without TURN some pairs can't connect). Call membership is server-side, separate from the roster and never serialized: don't add call state to `User`. New call capabilities go through `CMD:call` fields + `CallTransport.setLocalTrack(kind, …)`, not new relay events. `CallMember.camera` is the only "who has video" signal; `CallMember.wantsVideo` is the receiving side, so anything new that shows remote video must count in `wantsVideo()` (`call/logic.ts`). See [`docs/protocol.md`](docs/protocol.md#voicevideo-call-serverroomcallts-servercallstatets).
- **Volume boost** (`audioBoost.ts`): once the `<video>` is bound to Web Audio it stays bound, and cross-origin media without CORS then plays silent. Every new way of loading media into `#leftVideo` must go through `HTML.setSrcAndTime` (or use MSE/blob/`srcObject`); never bind while the `AudioContext` is suspended or before real media loaded. See [`docs/client.md`](docs/client.md#gotchas).
- **Picture-in-picture** (Document PiP) moves the real `#leftVideo` into the PiP window: while it's there `document.getElementById("leftVideo")` is null, so reach it through `player.html().getVideoEl()` and listen on the element, not `document`. Anything rendered in the window must be a React portal into it without Mantine portals/popovers. See [`docs/client.md`](docs/client.md#gotchas).
- The fullscreen chat panel is a second `Chat` instance: anything in it that portals must go into the player (`portalTarget`), since `document.body` is invisible in element fullscreen. Chat lines with `id: ""` have no person (`isPersonlessLine`).
- **Service worker** (`src/pwa/sw.ts`, production builds only, built by `vite.config.ts`'s `pwaPlugin`): it caches only the app shell (app page navigations network first, hashed `/assets/*` cache first) and must **never** `respondWith` anything else (API, Socket.IO, `/proxy/*`, subtitles, addons, media/Range requests, other origins). Never reload the page automatically for a new version; the "A newer version" toast asks. Browser notifications go through `showNotification` in `utils/notifications.ts` (the worker's registration when there is one). See [`docs/client.md`](docs/client.md#install-as-an-app-pwa).
- New `Room` fields must be added to `serialize`/`deserialize`, or they're lost when an idle room unloads (8 h) and reloads from SQLite.
- `REC:*` emits from async work must check `room.destroyed` first: `io.of()` would recreate a deleted room's namespace.
- Dependabot opens grouped monthly PRs on the fork.

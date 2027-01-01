# Room page (`/watch/:roomId`)

`App.tsx` is a thin layout. State and behavior live in hooks, pure logic lives in `logic/` with unit tests. The room
shell (top bar, sidebar, bottom sheet, settings) lives in `shell/`; the player is in
`player/` (re-exported from `PlayerArea.tsx`), the source picker in `picker/`.

## Data flow

```
useRoom(roomId)                          hooks/useRoom.ts: composes everything below
 ├ useStore(createInitialRoomState)      one RoomState (roomState.ts), get() is synchronous
 ├ useRoomSocket                         socket.io connection, auth handling, typed CMD:* emitters (cmd)
 ├ usePlayer                             HTML.ts / YouTube.ts, play/pause/seek/rate/loop, drift sync, fullscreen, CMD:ts loop (+ CMD:duration)
 ├ useConvert                            probe → direct/convert/fail per device (auto-convert), audio tracks
 ├ useShare                              screen + file share over WebRTC (/iceServers), signalSS
 ├ useChat / usePlaylist / useSubtitles  REC:* handlers and actions for each feature
 ├ useSubtitleSync (subsync/)            subtitle auto-sync: the wand + room claims
 ├ useReadyCheck                         ready-state polling/reporting, REC:readyCheck
 ├ useCall (call/)                       voice/video call: membership, mic, camera, peer connections, speaking, ducking
 ├ usePickTogether (pick/)              Pick together: REC:pick / REC:pickDeck, invitations, CMD:pick
 └ handlers                              maps every server event to the hooks above (REC:host loads media)
```

`useNextEpisode` isn't part of `useRoom`: it runs inside `NextEpisodeCard`.

- **Store** (`hooks/useStore.ts`): socket handlers, timers and player callbacks run outside React's render, so they
  read state with `store.get()` (always current, even right after `store.set()`) instead of a stale closure. Rendering
  uses the `state` snapshot. `store.set(patch)` shallow-merges and re-renders.
- **Socket** (`socketEvents.ts`): `ServerToClientEvents`/`ClientToServerEvents` type every event. Names and payloads
  match `server/room.ts` and `server/room/*.ts` exactly (see `docs/protocol.md`). Use `room.cmd.*` (e.g. `cmd.play()`, `cmd.setMedia(url)`, `cmd.sendChat(msg)`) and
  never emit raw strings. Child components get `cmd` (or one function from it), not the socket.
- **Offline** (`useRoomSocket`, `createRoomCommands`): once the connection has dropped, commands aren't buffered for the
  reconnect. What a person pressed shows a "You're offline" toast (and a line on the player) and only affects this
  device; `REC:host` puts the player back on the room after reconnecting. Exceptions, sent once reconnected
  (`SENT_AFTER_RECONNECT`): chat messages and the History tab's read. Emitters return false when the command was dropped; check `cmd.blockedOffline()` before
  starting something slow (a share).
- **Before the first connection**: there's no socket until the autoplay check is done. The latest video choice
  (`CMD:host`, with its `CMD:videoMeta`) is held from the start until the room's first `REC:host` and then sent once; a
  ghost's is forgotten, and so is one from before a refusal or leaving the room. Anything else pressed without a socket
  is dropped with the offline notice (the chat box keeps its text); once the socket exists, socket.io keeps it for the
  connection.
- **Connection lost**: while socket.io retries, only the "Reconnecting..." banner shows and the video plays on. The
  full-screen card is for a failed first connection and for refusals (room gone, opened in another tab). Guests get no
  Go home on it.
- **Wrong address** (`connect_error: "wrong_origin"`, the page's origin isn't the server's): the full-screen card says so.
- **Auth**: `useRoomSocket` handles `connect_error: "unauthorized"` by calling `notifyUnauthorized()`; `AuthGate`
  sends accounts to the login and guests to the room password screen. `useAuth().role` is `"account"` (signed in)
  or `"guest"` (anonymous, access to this room only); `useAuth().user` is `{id, username, platformOwner}` or null.
  Guests get no Home link, "Leave room", "Account" or "Log out"; with accounts on, their ⋯ menu has "Log in"
  (`useAuth().login()`: the login card, with "Back to the room"; logging in reopens the room as the account). `kicked` (also `connect_error: "kicked"`) and
  `REC:accessRevoked` call `useAuth().roomAccessLost(roomId, reason)` for guests; a kicked account gets a toast and
  goes to `/`.
- **Host and room controls**: `state.roomHost` is the latest `REC:roomHost {isHost, canControl}` (sent on connect and
  after every host change; null until it arrives). `canControlRoom(state)` (`roomState.ts`) gates the room controls:
  room-wide settings, room password, "Remove from room", call moderation, rename and Delete room. Only the room's
  host and the platform owner have them; the server refuses those commands from anyone else too. Roster entries
  carry `isAccount` and `isHost`: People shows a crown badge on the host (only when `authRequired`), and the person
  menu of a signed-in person has "Make host" (`room.cmd.transferHost(clientId)`), which posts a `hostTransfer` chat
  line ("made Alex the host").
- **Guest name prompt** (`shell/GuestNamePrompt.tsx`): an anonymous guest is asked once per device for a display
  name (a modal that can't be dismissed, prefilled with the current random name, with a shuffle button). The answer is
  sent with `CMD:name` and stored like any rename; `localStorage["watchparty-name-confirmed"]` stops it showing
  again. Signed-in people start with their username.
- **Stop video** (anyone): ⋯ menu → "Stop video" or the picker's "Stop video" row → `room.cmd.stopVideo()`, an empty
  `CMD:host`. Everyone's player clears, the chat says "stopped the video" and
  the queue is untouched. Hidden for screen/file shares, which only the sharer ends ("Stop
  sharing"), unless the sharer isn't in the room (`canStopMedia`).
- **Download video** (host and platform owner): ⋯ menu → "Download video", shown when `canDownloadVideo(state)`
  (`shell/download.ts`: `canControlRoom`, not a ghost, and `state.videoMeta.source === "aiostreams"` with a non-share
  video). `downloadRoomVideo(roomId)` asks `GET /rooms/:roomId/download?check=1` (a refusal is a toast), then clicks a
  hidden `<a download>` to our route, which works with the cookie and on phones. The stream URL never leaves the
  server, which decides for itself whether the video is an AIOStreams stream (see docs/api.md).
- **Deleting the room** (host): ⋯ menu → "Delete room" → `DeleteRoomModal` (`components/DeleteRoomModal/`) →
  `room.cmd.deleteRoom()`. `REC:roomDeleted {by}` removes the room from this device's recent rooms; the person who
  deleted it goes Home, everyone else gets `state.roomDeleted` and `App` renders `StatusPage/RoomDeleted` instead of
  the room. Home's Your rooms (and open mode's recent rooms) have the same delete (× → modal → `deleteRoom()` in `utils/rooms.ts`,
  `DELETE /rooms/:roomId`; a 403 means someone else hosts it: `NotRoomHostError`).
- **Chat lines without a person** (`id: ""`, `isPersonlessLine`): the server's `nowPlaying` lines for automatic video
  changes ("Now playing Spring (from the queue)", "… (next episode)"). `Chat` and `ChatOverlay` show them without a
  name, avatar or reaction button.
- **Room password**: `state.roomAccess` is the latest `REC:roomAccess` (`{enabled, password?}`; only the host and the
  platform owner ever get `password`, null until it arrives). They change it with `room.cmd.setRoomPassword({action: "regenerate"} |
{action: "set", password} | {action: "enable", enabled})` and remove people with `room.cmd.kickUser(clientId)`.
  The invite UI (`shell/invite.ts`: `inviteLink()`, `inviteLinkWithPassword(pw)` → `/watch/<room>#pw=<pw>`,
  `roomPassword(access)`) offers "Copy invite link" and, for the host while a password is required, "Copy link with
  password" (top bar Invite menu and the People panel).
- **Player**: `player.current()` is the active `Player` (YouTube iframe or `<video id="leftVideo">`). `local*` actions
  only affect this device, `room*` actions also tell the room. Hls.js and dash.js are imported lazily in `onHost`.
  What the `<video>` shows is often a `blob:` (streams, converted videos, shared files), so its end is reported as
  `HTML.media`, the room's name for it: set wherever a video is loaded, empty for someone else's share.
  The YouTube player's own PLAYING/PAUSED are never sent to the room (nobody can click inside it: no YouTube
  controls, and the gesture layer covers it), so a player that pauses itself (autoplay blocked, background tab) can't
  pause everyone: one that starts on its own is paused again, one that pauses on its own shows "Press play to catch
  up". Play/pause (`roomTogglePlay`) on a device that's paused while the room plays only resumes that device.
  YouTube cues a video in two steps, and a `playVideo` between them is undone (the video stays CUED): so a CUED state
  while the room plays starts the video again (`localPlay`, up to `CUED_RETRIES` per video). Without it a queue
  advance sometimes needed a click. A seek past the end (a SponsorBlock segment that runs to the end usually ends a bit
  after it) leaves YouTube ENDED but reporting the old position, so `YouTube.getCurrentTime()` is the duration while
  ENDED (else `onVideoEnded` took the end for a stale one and the queue didn't advance), and `seekVideo` caps at the
  duration (YouTube restarts a video seeked well past its end).
- **Share state** (`useShare.ts`, `ShareSession`): peer connections and the local stream are mutable, not React
  state. `state.isPublishing` drives the UI. `REC:host` with our own share but no stream for it (a reload, or we
  stopped offline) ends it at once (`endLostShare`); with someone else's share or another video, `leaveShare` closes the
  connections and gives our stream back. The server ends a share whose sharer stays away for 10 s. A
  share that's refused (`REC:shareRefused`, `onRefused`) or loses a race against someone else's (`yieldTo`) gives the
  capture back too, and a file the player as well (`cmd.askHost`); so does a file that can't be played or converted here.

## Files

| File                                      | What                                                                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `App.tsx`                                 | Layout: CSS grid (top bar / stage / sidebar), phone layout with the bottom sheet                                                                             |
| `RoomMessages.tsx`                        | Share/subtitle modals, loading + error overlays, reconnecting banner, error/success toasts                                                                   |
| `PlayerArea.tsx`                          | Re-exports `PlayerArea` and `SyncIndicator` from `player/`                                                                                                   |
| `player/PlayerArea.tsx`                   | The player: media, cues, gestures, auto-hide, keys, OSD, chat overlay/panel, quick chat, call tiles/grid, cards                                              |
| `player/ControlBar.tsx`                   | Overlay controls + speed menu; `SeekBar.tsx`, `SubtitlesMenu.tsx`, `AudioMenu.tsx`, `MoreMenu.tsx` (phone), `PlayerMenu.tsx` (portal)                        |
| `player/SyncIndicator.tsx`                | Sync pill + popover (per-person drift, "Resync me"); `variant="mini"` in the control bar                                                                     |
| `player/SubtitleCues.tsx`                 | Renders the cues at the video's current time (`cuesAt`, not stale-prone `activeCues`) with the device's style                                                |
| `hooks/useMediaSession.ts`                | Media Session API (media keys, lock screen); pure `logic/mediaSession.ts`: metadata, actions, position state                                                 |
| `player/PipView.tsx`, `useDocumentPip.ts` | Picture-in-picture window (video, cues, controls) and its lifecycle; `documentPip.ts`: detection, styles, keys, move                                         |
| `player/ChatOverlay.tsx`, `QuickChat.tsx` | Chat bubbles over the video (8 s + 600 ms fade, max 4) and the `c` input (closes after 5 s empty)                                                            |
| `player/ChatPanel.tsx`, `chatPanel.ts`    | The full chat over the video (fullscreen / sidebar collapsed), `useChatPanel`; pure: availability, width, unread                                             |
| `player/ShortcutsOverlay.tsx`             | The `?` shortcuts overlay (`ReadyCheckPill.tsx`: the ready-check pill)                                                                                       |
| `player/use*.ts`                          | `usePlaybackState` (control state), `useTextTracks`, `useSubtitleStyle` (per device), `useChatPanel`                                                         |
| `player/quickChatIdle.ts`                 | Quick chat's 5 s empty auto-close (pure)                                                                                                                     |
| `player/formatChat.ts`                    | `describeChatCommand(cmd, msg)`: system line text incl. `subtitleOffset`, `roomSettings`, `nowPlaying`                                                       |
| `ui/RoomUi.tsx`                           | `useRoomUi()`: picker open, sidebar collapsed, chat overlay, settings modal                                                                                  |
| `ui/toast.tsx`                            | `toast(message, {tone, action})`                                                                                                                             |
| `shell/RoomTopBar.tsx`                    | Logo, room name, picker trigger, sync slot, avatars, Rooms switcher, invite, sidebar toggle, ⋯ menu                                                          |
| `shell/SidePanels.tsx`                    | Chat / Queue / History / People tabs (shared by the sidebar and the bottom sheet), unread badge                                                              |
| `shell/QueuePanel.tsx`                    | Two views (Up next / Watch later). Up next: now playing + playlist: drag to reorder, play now/next, move, remove                                             |
| `watchlist/`                              | Watch later (your account's list): `WatchLaterList` (the Queue tab's second view), `useWatchLater`, `useWatchLaterSync`, `WatchLaterButton`, pure `logic.ts` |
| `shell/HistoryPanel.tsx`                  | The room's watch history: poster, episode, progress bar or Watched, when; Resume/Play, Add to queue, remove (host)                                           |
| `shell/historyList.ts`                    | History rows' status line ("12 min left · 2 h ago", "Watched · Yesterday") and Play label (pure, tested)                                                     |
| `shell/PeoplePanel.tsx`                   | Invite box, roster (+ voice call icons, speaking ring), rename popover, host: crown, Make host, moderation, removal                                          |
| `shell/SidebarResize.tsx`                 | Drag/keyboard resize of the desktop sidebar (`sidebarWidth.ts`: clamp + localStorage)                                                                        |
| `shell/BottomSheet.tsx`                   | Phone sheet snap points min/docked/full (`sheet.ts`: pure snap logic)                                                                                        |
| `shell/NowPlayingStrip.tsx`               | Phone: title + "Change" under the video                                                                                                                      |
| `shell/RoomSettingsModal.tsx`             | Per-device + room-wide settings (host: title, watch time, ready check, next-episode, skip intro + fallback, SponsorBlock, room pw)                           |
| `shell/Schedule.tsx`                      | Watch time: host form, summary, Add to calendar, top bar chip, empty-player countdown, "It's time" toast                                                     |
| `sponsorBlock/SponsorSkipNotice.tsx`      | "Skipped sponsor (0:32) · Undo" (see SponsorBlock below)                                                                                                     |
| `episodeSegments/`                        | Episode intros/recaps: `EpisodeSkipButton` ("Skip intro"/"Skip recap"), `EpisodeSkipNotice` ("Skipped intro · Undo"); see Episode segments below             |
| `shell/shortcuts.ts`                      | `/` opens the picker; `wp:show-shortcuts` event for the shortcuts overlay                                                                                    |
| `shell/invite.ts`, `roomInfo.ts`          | Invite links (+ `#pw=`), copy + toast; short media titles, per-person playback state                                                                         |
| `shell/roomSettingsForm.ts`               | Pure helpers for the settings form (title, next-episode seconds, room password, skip intro fallback chips/custom)                                            |
| `hooks/`                                  | `useRoom` and the hooks it composes (see Data flow), `useStore`, `useReadyCheck`                                                                             |
| `picker/`                                 | Source picker (see below)                                                                                                                                    |
| `roomState.ts`                            | `RoomState` type and initial values (incl. localStorage-backed prefs)                                                                                        |
| `socketEvents.ts`                         | Typed socket events and `createRoomCommands`                                                                                                                 |
| `Player.ts`, `HTML.ts`, `YouTube.ts`      | Player implementations (HTML.ts: subtitle track selection + cue re-timing)                                                                                   |
| `streamPlayers.ts`                        | hls.js/dash.js for `.m3u8`/`.mpd`: one player per video, stopped (`stopStream`) before anything else loads and when leaving the room                         |
| `audioBoost.ts`                           | Volume boost / Night mode through Web Audio (`AudioBoost`, used by HTML.ts); see Player                                                                      |
| `logic/sync.ts`                           | Leader time, drift controller (`nextDriftAction`), sync status, live-edge offsets, seeks                                                                     |
| `subtitleSearch/`                         | "Search subtitles…" modal, title/episode guessing from file names, sharing a found subtitle                                                                  |
| `logic/subtitles.ts`                      | Offset step/format/normalize, `retimeCues`, SRT → WebVTT, subtitle style sizes                                                                               |
| `logic/subtitleCarry.ts`                  | Keeping a viewer's subtitles on (same language) or off when the video changes to the next episode                                                            |
| `logic/subtitleText.ts`                   | Subtitle file decoding (UTF-8/UTF-16/Windows-1252) and clean-up: mojibake repair (`â™ª` → `♪`), ASS tags stripped                                            |
| `logic/autoHide.ts`                       | `IdleTimer`: 2.5 s auto-hide with holds (paused, hover, menu, quick chat, chat panel)                                                                        |
| `logic/gestures.ts`                       | Tap zones (40/20/40) and `TapDetector` (single vs double tap/click)                                                                                          |
| `logic/shortcuts.ts`                      | `resolveShortcut(event)` (ignored while typing / in modals) and the overlay's rows                                                                           |
| `logic/media.ts`                          | `classifyMedia(url)`, display names, `shortUrlTitle` for links, sharer lookup                                                                                |
| `logic/chat.ts`                           | Immutable chat updates (append with 100 cap, reactions), chat sound rule                                                                                     |
| `logic/playlist.ts`                       | What happens when a video ends (loop / playlist next / next fileIndex)                                                                                       |
| `logic/playback.ts`                       | `decidePlayback()`: direct / convert / fail per device, `chooseAudioTrack` (auto-convert)                                                                    |
| `logic/durationReport.ts`                 | When to send `CMD:duration` (watch history's finished flag): media change or every 30 s                                                                      |
| `logic/readyCheck.ts`                     | Ready check: buffered-ahead readiness, stall tracking (`StallTracker`), pill/toast text                                                                      |
| `nextEpisode/`                            | "Up next" card over the player, `useNextEpisode` (offers + toasts), pure logic                                                                               |
| `logic/introPreload.ts`                   | When to load the part after an intro the room is about to skip (`hooks/useIntroPreload.ts`)                                                                  |
| `episodes/`                               | The episode list in the player's drawer: `EpisodeList`, `useEpisodePlay` (plays/queues, follows the answer), pure `logic.ts`                                 |
| `introSkip/`, `logic/introSkip.ts`        | "Skipped intro (1:30) · Watch from start" notice over the player; m:ss format, presets, when the notice shows                                                |
| `subsync/`                                | Subtitle auto-sync: signal processing, worker, `useSubtitleSync`, the wand (`AutoSyncButton`)                                                                |
| `logic/sdp.ts`                            | SDP tweaks for WebRTC (Safari offer fix, stereo/multichannel Opus)                                                                                           |
| `pick/`                                   | Pick together: `usePickTogether`, the dialog (`PickTogether.tsx`), `Deck.tsx`, `Outcome.tsx`, pure `logic.ts`                                                |
| `call/`                                   | Voice/video call: `useCall`, `CallControl`, `CallPanel`, `VideoTiles`, `MeetingView`, transport, logic (see below)                                           |
| `hooks/useRoom.*.test.tsx`                | The real `useRoom` by feature (connection, playback, session) over a fake socket; `App.test.tsx` is the whole page. Harness: `src/test/roomHarness.tsx`      |
| `roomRoles.test.tsx`                      | Host vs member vs guest room page: settings, password, remove, Make host, name prompt                                                                        |

## Room shell

- **Desktop:** `App.module.css` grid: top bar (`--wp-topbar-h`, 52px) over the black stage, plus the sidebar column
  (`--room-sidebar-w`). The width is clamped to 280–560px, remembered in `localStorage` (`wp-sidebar-width`), and
  shrunk on narrow windows so the video keeps 400px. Collapsing animates the column to 0 (`useRoomUi().toggleSidebar`).
- **Phone (≤ 768px):** top bar 48px, 16:9 stage, `NowPlayingStrip`, then the sidebar becomes a fixed bottom sheet. Its
  height comes from the snap point (`sheet.ts`); drag the handle, tap it to toggle docked/full, or use ↑/↓.
- The panels stay at the same place in the React tree at every breakpoint, so `Chat` (and `room.chatRef`) keeps its
  state. `SidePanels` sets `state.currentTab` to the visible tab or `"none"` so `useChat` counts unread messages.
- **History tab** (`HistoryPanel`): mounting it sends `CMD:historyList` (`room.cmd.historyList()`); `REC:history`
  fills `state.history` (null until then) and keeps it current while the socket is subscribed, and `useRoom`'s
  `connect` handler asks again after a reconnect once it was opened. Rows look like the Queue's (`qItem`, `thumb`)
  with a copper progress bar on the thumbnail. Play (`cmd.historyPlay(id)`) resumes for everyone where the room left
  off (from the start once finished), the ⋯ menu adds to the queue (`historyQueue`) and, for `canControlRoom(state)`,
  removes the entry (`historyRemove`). Entries only ever carry titles, never
  URLs.
- Breakpoints: ≤ 1100px hides the avatars, ≤ 960px turns Invite into an icon, ≤ 768px is the phone layout.
- `<SyncIndicator room={room} />` sits at the start of the top bar's right-hand group (`RoomTopBar.tsx`) and
  `<SourcePicker room={room} />` at the end of `RoomLayout` in `App.tsx`. The picker opens via `useRoomUi().openPicker()` (top bar trigger, `/`, phone "Change"); the Queue tab's "Add to
  queue" uses `openPicker({ mode: "queue" })`.
- **Room settings:** `state.roomSettings` (`RoomSettings`: `title`, `readyCheck`, `nextEpisodeOffset`, `autoSyncSubtitles`, `skipIntro`, `skipIntroFallback`, `sponsorBlock`, `notifications`) comes
  from `REC:roomSettings` (on connect and after every change) and starts as `DEFAULT_ROOM_SETTINGS` (`roomState.ts`).
  Change it with `room.cmd.setRoomSettings(patch)`; the server normalizes, broadcasts to everyone and posts a debounced
  `roomSettings` chat line. The settings modal sends the title on blur/Enter, the ready check switch immediately and the
  next-episode seconds 500 ms after the last change. Skip intro (`SkipIntroSetting`) is a switch ("Skip intros
  automatically", sent at once) and, while it's on, the fallback (`SkipIntroFallbackSetting`): a row of chips (None,
  15s, 30s, 45s, 1:00, 1:30, 2:00) sent on click, plus Custom with a seconds input (1–600, shown as m:ss) sent like the
  offset; `roomSettingsForm.ts` has `skipIntroToSend`/`skipIntroChip`, `logic/introSkip.ts` `describeSkipIntro` (the
  read-only summary). `roomDisplayName(roomId, title)` names the room in the top bar,
  the tab title and recent rooms. Ready check and the next-episode card read `state.roomSettings` directly.
  The "Everyone in this room" section (and its `RoomPasswordSettings`: masked password with show/copy, Regenerate,
  Set your own, "Require a password" switch) is only rendered for the room's host (`canControlRoom`); everyone else sees a note (plus the current skip
  intro, read-only).
- **Notifications** (`hooks/useRoomNotifications.ts`, `shell/Notifications.tsx`, pure logic in
  `src/utils/notifications.ts`, all tested): only while `roomSettings.notifications` is on (host switch in the settings
  modal, default off) `useRoomNotifications(room, roomId, roomName)` (in `App.tsx`) diffs the room
  state after the first roster (what was there on join isn't news) and, while `document.visibilityState` is hidden,
  shows a `Notification` for: chat from others (`isPersonMessage`: no system, personless or own lines; links replaced
  by `[link]`, truncated), people joining, a new `roomMedia` (after 1.5 s so `videoMeta`
  can arrive; `videoTitle` never returns a URL), a ready check that starts waiting for us and a call starting while we're
  not in it, plus the scheduled start (`useScheduleAlarm`'s `onAlarm`). Tags are `wp:<roomId>:<kind>`, so each kind
  replaces the last; `createNotifyLimiter` allows one per kind per 8 s and 6 a minute, chat and joins held back are
  collapsed into the next one ("3 new messages · Room"), the rest dropped. With the service worker (production builds)
  `showNotification` goes through `registration.showNotification` (the only way Android Chrome allows) and the
  worker's `notificationclick` focuses the room's tab or opens it again; without one, `new Notification`. Clicking
  focuses the tab; coming back clears everything. The tab title gets `(n)` for unread chat while hidden (`titleWithBadge`), which needs no permission.
  Per device (`localStorage` `wp-notifications`: on/off, unset = not asked): `useNotificationPrompt` shows one toast per
  page load ("Get notified…? Turn on / Not now"); only Turn on calls `Notification.requestPermission()`. The settings
  modal's "Notify me on this device" switch (shown while the room has them on) turns it on/off and explains a blocked
  permission instead of asking again. `notifyStatus` combines it all (`off | ask | on | denied | unsupported | declined`).
  Home (`components/Home/useHomeNotifications.ts`) polls `GET /rooms/mine` every 60 s only while hidden, permission is
  granted, the device didn't turn them off and a hosted room has `notifications`; a room going from 0 people to more
  notifies (`roomsSomeoneJoined`).
- **Scheduled watch time** (`shell/Schedule.tsx`, pure helpers in `src/utils/schedule.ts`, tested): `state.schedule`
  (`RoomSchedule | null`) comes from `REC:schedule` (connect and every change); the host sets it with
  `room.cmd.setSchedule({at, note?} | null)` (see docs/protocol.md). Times are absolute and always shown in this device's
  timezone and locale (`formatScheduleWhen`: "Today 21:00", "Tomorrow …", "Fri 21:00" within a week, else
  "Sat 19 Dec, 21:00"; `formatCountdown`: "in 2 days", "in 1 day 3 h", "in 2 h 15 min", "now", "started 10 min ago").
  `ScheduleSetting` (host, in "Everyone in this room" under the title) has native date and time inputs (local time,
  `toInputValues`/`fromInputValues`; starts at the next full hour at least an hour away), an optional note (≤ 80),
  Schedule/Update and Clear; `scheduleInputError` explains a past or too-far time before the server would refuse it.
  Everyone else gets `ScheduleSummary`. `AddToCalendar` downloads an .ics made in the browser
  (`buildIcs`: UID from the room id and start, DTSTART/DTEND in UTC, 2 h, SUMMARY = note or room name, URL and
  DESCRIPTION = `scheduleRoomLink(origin, roomId)`, which is built from the room id only, so it never carries `#pw=`) or
  opens a Google Calendar template link (`googleCalendarUrl`). `ScheduleCountdown` sits at the top of the empty-player
  card ("Movie night starts in 1 h 20 min" + when; "started 10 min ago" until it expires); `ScheduleChip` is in the top
  bar only while something else is on screen (media or the meeting view), until 30 min after the start ("Now"), and
  opens the settings. `useScheduleAlarm` (in `RoomLayout`) toasts "It's time: <note or room name>" and sets the player
  notice (fullscreen) at the start, for people in the room at that moment (not more than a minute late); nothing plays
  by itself. `useNow` (`src/utils/useNow.ts`) re-renders the countdowns.

## Source picker (`picker/`)

- Mount once inside `RoomUiProvider`: `<SourcePicker room={room} />`. It renders the palette when
  `useRoomUi().pickerOpen` is true, shows the room-wide playback-issue toasts and fills `state.subtitleTracks`
  (auto subtitles, `useAutoSubtitles`) from `/addon/subtitles` while `state.videoMeta` is set.
- `useRoomUi()`: `openPicker(opts?)` (`{mode: "queue"}` makes Enter/primary buttons add to the queue; a click event
  is ignored, so `onClick={ui.openPicker}` is fine), `openPickerAt({kind: "search", query} | {kind: "streams",
videoMeta} | {kind: "title", title}, {mode}?)` ("Pick another", Watch later), `pickerTarget`, `pickerMode`.
- `PickerPalette.tsx` is the testable view (props: `actions: PickerActions`, `target`, `mode`). `SourcePicker.tsx`
  maps the actions onto the room (`usePickerActions`): links use `cmd.setMedia` / `playlist.add` like the old toolbar,
  share actions open the existing `ScreenShareModal` / `FileShareModal` via `store.set`.
- Levels (a frame stack): root (empty state: "Stop video" while a non-share video plays (not in queue mode), share
  actions + recent sources; pasted link: type badge (+ a note for YouTube playlists, which the server expands, see
  `docs/protocol.md`) + Play now / Add to queue; text: chips All / Movies & Shows / YouTube, poster grid + YouTube list) → title (movie: header +
  streams; series/anime: season selector + episodes) → episode (header + subtitles found + streams). Esc goes back one
  level then closes, Backspace in an empty input goes back, breadcrumbs are buttons.
- Keyboard model (`options.tsx`): each row registers with `useOption(id, {primary, secondary})`, the input keeps
  focus with `aria-activedescendant`, ↑/↓ follow DOM order, Enter = primary, Shift+Enter = secondary.
- `api/addons.ts` is the typed `/addon/*` + `/youtube` client (AbortSignal everywhere, `createDebouncedSearch`
  250 ms; `GET /addon/status` `{streams: false}` or a 503 `aiostreams_not_configured` hides Movies & Shows for the
  session, since title search itself works without AIOStreams). `useLoad.ts` caches results 5 min.
- **Playing a stream** hosts `withDisplayName(stream.url, "Title · S02E04")` (`logic/media.ts`: the name rides in
  the URL fragment, so `getMediaDisplayName`/`shortMediaTitle` show it and never the credential-bearing URL) and sends
  `cmd.setVideoMeta(url, meta)`. Queue items carry `{name, img, meta}` and restore the meta when played. Recent
  sources (`wp-recent-sources`) store AIOStreams picks as title/episode, never the playback URL.

## From Home: the Rooms switcher and the pending picker

- The top bar has the **Rooms** switcher (`components/RoomSwitcher/RoomSwitcher.tsx`, icon only here) for accounts:
  the account's other rooms (hosted and recently joined; open mode: this device's recent rooms) with a live dot where
  people are, and "You're here" on this one. Never for guests (they have only this room) or ghosts. It shares
  `utils/roomList.ts` with Home.
- Home's Watch buttons (hero, a title's details) open a room with the source picker on a title or an episode: Home
  stores a one-shot `PickerTarget` for that room in `sessionStorage` (`utils/pendingPicker.ts`, `wp-open-picker`,
  never a URL, stale after 2 min) and `usePendingPicker(roomId, ui.openPickerAt)` (`hooks/usePendingPicker.ts`,
  mounted in `RoomLayout`) opens it once. Home's Watch later row uses its own hint instead (`setOpenHint`, below).

## Watch later (`watchlist/`)

- Your account's own list of titles to watch some day (server: `server/watchlist.ts`, `server/utils/watchlistStore.ts`,
  see `docs/protocol.md`); the same list is on Home. `state.watchlist` is the latest `REC:watchlist`, which the server
  sends only to your own account's sockets (never a URL: saved links keep theirs on the server). Change it with
  `room.cmd.watchlist(cmd)` (`WatchlistCommand`).
- **Accounts only**: `useCanWatchLater(room)` (`useAuth().role === "account"` and not a ghost; open mode counts as the
  owner's account). Guests and ghosts get no Watch later view and no save buttons anywhere (picker header, URL view,
  Pick together's deck, match and shortlist).
- **Queue tab**: a `SegmentedControl` switches between **Up next** (the queue, as before) and **Watch later**
  (`WatchLaterList`, with counts in the labels; switching to it asks for the list again with `{action: "list"}`). A row
  is a button: a saved link plays for the room (`{action: "play"}`), a saved title opens the source picker on its
  streams. The ⋯ menu has Find streams / Play now, Add to queue, Move up/down and Remove (× too). The footer's "Find
  something to save" opens the picker.
- **Opening a saved title** (`useWatchLater.use(item, mode)`): sends `{action: "open", id}` and waits for
  `REC:watchlistOpen` (`state.watchlistOpen`): `meta` opens `openPickerAt({kind: "streams", videoMeta}, {mode})` (the
  movie, or your next unwatched episode of a series), null (or no answer within `OPEN_TIMEOUT_MS`) opens the
  title's view (`openPickerAt({kind: "title", title})`). "Add to queue" does the same in queue mode, so the stream
  goes to the queue. Without AIOStreams (`probeAddonsStatus()`) it says so in a toast and opens the picker to paste a
  link. Saved links play or move to the queue on the server and leave the list.
- **`useWatchLaterSync(room, roomId)`** (mounted once in `App.tsx`): asks for the list again when the window gets
  focus (it may have changed on Home or in another room; changes aren't pushed across rooms), and opens the saved
  title Home sent you here for (the one-shot `sessionStorage` hint from `setOpenHint`, see `docs/client.md`) once it's
  in the list.
- **Saving**: `WatchLaterButton` ("Watch later" / "On Watch later", `aria-pressed`) in the picker's title header
  (movies and series, `PickerActions.watchLater`, which `usePickerActions` builds from `state.watchlist`, undefined
  for guests and ghosts), on Pick together's match reveal and (as a bookmark icon) on shortlist rows for catalog
  titles (`isCatalogCard`), and "Watch later" next to Play now / Add to queue for a pasted link (`UrlView`; the picker
  closes with a toast). The title buttons toggle: a saved title is taken off the list again.
- `openPickerAt(target, {mode})` takes the picker mode now, and `PickerTarget` has `{kind: "title", title}`.
- Saving posts no chat line (the list is personal). Old `watchlistAdd` lines ("saved Heat for later") from when the
  list was per room still render (`player/formatChat.ts`).

## Auto-convert

- `useConvert.playUrl(src, time)` handles every direct link (`REC:host`): with the per-device **"Auto-convert when
  needed"** setting on (`state.convertEnabled`, `localStorage` `wp-auto-convert`, default on), it calls
  `probeMedia(url)` (`utils/clientTranscode.ts`: mediabunny reads the container/tracks via range requests and
  measures `canPlayType` / `MediaSource.isTypeSupported` / WebCodecs decode+encode per track), then
  `decidePlayback()` (`logic/playback.ts`, pure) picks **direct**, **convert** (copy what plays, re-encode the rest,
  with `chooseAudioTrack`: original language, AAC/Opus > AC-3/E-AC-3 > DTS/TrueHD, no commentary) or **fail**.
  **Audio language carry** (`logic/audioCarry.ts`): picking a track in the Audio menu while converting a link
  remembers its language per device: per show (`showId` of `videoMeta`) in `localStorage` `wp-audio-lang` (50 shows),
  plain links (no `videoMeta`) only for the page, movies never. `playUrl` reads it after the probe (by then
  `REC:videoMeta` has arrived) and passes it to `decidePlayback` as `preferLanguage`: a usable track in that language
  beats the original language, and a file whose default track is another language is converted to switch (codes are
  compared with `sameLanguage`, so `chi`/`zho` match). File shares aren't remembered.
  **Switching tracks while playing directly**: a `<video>` in Chromium/Firefox only plays a file's default audio track
  (no `audioTracks` API), so after a probe that decides **direct**, `switchableAudioTracks(probe, playingId)`
  (`logic/playback.ts`, pure) lists the playing track plus every track the converter could play with this video, and
  `useConvert` puts them in `state.audioTracks` (none when there's nothing to switch to, or when the probe failed).
  Picking another one in the Audio menu (`setAudioTrack`) restarts the link through the converter on that track from
  the current time (`SWITCH_TRACK_REASON`, toast via `onConvertStart`; it resumes unless the room is paused) and
  remembers the language like a pick while converting.
  If the probe can't read the URL (no CORS, timeout) it plays directly. A decode error during direct play falls back
  to conversion when possible. With the setting off it plays directly and only reports failures.
- `state.playback` is the decision; `room.convert.status` (`getConvertStatus`) is `{label: "Converting · 34%
buffered", progress, heavy, reason}` or null; `picker/ConvertStatus.tsx` renders it as a pill for the player.
- Failures send `cmd.reportPlaybackIssue(reason)`; every client toasts "Alex can't play this stream: …" with
  "Pick another" (opens the picker on the same title's streams via `videoMeta`) and, for viewers whose device can play
  it, "Share converted stream" (`share.startUrlShare`: converts once and publishes it over the file-share pipeline,
  then re-attaches the `videoMeta` to the `fileshare://` media).

## Next episode

- Server-authoritative (`server/nextEpisodeController.ts`). `useNextEpisode` sends `cmd.nextEpisode({action: "offer",
url, time, duration})` every 5 s while this player is inside the card's window (`nextEpisodeOffset(state, duration)`
  in `logic.ts`: from the current video's credits in `state.episodeSegments`, else
  `state.roomSettings.nextEpisodeOffset` seconds before the end; `server/nextEpisodeWindow.ts` is shared with the
  server) of an AIOStreams episode with an empty queue and no loop (`shouldOfferNextEpisode`); `usePlayer.onVideoEnded` sends
  `{action: "ended", url}`. `state.nextEpisode` is the latest `REC:nextEpisode` (+ `at`).
- `NextEpisodeCard` (mounted in `PlayerArea`, so it shows in fullscreen) renders `offered`: thumbnail/poster, "Up next ·
  S01E03 · Title", the countdown (`startAt - this player's currentTime`, so it pauses with the room; the progress bar spans the same
  window, e.g. the whole credits) and Play now /
  Cancel (room-wide). `cancelled`/`starting`/`failed` become a toast + the player OSD; `failed` offers "Open picker"
  (on the next episode's streams when it's known). No Esc shortcut: Esc already exits fullscreen/menus.
- The card never gets a URL: the server keeps the stream and hosts it with `withDisplayName` + `videoMeta`.

## Episode list

- The control bar's **Episodes** button shows while `state.videoMeta` is an episode (`listedEpisode`; not for ghosts). It
  opens a `PlayerMenu` with `size="drawer"`: a panel as tall as the player (so it works in fullscreen), or the bottom
  sheet on a phone. Opening it is local.
- `EpisodeList` loads `getMeta` through the picker's `useLoad` cache and opens on the current episode. Watched / In
  progress marks come from the account's series progress (`GET /history/series`, Home's `titleDetail.ts` rules: everything
  before the account's episode counts as watched); guests have none. Unaired episodes can't be played.
- Choosing an episode sends `cmd.episodePlay({id, mode})`; with more than one person in the room it asks first. The
  server picks the stream (no URL reaches the list) and answers `state.episodePlay`. `useEpisodePlay` lives in
  `ControlBar`, so a failure after the list was closed becomes a toast. "Choose stream" leaves fullscreen and opens the
  source picker on the episode.
- Kitsu lists each anime season as its own show. `getAnimeSeasons` (`GET /addon/seasons`) finds the others, shown as
  chips above the list (`seasonLabels` drops the words their names share); choosing one loads that show's episodes. When
  the lookup fails, only the current season is listed.

## Skip intro (fixed fallback)

- Server-authoritative (`server/introSkip.ts`): with `roomSettings.skipIntro` on and a `skipIntroFallback`, a new
  video's `REC:host` already carries `videoTS = skipIntroFallback`, so the normal load path (`setSrcAndTime`/`playUrl(src, time)`, the `canplay` join
  seek via `getJoinSeekTarget`) starts everyone there; there is no client-side skipping.
- `REC:introSkip {seconds}` follows `REC:host` when a skip happened; `useRoom` stores it as `state.introSkip` (+ `at`)
  and clears it on every `REC:host`. `IntroSkipNotice` (mounted in `PlayerArea`, bottom-right above the controls, so
  it shows in fullscreen) shows "Skipped intro (1:30) · Watch from start" for 10 s (`showIntroSkipNotice`: not for
  live streams). The button is `player.roomSeek(0)`, a normal seek with a chat line; the server then sends
  `REC:introSkip null` to everyone, which hides it.
- Too short for the skip (a `CMD:duration` under 5 min or under 2× the skip, while nobody has played/paused/seeked
  and the room is within 30 s of the skip point): the server clears `tsMap` and sends `REC:introSkip null`,
  `REC:seek 0` and, if the room is playing, `REC:play`. The undo often reaches players that are still loading: the
  `canplay` join seek starts from `roomPositionRef` (REC:host's start, replaced by every `REC:seek`), so it lands at 0
  and not past the end. `state.introSkipStart` (the skip point, kept after the notice is hidden, cleared by any seek
  or video change) makes `onVideoEnded` ignore the "ended" of a start past the end, and so does a player that's no
  longer near its end (an "ended" queued before the join seek moved it back).

- Episode timestamps that arrive later (an intro, or a confirmed "no intro") replace a still-fresh fixed skip: an intro
  at the very start is skipped straight away (`REC:introSkip null`, `REC:seek <intro end>`, `REC:episodeSkip`),
  otherwise the room goes back to 0 the same way (`REC:introSkip null`, `REC:seek 0`) and the real intro is skipped
  when players reach it; see Episode segments.

## Episode segments (intro, recap, credits)

- The server looks up the current catalog video's timestamps (`server/episodeSegments.ts`: IntroDB, TheIntroDB,
  AniSkip; only videos with `VideoMeta`) and sends `REC:episodeSegments {video, segments: [{id, kind, start, end}],
unskipped}` (also on connect, and again once `CMD:duration` resolves credits that run to the end); `useRoom` keeps it
  in `state.episodeSegments` and clears it (and `state.episodeSkip`) on every `REC:host`.
- Auto skip: `useEpisodeSegments` reports `CMD:episodeSkip {id}` for intros while `roomSettings.skipIntro` is on and
  someone didn't choose to watch it (`autoSkipEpisodeSegments` in `logic/episodeSegments.ts`). It and
  `useSponsorBlock` share `useSegmentReports` (poll 4× a second while playing, not paused, loading or live; report
  when `segmentAt` from `logic/segments.ts` finds us inside one, not in its last 0.75 s; once per 3 s per segment).
  Every viewer reports; the server skips on the first. Ghosts never report.
- Skip button: `EpisodeSkipButton` (in `PlayerArea`, not for ghosts, bottom-right above the controls like the notices,
  so it works in fullscreen; smaller on phones) shows "Skip intro"/"Skip recap" while `playback.currentTime` is inside
  one of `skipButtonSegments`: recaps always, intros the room doesn't skip on its own (setting off, or unskipped).
  Credits never (seek bar only; their start shows the next-episode card). Pressing it sends `CMD:episodeSkip {id, manual: true}` (anyone may, like a seek; the
  server posts "skipped the intro" in chat).
- A skip is a `REC:seek` to the segment's end plus `REC:episodeSkip {id, kind, start, end, manual}` →
  `state.episodeSkip`. `EpisodeSkipNotice` (the shared `SkipNoticeView` from `SponsorSkipNotice.tsx`; the fixed-skip
  notice hides while it's up) shows "Skipped intro (1:00) · Undo" for 8 s (no Undo for ghosts). Undo sends
  `CMD:episodeSkip {id, action: "undo"}`: unskipped (no more auto skips of it), `REC:episodeSkip null`, everyone back
  to its start with a normal seek chat line.
- Preload: while the room skips an intro on its own, `useIntroPreload` has the part after it ready, so nobody buffers
  after the skip. Converted files: `ClientTranscoder.setSkips` stops converting 3 s into the intro and continues at its
  end; Undo, turning Skip intro off or running into the gap (the skip never came) converts the intro after all. Files the
  browser plays itself: from 25 s before the intro, once the player has enough for itself, a second unattached
  `<video>` on the same URL waits at the intro's end. Chromium and Firefox share downloads between videos on a page
  (same URL and `crossorigin`); WebKit doesn't, so it's skipped there (`logic/introPreload.ts`). How much of the intro
  a directly playing file loads before the skip is up to the browser. Playwright's request interception
  (`context.route`) turns that sharing off.
- `SeekBar` marks the episode segments (`episodeSegments` prop, `data-kind`, lighter than SponsorBlock's) and names
  them in the hover tip ("Intro", "Recap", "Credits").

## SponsorBlock

- The server looks up the current YouTube video's segments (`server/sponsorBlock.ts`, every skip category) on each host
  change while `roomSettings.sponsorBlock` has a category, and sends `REC:sponsorSegments {video, segments,
unskipped}` (also on connect); `useRoom` keeps it in `state.sponsorSegments` and clears it on every `REC:host`.
- `activeSponsorSegments` (`logic/sponsorBlock.ts`) = the enabled categories minus `unskipped`. `useSponsorBlock`
  (through `useSegmentReports`, shared with episode intros) polls the YouTube player 4× a second while playing (not paused, loading or live) and sends
  `CMD:sponsorSkip {uuid}` when we're inside one (`sponsorSegmentAt`, not in its last 0.75 s; once per 3 s per
  segment). Every viewer reports; the server skips on the first and ignores repeats for 5 s, so the earliest player
  wins.
- A skip is a `REC:seek` to the segment's end for everyone (no chat line) plus `REC:sponsorSkip {uuid, category, start,
end}` → `state.sponsorSkip`. `SponsorSkipNotice` (in `PlayerArea`, the intro notice's spot and styles; the intro
  notice hides while it's up) shows "Skipped sponsor (0:32) · Undo" for 8 s. Undo sends `CMD:sponsorSkip {uuid,
action: "undo"}`: the server marks it unskipped (new `REC:sponsorSegments`), sends `REC:sponsorSkip null` and seeks
  everyone back to its start with a normal seek chat line.
- `SeekBar` marks the active segments (`segments` prop, `--wp-success`) and names the category in the hover tip.
- Settings: `SponsorBlockSetting`, a multi-select chip row of the categories (`SPONSOR_CATEGORY_LABELS`); none = off.

## Player

- `PlayerArea` is `position: absolute; inset: 0; container-type: size` inside the stage and is the **fullscreen
  target** (`player.toggleFullscreen()`; iOS without element fullscreen falls back to `webkitEnterFullscreen` on the
  video; phones lock to landscape where supported). Menus portal into it (phone outside fullscreen: bottom sheet in the
  body), so controls, menus, chat bubbles and quick chat work in fullscreen.
- **Nothing playing**: the "Nothing playing" card with Play something, or, while
  someone is in the voice call, the **meeting grid** (`call/MeetingView.tsx`, see **Meeting view** under the call). No
  control bar either way: it only shows with media.
- **Buffering spinner** and `state.buffering`: `usePlayer` samples the `<video>` every 250 ms with `StallDetector`
  (`logic/stallDetector.ts`, pure). While the room and the element play, it's buffering when `waiting` (until
  `playing`/`canplay`/`emptied`) or `readyState < HAVE_FUTURE_DATA` has lasted 400 ms, or when `currentTime` hasn't
  moved for 600 ms. The last one catches stalls the browser reports late or never (Chromium can freeze the picture for
  a second or two before `waiting`); it's off during the first load, in hidden tabs, at speed 0, in the last 0.3 s and
  for screen/file shares. Recovering clears it at once. YouTube's BUFFERING state applies directly. `state.buffering`
  drives the spinner in the centre of the player (not during the first load, which has its own loader, or for YouTube,
  which draws its own; it never takes clicks), the sync status, the drift controller backing off and the ready check.
- Controls read the player through `usePlaybackState` (`<video>` events; YouTube polled every 250 ms). They auto-hide
  with the cursor after 2.5 s while playing (`IdleTimer`), and stay while paused, hovered, or a menu/quick chat is open.
- The bar fits every player width (container queries in `Player.module.css`, `e2e/control-bar.spec.ts`): next to the
  sidebar a narrow player drops the boost badge, then ±10 s (arrow keys, double-tap, seek bar), then the duration, and
  shrinks the buttons; the volume slider takes the time's place while it's open. Never hide a control there that has no
  other way in. A phone upright shows only the sync pill's dot in fullscreen, and no time below 340px.
- **More controls** (`MoreMenu.tsx`, phone layout only, in and out of fullscreen): the volume, speed, loop and
  picture-in-picture that the bar hides there (`desktopOnly`), for the same people and media as on desktop: no speed
  and loop for ghosts, no picture-in-picture for YouTube or where the browser has none. Each says "just you" or "for
  everyone". It stays open while used (picture-in-picture closes it), a tap outside or Esc moves the focus back to its
  button, and everything in it is at least 44px to touch. iPhones and iPads don't let a page set the volume
  (`useCanSetVolume`), so there it's only mute. A new `desktopOnly` control without another way in goes in here too.
- **Click** on the video = play/pause for everyone (others get "Alex paused": `REC:play`/`REC:pause` carry a
  `PlaybackActor`), **double-click** = fullscreen. Touch: tap = show/hide controls, double-tap left/right = ∓10 s with
  a ripple, centre = fullscreen. Speed and loop are room-wide (`CMD:playbackRate`, `CMD:loop`).
- Keys (window listener, ignored while typing, in a modal or inside a `data-no-shortcuts` area such as the chat panel;
  Esc always reaches it; a control focused with the keyboard keeps its own Space, Enter and arrows, while after a mouse
  click on it Space still plays/pauses, `trackControlFocus`): space/k (Space toggles on release; held for 300 ms while playing a video with a duration it
  sets the room to 2× via `CMD:playbackRate (2, {hold: true})` and restores the previous rate on release or window
  blur, `logic/spaceHold.ts`; hold changes post no chat line), ←/→, ↑/↓, m (the mic while in a voice call), v (the camera, only in a call), f, c
  (the open chat panel's input, else quick chat in fullscreen or with the sidebar collapsed, else
  `chatRef.current.focusInput()`; `chatKeyTarget`), Shift+C (the chat panel), `[`/`]`, `?` (also `wp:show-shortcuts`).
- **Quick chat** (`QuickChat.tsx`, `c`): a one-line input over the video. Enter sends and closes it, and it closes on blur when empty; Esc closes it
  outside fullscreen (in fullscreen the browser takes Esc and exits fullscreen). Backspace in the already empty input
  closes it too (not the Backspace that deletes the last character, not a held-down repeat, not with the emoji picker
  open). It also closes by itself after
  **5 s empty** (`quickChatIdle.ts`, pure): the countdown starts when it opens and again whenever the input becomes
  empty, and any text (not just spaces) cancels it. A small ring next to the input empties over those 5 s (`aria-hidden`; a still ring
  with reduced motion) and is hidden while there's text. The bar shows only an Enter hint. The emoji button ("Insert
  emoji") opens the Chat's emoji-mart picker (`Chat/EmojiPicker.tsx`), portaled into the player container (the
  fullscreen element) above the bar; it shrinks to fit short players and shows 7 per row on phones. Picks go in at the
  caret (replacing a selection, `insertText.ts`, pure), focus stays in the input and the picker stays open for more.
  While it's open the countdown is paused and the ring hidden; closing it with the input empty restarts the full 5 s
  (`emptySinceAfterPicker`). Esc closes only the picker first (outside fullscreen), a click outside it (but not on the
  bar) closes it, and the picker is a `data-no-shortcuts` zone, so typing in its search box never triggers player
  shortcuts. Just above the bar, the **last 3 messages** people typed (older history too, oldest first, "You" for your
  own, clamped to 2 lines, same look as the bubbles) give context for the reply: `recentConversation()`
  (`quickChatPreview.ts`, pure) skips system and personless lines, so nothing shows without conversation. It's a
  labelled `role="log"` region, updates live (a new message pushes the oldest out), and goes away with the quick chat.
  While quick chat is open the 8 s bubbles (`ChatOverlay`) aren't shown, to avoid duplicates; they resume for new
  messages when it closes. The emoji picker opens over it.
- **Chat panel** (`ChatPanel.tsx`, `useChatPanel.ts`, pure logic in `chatPanel.ts`): the real `Chat` in a translucent
  panel over the right side of the video (the video doesn't shrink), between the fullscreen title bar and the control
  bar so both stay usable. Offered where quick chat is (`fullscreen || sidebarCollapsed`, not on the phone layout's
  page, and only on players ≥ 480 px wide: `chatPanelAllowed`); 40 % of the player, 260–380 px and at most the player width − 24 px (`chatPanelWidth`).
  **Starts collapsed every time** it becomes available and closes when it stops (`chatPanelReducer`; open state isn't
  remembered). Toggle: the control bar's chat button (auto-hides with the controls) or Shift+C (which acts like `c` where the
  panel isn't offered); close: its × button,
  clicking/tapping the video (that click doesn't pause), Esc outside fullscreen (Esc closes the shortcuts overlay, then quick chat, then an open emoji or reaction picker,
  then the panel, and never while a player menu is open; in fullscreen the browser takes Esc and
  exits fullscreen, which closes it too). Opening focuses its input (not on touch screens, where that would pop the
  keyboard over the video), hides the bubbles and closes quick chat; `c` then focuses its input. The panel's `Chat` has
  its own ref (`room.chatRef` stays the sidebar's) and its own draft; it's mounted on the first open and unmounted when
  the panel stops being available. Its Mantine hover cards portal into the player (`Chat` `portalTarget`): anything
  in `document.body` is invisible in element fullscreen; the emoji pickers render inside the panel (`compact`: 7 per
  line). The glass is a `::before` layer and the panel rests at `transform: none`, because `backdrop-filter`/`transform`
  on it would trap the reaction picker's `position: fixed`. On phones `visualViewport` lifts it above the on-screen
  keyboard (`keyboardInset`; the header hides while the keyboard is up). iPhone Safari has no element fullscreen (the
  video goes native fullscreen), so there's nothing to overlay there.
- **Unread badge** on the chat button (`updateUnread`): messages people typed (not your own, not system lines such as
  paused/changed the video/now playing, which the OSD and bubbles already show, and not reactions) that arrived since
  you last had the chat on screen (the open panel, or the sidebar's chat tab outside fullscreen). History loads
  (`chatinit`, also on reconnect; `state.chatInitCount`) never count. While the panel is open the sidebar tab's
  `unreadCount` is cleared too.
- **Making room for the open panel**: `PlayerArea` sets `--wp-chat-reserve` (panel + margin, `chatPanelReserve`; 0
  while closed) and `data-chat-panel="open"`. The video tiles get it as `stripInsets({reserve: {right}})` (a strip
  dragged to the right is clamped left of the panel; the default top-left doesn't move), the next-episode card moves
  left of it, and the ready-check pill, OSD and subtitles centre on the part of the video that's left. Player menus
  (z-popover) open above it.
- **Subtitles:** the selected TextTrack is kept in `hidden` mode and `SubtitleCues` draws the cues at the current time (`cuesAt`; browsers can leave re-timed cues in `activeCues`) (size S–XL in
  container units, background none/shadow/box, per device in `localStorage` `wp-subtitle-style`). The timing re-times
  cues from their original times (`retimeCues`: original × scale + offset, the scale corrects frame-rate drift), so
  nothing is re-downloaded. ±0.1 s, typing and the slider change only the offset (`subtitles.setOffset`, keeps the
  scale); `subtitles.setTiming(offset, scale)` sets both (auto-sync, Reset clears both). The menu shows the scale under
  the value when it isn't 1 ("speed 0.959 (23.976→25 fps)", `describeScale`). "Everyone" sends `CMD:subtitleOffset`
  (offset only) or `CMD:subtitleTiming {offset, scale}`
  (server: validated, no practical limit (±24 h sanity bound), 0.05 s steps, saved per video in `subtitle_offsets`, restored with `REC:host`
  `subtitleOffset`, chat line after 1.5 s idle); "Just me" is `state.localSubtitleOffset` + `localSubtitleScale`; the room's
  scale is `state.roomSubtitleScale`. The picker's auto subtitles go
  in `state.subtitleTracks` (`SubtitleTrackOption[]`, shown first with an Auto badge; picking one sets the room
  subtitle). With more than 8 subtitles (`GROUP_THRESHOLD`) the list gets a filter box and one row per language
  (`SubtitleChoiceList.tsx`, grouping in `subtitleChoices.ts`: auto and embedded tracks with the same language name
  share a row, which folds its subtitles and is open while it holds the selected one); Search / File / URL are one
  row of buttons under the list.
- **Media Session** (`hooks/useMediaSession.ts`, called by `App.tsx`; decisions in pure `logic/mediaSession.ts`): media
  keys, headphone buttons, the lock screen / notification shade and the OS media overlay. Metadata (`sessionMetadata`):
  the `videoMeta` title with `S02E04 · Episode title` as the artist line and its poster as artwork, else the readable
  name (`shortMediaTitle`: `#wp-name=`, proxy display name, file name, `YouTube · id`, host; anything that still looks like a
  URL becomes the kind label), "Screen share" / "Shared file" for shares; the album is the room's name. **Never a media
  URL** (`noUrlLeak.test.tsx` checks it). Actions (`sessionActions`) go through the same player functions as the
  on-screen controls: play/pause → `player.roomPlay`/`roomPause` (split out of `roomTogglePlay`; a screen share only
  resumes this device), seekbackward/seekforward → `roomSeekBy(∓10)`, seekto → `roomSeek` (a `fastSeek` scrub seeks
  locally and tells the room 400 ms after the last one), nexttrack → the next-episode card's Play now while it's offered,
  else the queue's Play now on item 0 (`nextTrackKind`); only registered while that's possible. Seeking isn't offered
  for shares or media without a duration; `previoustrack` is left unset (there's no "previous" in the room). `playbackState` follows `roomPaused`; `setPositionState` (duration, position, rate) is
  checked every second and re-sent only when the OS's extrapolation is off by > 1 s or the duration/rate/state changed
  (`positionNeedsUpdate`); no finite duration (live, loading) clears it. Everything is feature-detected
  (`setActionHandler` throws for unknown actions in some browsers) and cleared when nothing plays or the page leaves the
  room. YouTube plays in a cross-origin iframe; we set the session anyway (untested on devices which one the browser
  shows).
- **Picture-in-picture with subtitles** (`player/documentPip.ts`, `useDocumentPip.ts`, `PipView.tsx`; the control
  bar's PiP button, hidden for YouTube). Where `window.documentPictureInPicture` exists (Chrome/Edge 116+, recent
  Firefox) the button opens a **Document PiP** window (`pipWindowSize`: 480 px wide at the video's aspect ratio, 16:9
  until it's known; leaves fullscreen first) and toggles it (`aria-pressed`). The window gets every stylesheet and the
  `<html>` attributes of the page (`copyDocumentStyles`, plus stylesheets added later), and `PipView` is a React portal
  into its body: the real `#leftVideo` element is **moved** into it (`ElementMover`: a comment keeps its place in the
  page, so it goes back exactly there), with `SubtitleCues` (this device's style; `--wp-sub-vw` makes the text a bit
  larger in the small window) and a small bar that auto-hides after 2 s: play/pause and ±10 s for everyone, the sync state (read-only), a subtitle list (`subtitleTrackChoices`, shared with the CC menu: auto, room and
  embedded tracks, Off) and **Back to tab**; a click on the video is play/pause. The player keys pressed in the window
  (Space/k incl. holding Space, ←/→, ↑/↓, m, v, `[`/`]`) are re-dispatched on the page's window
  (`forwardPlayerKeys`); f, c and `?` aren't. Moving the element doesn't reload it: playback, drift sync, hls.js/dash.js
  (MSE), `srcObject` shares and the volume boost's Web Audio binding carry on (`e2e/pip.spec.ts`). The page shows
  "Playing in picture-in-picture · Back to tab" meanwhile. The window closes (and the video comes back) on its own
  close button (`pagehide`), Back to tab (either one), the PiP button, when the page goes fullscreen, when the video
  stops or switches to YouTube, and when the player unmounts. Elsewhere the button uses the video's **native PiP**
  (`requestPictureInPicture`): while the video is there (`enterpictureinpicture`/`leavepictureinpicture`, also when
  started from the browser's own UI; likewise iOS `webkitbeginfullscreen`/`webkitendfullscreen`) the selected track
  is switched to `showing` (`HTML.setNativeCues`) so the browser draws the captions in its window (cue times already
  include the offset and scale), and `SubtitleCues` isn't rendered in the page. Firefox's own PiP toggle fires no
  events, so in Firefox (`cuesAlwaysNative`) the selected track is always `showing` and its in-page rendering is hidden
  with `::cue` (`#leftVideo[data-native-cues="hidden"]`), leaving our overlay. Chrome's native video PiP draws no
  captions at all, which is why Document PiP comes first.
- **Subtitles carry over to the next episode** (`logic/subtitleCarry.ts`, pure; `useSubtitles.captureCarry`/`applyCarry`):
  on every `REC:host`, before the old video is cleared, each device remembers whether it was showing subtitles, which
  kind (the room subtitle or a track in the file) and in which language (the room subtitle's language comes from the
  auto track it was picked from; unknown otherwise, which takes the first, preferred one). Once `REC:videoMeta` says
  the new video is the same show (same series id or IMDb id; two plain links count too) and its tracks are in
  (`PlayerArea` calls `applyCarry` as tracks and state change), it picks the same language: the room subtitle via
  `CMD:subtitle` from the new title's auto subtitles (`state.subtitleTracksFor` must be the new `videoMeta.id`; not if
  someone already set one), or an embedded track on this device only (falling back to the other kind). A viewer who
  had the room subtitle off gets the next one turned off again. One try, within 60 s, never on YouTube or when joining.
  Several viewers may send the same `CMD:subtitle`; `onSubtitle` only re-selects an already loaded room track for the
  same URL, and `HTML.loadSubtitles` drops a download that a newer load or `clearState` overtook.
- **Audio menu** (headphones button, `player/AudioMenu.tsx`; hidden for YouTube unless there are several audio
  tracks): the file's audio tracks (the converter's, or while playing directly the switchable ones), then volume boost
  / Night mode. The button shows pressed while the boost is on.
- **Volume boost / Night mode** (`audioBoost.ts`, `player/AudioBoostSection.tsx` in the Audio menu, non-YouTube): per
  device (`state.audioBoost {level: 1|1.5|2|3, night}`, `localStorage` `wp-volume-boost`/`wp-night-mode`), set with
  `player.setAudioBoost(patch)`. `HTML.boost` (`AudioBoost`) routes the `<video>` through Web Audio: source → night
  compressor (transparent when off) → gain (level × 2 for night) → limiter (−1 dB). Element volume, mute and call
  ducking still apply before it. Nothing changes until it's turned on. Two browser rules drive the design:
  `createMediaElementSource` is permanent for the element (anything it plays afterwards must be readable by Web Audio
  or it's silent), and an `AudioContext` only runs after a gesture (we never bind while it's suspended). So: it binds
  only once real media has loaded (`readyState ≥ 1`) from a readable source (same origin, blob/MSE, `srcObject`, or a
  link loaded with `crossorigin`); while it's on, `HTML.setSrcAndTime` loads cross-origin links in CORS mode when a
  1-byte CORS request succeeds (`corsReadable`); turning it on mid-video reloads a CORS-friendly link in CORS mode at
  the same time (`reloadWithCors`); native HLS (`.m3u8` without MSE) is never boosted. When the bound element must
  play something unreadable, `onBoostBlocked` reloads the page (a fresh element; toast after the reload via
  `sessionStorage` `wp-boost-reload`); a second one within 30 s turns the boost off first, so it can't loop.
  `state.audioBoostStatus`: `off`/`on`/`idle` (no video yet)/`pending` (waits for a click or key)/`unavailable`;
  the control bar shows a badge ("200% · Night") while `on`. `e2e/volume-boost.spec.ts` covers it in Chromium
  (`?nocors` on the e2e media server drops its CORS headers). **Firefox** (and forks like Zen) leaves gaps in
  _laced_ Matroska audio (several AAC frames per block) once the element goes through Web Audio, so the audio
  stutters. While the boost is on there (`stuttersOnLacedAudio()`), `useConvert` checks MKV/WebM links whose tracks
  copy as-is with `hasLacedAudio` (`utils/matroskaLacing.ts`, a few range reads) and plays laced ones through the
  converter (a copy into fragmented MP4, reason `REPACK_REASON`): at load in `playUrl` (even with auto-convert off),
  or from the current position when the boost is turned on mid-video (`repackForBoost`, an effect in `useRoom`).
- **Search subtitles** (`subtitleSearch/`): the menu's "Search subtitles…" (non-YouTube) calls
  `room.subtitles.openSearch()` (`state.isSubtitleSearchOpen`; `SubtitleSearch` is mounted in `RoomMessages`). It looks
  and works like the source picker and is built from its parts (`palette.tsx` over `picker/SourcePicker.module.css`: opaque palette over
  the scrim, full screen on phones, search field in the header with Back/Close, breadcrumbs, a scrolling list of rows
  at a fixed height, the poster header, pill season filters, the key-hint footer; ↑/↓ move between rows, Esc goes
  back one level then closes, typing or Enter from a deeper level searches again from the top). Search (pre-filled by `guessSubtitleSearch()` in
  `guessTitle.ts` from `videoMeta`, the `#wp-name=` name or the file name) → series season/episode (guessed one
  pre-selected) → subtitles grouped by language (language chip, "Load for everyone"). AIOStreams picks open straight on their episode's subtitles (Back
  searches the title). Picking one goes through `shareSubtitleFromUrl` (`shareSubtitle.ts`: download, `POST /subtitle`)
  and `cmd.setSubtitle`, with a toast either way. "Search by file name (OpenSubtitles API)" (in the footer, also on
  phones) opens `FileNameSearch` (`subtitles.openModal()`, `state.isSubtitleModalOpen`), only when the server has
  `OPENSUBTITLES_KEY`: the same palette (`palette.tsx`, shared by both dialogs), pre-filled with the video's name and
  searched on open (`GET /searchSubtitles`), release rows with language, hearing impaired / machine translated, fps
  and download count; a pick goes through `GET /downloadSubtitles` (counts against the key's daily quota),
  `cmd.setSubtitle` and closes. Back, its breadcrumb and Esc return to the title search. Turning subtitles off,
  loading a URL and uploading a file are in the subtitles menu (Off / URL / File), not here.
- **Sync (6d):** `usePlayer.onTsMap` runs `nextDriftAction` on every `REC:tsMap`: drift under 2 s nudges the playback
  rate proportionally (0.95–1.05× the room speed, start at 0.3 s, stop under 0.1 s), more seeks (3 s cooldown). A
  seek resets the server's `tsMap` (`REC:tsMap {}`) and ignores `CMD:ts` for 1 s, so nobody is pulled back to the old
  position.
  YouTube only uses rates from `getAvailablePlaybackRates()` and otherwise seeks from 1 s. `state.syncStatus` is
  `in-sync` / `catching-up` (seconds behind) / `buffering` / `reconnecting`; `SyncIndicator({ room })` shows it.

## Subtitle auto-sync (`subsync/`)

ffsubsync-style: line the selected subtitle track up with the speech in the audio, entirely in the browser.

- **Pipeline** (`subsync/signal.ts`, pure, no imports, tested with synthetic audio): `SpeechActivityMeter` (mono audio →
  300–3400 Hz band energy per 10 ms frame, two biquads each side, no resampling) → `speechActivity` (adaptive noise
  floor that drops at once and rises 1.5 dB/s, soft threshold 12 dB above it, 70 ms smoothing) and `cueSignal` (1 inside
  a cue at its ORIGINAL time, 0 outside) → `alignWindows`: per audio window, the activity is detrended (5 s) and
  FFT-cross-correlated with the cue signal over ±10 min, normalized per lag like a Pearson correlation (+ shrinkage, so a
  stretch with one stray cue can't win); the window curves are summed, the best lag is refined parabolically and
  rounded to 0.05 s. **Confidence:** `peakZ` (best vs. all lags in std devs) ≥ 6 and `confidence` = 1 − (runner-up − mean) /
  (best − mean) (runner-up outside ±1.5 s) ≥ 0.3, with at least two windows contributing (one when a short video is a
  single window); otherwise `offset` is null and nothing changes.
  **Drift** (`alignWithDrift`): every ratio in `DRIFT_SCALES` (1, 1000/1001, 1001/1000, 24/25, 25/24, 23.976/25,
  25/23.976; scale = subtitle fps / video fps) is tried on 50 ms frames with the cues stretched to original × scale;
  `pickScale` keeps 1 unless another scale's peakZ beats it by max(1, 10 %); the chosen scale is aligned again at
  10 ms for the offset. The result is `{offset, scale, confidence, peakZ, candidate}`;
  `syncResultToTiming()` (`logic.ts`) turns it into what the player applies. No piecewise mapping.
- **Audio** (`audio.ts` in `worker.ts`, started by `run.ts` `runAutoSync`, cancelled by terminating the worker):
  mediabunny reads the direct link via range requests (`UrlSource`, 3 retries, 20 s stall timeout) or the sharer's
  `File` (`BlobSource`); AC-3/E-AC-3 via `@mediabunny/ac3`. `planWindows` cuts the dialogue (first to last cue) into 4
  equal parts and puts a 90 s window in each where the cues have the most **speech edges** (a cue start after, or end
  before, ≥ 0.5 s of silence): that's what the alignment locks onto, while back-to-back dialogue matches poorly. Audio
  is interleaved with video, so listening costs about bitrate × seconds: `windowSecondsForBitrate` shortens the windows
  to stay near 300 MB, never below 4 × 60 s. The 4 windows are read **at the same time** (the download is the slow
  part) in `AUTO_SYNC_ROUNDS` = 3 rounds that each extend every window (30, 60, 90 s; a window stays one contiguous
  stretch, overlap between rounds is skipped). The worker aligns after every round and stops early on a clear match
  that the previous round already agreed on (`isClearMatch`: peakZ ≥ 8, confidence ≥ 0.45, offset within 0.05 s and
  the same scale as the round before; shorter listening alone was 0.05–0.25 s less precise). Then it reports 100%
  ("Matching…"), so the bar never sits part-way. The console line `[subsync] … read N ms (r of 3 rounds)` shows how much
  was needed. Worst case it hears exactly what a single 4 × 90 s pass would.
  While converting, it listens to the converter's audio track. The URL is
  never logged (AIOStreams playback URLs carry a credential).
- **Where:** direct links and (for the sharer only, via `ShareSession.file`) file shares. Not YouTube, screen share,
  HLS/DASH or live streams; `autoSyncAvailability()` gives the reason the wand shows instead. Needs `Worker` +
  WebCodecs `AudioDecoder`.
- **The wand** (`AutoSyncButton` in the subtitles menu's Timing offset section): `room.subsync.syncNow()` aligns the
  selected track's original cues (`HTML.getOriginalCues`) and applies offset and scale through `subtitles.setTiming`,
  so it respects Everyone / Just me; ±0.1 s then fine-tunes the offset and keeps the scale. For Everyone it sends
  `CMD:subtitleTiming` with `auto: true`, so the chat line reads "auto-synced the subtitles: …" rather than a manual
  offset change. Progress ("Listening… 40%") comes from `state.subtitleSyncJob`; it keeps running when the menu
  closes (reopening shows the progress again); Cancel or a new video stops it. The outcome ("Subtitles synced: +2.35 s", "Couldn't find a confident match, offset unchanged" or the
  error) is a toast and also stays under "Auto-sync" in the menu for 15 s (`state.subtitleSyncOutcome`), because toasts
  don't show in element fullscreen; room auto-sync results land there too.
- **Room auto-sync** (`roomSettings.autoSyncSubtitles`, host, default off): whenever a subtitle with cues is
  selected (a room subtitle via `REC:subtitle`/`REC:host`, picking a track in the menu, or the setting turning on),
  `useSubtitleSync.evaluate()` waits for the cues (up to 20 s) and, if this device can compute it, sends a claim
  after a random 0–1.5 s. **The server picks the first claim** (`server/subtitleAutoSync.ts`), so exactly one device
  per (video, subtitle) does the work; everyone else sees "Bob is syncing subtitles for the room…"
  (`state.subtitleSyncRemote`). The result goes back to the server, which applies it room-wide unless an offset was
  set by hand (a saved non-zero offset or any manual change wins; the wand always works). A failed or departed
  claimer, or one with no result after 3 min, releases the job and the others claim again; after the 3rd attempt the
  server sends a final `done` with no offset. Either way `subtitleSyncRemote` clears.
- Tuned on Tears of Steel (CC-BY Blender Foundation, Wikimedia Commons subtitles): known shifts from −250 s to +480 s
  are found to within 0.1 s, and subtitles drifted by 25/23.976 or 23.976/25 get that exact scale (offset within
  0.05 s); reversed cues and Sintel (26 lines over a loud score) are refused.

## Voice and video call (`call/`)

Voice, plus an optional camera (see **Camera** below).

- **Membership** is the server's (`server/callState.ts`): `REC:callState` lands in `state.call.members` via
  `callReducer.ts` (pure, tested), which also holds this device's `status` (`idle` → `joining` → `joined`), `muted`,
  `pttHeld`, `camera`/`cameraBusy`/`cameraError`, `tilesHidden`, `audioBlocked`, `session`, `peers` (per-member `connecting`/`connected`/`reconnecting`), `speaking`, `micError`, `busy` and the
  per-device prefs (`pushToTalk`, `ducking`). We're `joined` once the server lists us with our session; a state
  without us while `joined` means we're out (timed out, removed, another tab).
- **`useCall`** (`room.call`): `join()`, `leave()`, `toggleMute()`/`setMuted()`, `pttDown()`/`pttUp()`,
  `setDevice(id)`, `setDucking()`/`setPushToTalk()`, `moderate(clientId, "mute"|"camera"|"remove")` (host),
  `startPreview()`/`stopPreview()` (the pre-join panel opens the mic for the level meter; joining reuses that track),
  `getLevel()`, plus the camera API (see **Camera**) and device lists/checks. Socket handlers `onState`/`onSignal`/`onModerated`/`onConnect`/`onDisconnect` are wired in `useRoom`.
  Media lives in a mutable session, not in React state.
- **Joining**: `openMic()` (`audio.ts`: echo cancellation, noise suppression, auto gain; a remembered device that's
  gone falls back to the default) → `getIceServers()` → transport → `CMD:call join`. **Join-muted rule**
  (`joinMuted`, agreed default): muted if the room's video is playing at that moment, unmuted if paused or nothing
  plays; play/pause never changes it later. Mic errors (`classifyMicError`: blocked, in use, no device, unsupported)
  show in the panel with a hint and "Try again". The chosen mic is remembered (`wp-call-mic`).
- **Transport** (`transport.ts`, `CallTransport` interface, mesh today): one RTCPeerConnection per other member, created
  when they appear (not while they're `reconnecting`), closed when they leave or their session changes. Perfect
  negotiation (`negotiation.ts`: polite = smaller clientId, `offerDecision`), signals handled one at a time per peer.
  **Only the impolite side offers**: it adds an audio and a video transceiver (sendrecv) when the connection is
  created, and the polite side adopts them from that offer (`adoptTransceivers`) instead of adding its own. Two
  colliding first offers made Chrome roll one back, and with a video m-line that connection never got ICE candidates
  for its answer and its remote video stayed muted (no camera video). Rollback on collision stays as a safety net;
  `REC:callSignal` for another session is dropped. `PeerRecovery`: ICE restart when a connection stays
  `disconnected` 3 s, `failed`, or never connects in 10 s (only the offering side sends the restart offer); backoff
  1–16 s with jitter; relay-only after 2 restarts when TURN is configured; an unanswered offer is rolled back first. Opus gets DTX, FEC and 32 kbps (`tuneVoiceSdp`
  on remote descriptions, plus `maxBitrate` on the sender).
- **Audio** (`audio.ts`, `CallAudio`): remote audio plays through `<audio>` elements (autoplay blocked → toast "Play
  call audio"); AnalyserNodes measure every source each 60 ms; `SpeakingDetector` (`speaking.ts`: start above
  −48 dBFS for 80 ms, stop below −56 dBFS for 500 ms) drives the speaking rings. Nothing goes over the network.
- **Ducking** (`ducking.ts`, per device `wp-call-ducking`, off by default): while a remote member speaks the movie
  plays at ×0.6 (fade down 200 ms, hold 400 ms, fade up 1.2 s) through `Player.setDuck` (HTML.ts / YouTube.ts multiply
  the viewer's own volume; `getVolume` still returns it). iOS ignores `video.volume`, so no ducking there.
- **Keys**: `M` toggles the mic while in a call (PlayerArea; otherwise it mutes the video); `V` toggles the camera while
  in a call (nothing otherwise). Push-to-talk (per device
  `wp-call-ptt`, off by default): hold `T`, or hold the mic button (touch); not while typing or in a dialog; window
  blur releases it. Mute state updates are throttled to one per 200 ms.
- **Reconnects**: a socket reconnect re-sends `join` with the same session (peer connections keep running); the
  server keeps us for 12 s. A reload rejoins from the `sessionStorage` marker `wp-call:<roomId>` (per tab) with the
  previous mute state. After more than 2 minutes offline or asleep (`CALL_AWAY_MS`, by the clock) you're out of the
  call instead, and the marker no longer counts, so nobody comes back to an open mic. `io server disconnect` (another tab took over, kicked) ends the call in this tab and closes the pre-join preview; a screen or file share here stops recording too (`useRoom`). Unmount /
  room change sends `leave` (layout effect, before the socket closes).
- **UI**: `CallControl` in the top bar ("Voice" + call avatars with speaking rings; when joined a mic button, a camera
  button on desktop, and a warning dot while reconnecting) opens `CallPanel` (popover; bottom drawer on phones): members (speaking ring, muted
  icon, "Reconnecting…", the host's ⋯ Mute in call / Turn off camera / Remove from call), mic picker + live level, "Headphones
  recommended", Join (joining times out after 8 s), and in the call: ducking and push-to-talk switches, Mute, Leave call. The People panel shows a
  headset / muted-mic icon per call member and the speaking ring; the host's person menu has "Mute in call", "Turn off
  camera" and "Remove from call". `REC:callModerated` toasts "Alex muted you…" (you mute yourself) or "…removed you from the voice call".
- **Camera** (`video.ts`, `videoStreams.ts`): off by default. `room.call.setCamera(on)` / `toggleCamera()` (V, the
  desktop top-bar camera button, the call panel) open `openCamera()` (720p ideal, the remembered `wp-call-camera` or the
  front camera). When the chosen camera is gone, the default one is only used in the preview; in the call the camera stays
  off with a toast until you turn it on again (same camera under a new id: recognised by name, `wp-call-camera-name`). Before joining the panel's "Turn camera on" is a live
  mirrored preview and you join with it on (`join` carries `camera`); closing the panel turns it off. Off **stops**
  the track (camera light off) and `setLocalTrack("video", null)` (`replaceTrack(null)`); on, later toggles and
  device switches (`setCameraDevice`) are `replaceTrack` on the video sender every connection has from the start, so
  the camera never renegotiates. Errors (`cameraError`, `CAMERA_ERROR_TEXT`) show in the
  panel and as a toast and never block joining with audio. `devicechange`/`ended` turn the camera off with a toast. A
  socket reconnect keeps the camera; a reload rejoins with it off. The host's "Turn off camera"
  (`REC:callModerated {action: "camera"}`) turns it off with a toast.
- **Video only to viewers showing the tiles** (`wantsVideo`): a viewer wants video while the tab is visible
  (`document.visibilityState`) and either the meeting grid is up (see **Meeting view**) or the tiles show: not hidden
  (`tilesHidden`), the strip not collapsed (`tilesCollapsed`, in `state.call` so the call knows; saved with the strip
  position in `wp-call-tiles`); an enlarged tile counts. `wantsVideo()`
  (`logic.ts`, pure) decides it; `useCall` sends it with `join` and as `CMD:call {action: "state", wantsVideo}` through
  `createDebouncedFlag` (150 ms to show, 500 ms to hide, a change back in between sends nothing). The server keeps it
  per member in `REC:callState`; `useCall` passes it to `transport.setPeers`, and the mesh sends our camera only to
  peers with `sendsVideoTo()` (`video.ts`: `wantsVideo !== false`, so older clients get video): the others get
  `replaceTrack(null)` on their video sender, the camera again when they show the tiles (no renegotiation, voice
  untouched, frames within about a second; the tile shows the avatar until then). `MeshPeer.sending` remembers what
  each sender was asked to send, so a quick off/on isn't skipped while `replaceTrack` is still pending. A reconnect
  re-sends it with `join`, a reload or a late joiner builds peers from the current state, and a camera switch only
  goes to peers that want it.
- **Video bandwidth** (`transport.ts` `applyParams`, `videoCapsForPeers`): each video sender is capped by how many peers
  actually receive our camera (those showing the tiles; 1 → 720p / 1.2 Mbps / 30 fps, 2 → 540p / 700 kbps, 3–4 → 360p / 400 kbps / 24 fps, more → 240p / 200 kbps /
  15 fps) via `maxBitrate`, `maxFramerate`, `scaleResolutionDownBy` and `degradationPreference: "maintain-framerate"`
  (camera tracks get `contentHint = "motion"`). Video encodings get `priority`/`networkPriority: "low"`, audio
  `"high"`, so a congested uplink drops video first. Re-applied (serialized per peer, only when it changes) when the
  call size or who wants video changes, the camera changes, a connection connects or negotiation settles.
- **Tiles** (`VideoTiles.tsx`, `tileLayout.ts`, pure and tested): incoming video tracks go to `CallVideo` (mutable;
  `useCallVideo` re-renders on changes, with `live` = frames arriving). `VideoTiles` is rendered inside PlayerArea
  (the fullscreen target) and shows only while we're in the call and someone has `camera` on (`videoMembers`; our own
  tile follows our local camera state). A column of 4:3 tiles (wrapping into more columns; the grid never has more
  rows than tiles, or the strip would be too tall to move), draggable (5 px threshold so a click still enlarges; the
  move and release are followed on `window`, so a quick drag that leaves the strip keeps going), collapsible into a pill (which fades out with the player's controls while idle, via the player root's `data-idle`, unless it's focused), with a hover header (always visible on touch). Position is stored
  per device (`wp-call-tiles`: fractions of the safe area, so it keeps its corner when resizing or going fullscreen);
  the default is top-left so a fullscreen chat panel sliding in from the right stays clear: change
  `DEFAULT_STRIP_POSITION`, or reserve an edge with `stripInsets({reserve})`. The safe area avoids the fullscreen title
  bar and the control bar. Tiles: speaking ring, muted icon, name, "Reconnecting…", mirrored self view, avatar until
  frames arrive; click to enlarge (`object-fit: contain`). Video elements are `muted playsInline autoPlay` (audio plays
  through `CallAudio`, so autoplay never blocks them). "Hide video tiles" (strip header, with a "Show again" button
  on its toast, or the call panel's "Show video tiles" switch) is per device (`wp-call-tiles-hidden`); hidden or collapsed tiles don't receive video (see
  **Video only to viewers showing the tiles**). The People panel keeps
  avatars. While the meeting grid is up the strip isn't rendered at all; its position, collapsed and hidden state are
  untouched and apply again when media starts.
- **Meeting view** (`MeetingView.tsx`, `meeting.ts` `showMeeting`, `tileLayout.ts` `meetingGridLayout`, all tested):
  while the room has no media (`roomMedia` empty; a screen or file share counts as media) and the call has at least
  one member (us or anyone else: one person waiting is enough), PlayerArea renders the meeting grid instead of the
  "Nothing playing" card and instead of the floating strip. One tile per member in
  join order, us as "You": camera video when `camera` is on and frames arrive (our own from `CallVideo.local`,
  mirrored; others' only while we're in the call, since only then do we have peer connections), otherwise the avatar;
  speaking ring (`state.call.speaking`), muted mic, camera-off icon, "Reconnecting…" (their socket or our peer
  connection; us while joining). Tiles are a fixed 16:9 (`object-fit: cover`; a portrait camera is shown whole via
  `TileVideo`'s `data-portrait`), sized by `meetingGridLayout(count, area)`: the columns × rows with the biggest tiles
  that fit, ties to the area's shape, at most 960 px wide, a short last row centred. The grid takes no clicks (a
  double-click still reaches the gesture layer: fullscreen); there's no control bar (it only shows with media). A
  calm bar under the grid: "Nothing playing · N in the call", Join call (opens the top bar's call panel through
  `useRoomUi().callPanelOpen`, so the mic picker and camera preview are there; in fullscreen, where the top bar is
  hidden, it joins right away) or, in the call, the mic and camera buttons (`MicButton`/`CameraButton` from
  `CallControl`), and Play something. On the phone layout (outside fullscreen) the bar drops "Nothing playing" and Play
  something: `NowPlayingStrip` right under the player has both. `M` and `V` work as everywhere else. The grid shows
  video whatever the strip's settings, so while it's up this viewer wants video (`wantsVideo(s, visible, meeting)`;
  `useCall` re-syncs it when `showMeeting` flips). Media starting hides the grid and gives the room back exactly as
  before; clearing it with people in the call brings the grid back. Sender caps (`videoCapsFor`) are unchanged.

## Ready check

- Only while `state.roomSettings.readyCheck` is on, `hooks/useReadyCheck.ts` polls this device every 500 ms and sends `cmd.reportReadyState({ready, buffering, time})`
  only when `ready`/`buffering` change (and again on a new video, reconnect or when a check starts). Ready = no media
  / share / live / can't play, or ≥ 6 s buffered ahead (stays ready down to 2 s), buffered to the end, or
  `readyState >= HAVE_ENOUGH_DATA` (not while converting: the converter's MediaSource buffer is measured instead).
  YouTube is ready once it has the video (`YouTube.hasVideo()`: cued, paused, playing or ended) and isn't BUFFERING:
  it buffers nothing while cued or paused, so a joiner waiting on a check never had anything "buffered ahead". `buffering` = stalled > 1.5 s while the room plays (stalled =
  `state.buffering` (above: includes a frozen playhead) or a playing `<video>` with `readyState < HAVE_FUTURE_DATA`;
  `StallTracker`). Such a
  stall also makes this device not ready, whatever `buffered` says (Chromium estimates it from bytes for plain `src=`
  playback, so it can claim 30 s ahead of a player stuck in `waiting`), until the player has data at the playhead
  again (`readyState >= HAVE_FUTURE_DATA`, or YouTube stops buffering), also while the check has paused the room.
- The server (`server/readyCheck.ts`) decides when to pause/resume; `REC:readyCheck` lands in `state.readyCheck`.
  `player/ReadyCheckPill.tsx` ("Waiting for Sam…", avatars, Resume now → `room.readyCheck.skip()`) sits on the
  player, the People tab shows "Buffering…" for whoever is waited for, and toasts come from
  `describeReadyCheckChange`. The pause has no actor, so it doesn't show "Alex paused"; drift sync is off while paused.

## Pick together (`pick/`)

- The server decides everything (`server/pickController.ts`, see `docs/protocol.md`); the client shows it. `usePickTogether`
  (`room.pick`) keeps `REC:pick` in `state.pick` and our own cards (`REC:pickDeck`) in `state.pickDeck`
  (`applyDeck`: appended, or replaced for `replace` / a new session id), and `state.pickOpen` for the dialog. A swipe
  takes the card off at once (`removeCard`) and sends `CMD:pick {action: "swipe"}`; the server deals more.
- Toasts while the dialog is closed: "Alex started Pick together · Join" for everyone not in it (also on connect, so
  late joiners see it), "It's a match: …" / the shortlist with **Show**, and "Alex ended Pick together." Entry points:
  the ⋯ menu's **Pick together**, the empty stage's button, the meeting view's bar (nothing playing, people in the call), the phone strip's cards button and the
  top bar pill (`PickPill`: "Picking · 3", "It's a match", "Shortlist"; desktop only). `openPickTogether(room)` joins
  a running session or opens the dialog.
- `PickTogether.tsx` is a Mantine modal (full screen on phones) that follows `pickStage()`: start (the starter picks
  the types), invited (progress + Join), setup (genre chips, "Anything" = none, ≤ 8; types within the session's),
  loading, deck, waiting (through the deck), matched and shortlist. Progress rows show `progressText` only, never
  votes; the countdown is the session's `deadline`.
- `Deck.tsx`: the top card over a hint of the next. Pointer drags move it (`swipeVote`: sideways ≥ max(80 px, ¼ of the
  card) = yes/no, down ≥ 110 px = seen it, up ≥ 110 px = Watch later; a stamp shows the pending vote), the buttons and
  ←/→/↓/↑ vote too (only from inside the dialog, never from a text field). **Watch later** (`later`, the bookmark
  button between Seen it and Yes) is only offered to accounts (`Deck`'s `canSave`, from `useCanWatchLater`) and on catalog titles not saved yet (`canSaveForLater`): on queue,
  Continue, saved links and "On Watch later" cards the button and the hint's "↑ watch later" are hidden, ↑ does
  nothing and the card doesn't move up. The card flies off for `FLY_MS` before the vote is sent. Catalog shows
  fetch `getMeta` for "2 seasons · 16 episodes"; films only on **More info** (full description and genres). Titles
  from a participant's Watch later list count as catalog titles too (`isCatalogCard`) and carry the note "On Watch later".
- `Outcome.tsx`: the reveal and the shortlist. **Play now**: `{kind: "room"}` sends `CMD:pick {action: "play"}`;
  `{kind: "streams"}` closes the dialog and opens the source picker on `meta`'s streams
  (`openPickerAt({kind: "streams"})`, or a search for the title when `meta` is null), or, when `probeAddonsStatus()`
  says AIOStreams isn't set up, shows a note and **Paste a link** (the picker's start screen). **Keep swiping** only
  after a real match. The reveal fades in and the deck animates with transitions that `prefers-reduced-motion` turns
  off.
- Chat lines: `pickStart` ("Alex started Pick together") and the personless `pickMatch` ("It's a match: Heat" /
  "Picked together from the shortlist: Heat") in `player/formatChat.ts`.

## Notes for the redesign

- Build new views on `const room = useRoom(roomId)`: everything is on `room.state`, `room.store`, `room.player`,
  `room.cmd`, `room.share`, `room.convert`, `room.playlist`, `room.subtitles`, `room.subsync`, `room.readyCheck`,
  `room.call`, `room.chatRef` (plus `clientId`, `socket`, `showError`, `updateName`, `getMediaDisplayName`).
- The player depends on the element ids `leftVideo`/`leftYt` (`VIDEO_ELEMENT_ID`/`YOUTUBE_ELEMENT_ID` in
  `usePlayer.ts`). Keep them, or switch `HTML.ts` to a ref.

## Install as an app

The room page reports `setRoomActivity({playing})` (`pwa/pwa.ts`, from `App.tsx`) so the install nudge
(`pwa/PwaPrompts.tsx`) never shows over a playing video; it hides when the room starts playing and comes
back once paused. The "A newer version is available · Reload" toast never reloads by itself; reloading the room is safe
(it rejoins and keeps the call marker). The layout pads for `--wp-safe-top/left/right` (notches and the status bar when
installed on a phone, `viewport-fit=cover`); the phone bottom sheet keeps clear of the side insets.

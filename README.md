# WatchParty (personal fork)

A self-hosted site for watching videos in sync with friends. This is a personal fork of [howardchung/watchparty](https://github.com/howardchung/watchparty), cut down to the features I use, redesigned, and tuned to run cheaply on a single small server (about 30 MB of RAM when idle).

![A WatchParty room: the video plays on the left, chat on the right, with "In sync" and two viewers in the top bar](docs/screenshot.webp)

<sub>Screenshot: <a href="https://studio.blender.org/films/spring/">Spring</a> by Blender Studio (CC BY 4.0).</sub>

## Features

**Watching together**

- Synced play, pause, seek, speed and loop for everyone in the room. Small drift is corrected by briefly nudging the playback speed instead of jumping, and an "In sync" indicator shows how far behind each person is.
- One click on the video plays or pauses for everyone, with a toast saying who did it.
- **Ready check** (on by default, can be turned off per room): when someone buffers or joins mid-play, the room pauses until everyone has enough loaded.
- **Next episode**: when an episode's credits start (or a set time before the end when its credits aren't known), everyone gets an "Up next" card. It plays the next episode from the same release automatically unless someone cancels.
- **Skip intro** (off by default, per room): shows and anime from the source picker get real intro, recap and credits timestamps from the community databases [IntroDB](https://introdb.app), [TheIntroDB](https://theintrodb.org) and [AniSkip](https://aniskip.com) (looked up by the server, no keys). With "Skip intros automatically" on, intros are skipped for everyone at once; with it off, a **Skip intro** button appears over the player while the intro plays (recaps always get a **Skip recap** button). Everyone sees "Skipped intro (1:00) · Undo" for a few seconds. Intros, recaps and credits are marked on the seek bar, and the "Up next" card shows when the credits start. For videos without timestamps, the room can instead start every video it switches to from the beginning a set time in (15 s to 2:00 or a custom value up to 10 minutes; "Skipped intro (1:30) · Watch from start"); that fixed skip gives way to the real intro as soon as timestamps arrive. Resumed videos, screen/file shares, live streams and short videos (under 5 minutes or twice the skip) start normally, and the skipped part doesn't count as watched.
- **Pick together**: can't decide what to watch? Anyone in the room starts it and everyone gets a one-tap invite (people who join later too). Each person picks the genres they're in the mood for and swipes through their own deck of movies, series and anime (from the public Cinemeta and Kitsu catalogs, plus the room's queue, Watch later list and half-watched videos): right for yes, left for no, down for seen it, up to save it to the room's Watch later list, or the buttons and arrow keys. Answers stay private: everyone only sees how far the others are. Titles other people liked come up a bit sooner, without saying who. When everyone says yes to the same title it's a match: **Play now** opens its streams (series start at the next episode nobody in the session has watched yet, from the room's history and the signed-in people's own progress, or S1E1; without AIOStreams you paste a link instead), and queue or half-watched items play straight away. No match once everyone is through, or after 10 minutes: a shortlist of the 3 closest, with vote counts only, and anyone can pick one. Signed-in members' swipes and watch history shape their decks over time.
- **Scheduled watch time** ("Movie night, Fri 21:00"): the room's host picks a date and time (and an optional note) in the room settings. Everyone sees it in their own time zone: on the empty player as a countdown ("Movie night starts in 1 h 20 min"), as a small chip in the top bar while something else plays, on the room's join screen ("Starts Fri 21:00 · in 2 days", never the password) and in Home's room lists. Everyone in the room gets an "It's time" reminder at the start (nothing plays by itself), and anyone can add it to their calendar (an .ics file or Google Calendar, with the plain room link). It clears itself 6 hours after the start.
- **Continue watching** on the home page: what you were watching, with progress, resumes in a new room where you left off. Series follow you across rooms: each show gets one card with your episode ("S02E04 · 12 min left"), or the next one once you've finished it ("S03E01 · Next episode", started with a stream picked like the next-episode card, so it needs AIOStreams).
- **History tab** in every room, next to the Queue: everything the room watched, newest first, with posters, episode, progress or "Watched", and when. Anyone in the room (guests too) can play an entry for everyone where the room left off (from the start once finished) or add it to the queue; the host can remove entries.
- **Your rooms** on the home page follow your account to every device you sign in on: the rooms you host (what's playing, who's in them right now, when they were last used, how many of your room limit you're using, delete) and the ones you recently joined. Without accounts (open mode) Home lists the rooms this device visited instead.
- **Voice and video call**: join from the room's top bar, pick your mic and check its level first. If the video is playing you join muted (so you don't talk over the movie); after that, play/pause never changes your mic. `M` mutes and unmutes, optional push-to-talk (hold `T`), speaking rings on avatars, and an optional per-device "lower the movie while people talk" (40 % quieter while someone speaks). **Camera** is off until you turn it on (`V`, the camera button, or with a live preview in the call panel before joining; your camera choice is remembered per device). Cameras show as small tiles floating over the video, also in fullscreen: drag them anywhere, collapse them, click one to enlarge it, or hide them on your device. While your tiles are hidden or collapsed, or the tab is in the background, the others stop sending you camera video (voice keeps going), so it costs no bandwidth; it resumes within about a second when you show them again. **Meeting view**: while nothing is playing and someone is in the call, the player becomes a grid of everyone in the call (camera or avatar, speaking ring, muted and camera-off icons), with a bar to join the call, use your mic and camera, or play something; anyone not in the call sees who's there and can join from it. As soon as a video, screen share or file share starts, the room goes back to the normal player with the small tiles. Video is kept small and capped by how many people actually receive it (720p for one, 540p for two, 360p for three or four, 240p above that) so it never gets in the way of the movie or the voices. The room's host can ask someone to mute or turn their camera off, or remove them from the call. Peer-to-peer, up to 8 people (best under 5); a reload or a dropped connection rejoins on its own. **TURN credentials (`CF_TURN_KEY_ID`/`CF_TURN_API_TOKEN`) are strongly recommended**: without a relay, calls between some networks (mobile data, strict NATs) can't connect.

**Sources**

- YouTube, direct video links, HLS (`.m3u8`) and DASH streams.
- **YouTube playlists**: paste a playlist link to play its first video and queue the rest (a `watch?v=…&list=…` link starts at that video). Works without a YouTube API key (the first 100 videos); with `YOUTUBE_API_KEY` up to 200. Private playlists and auto-generated mixes can't be loaded.
- **Movies & shows search** through an [AIOStreams](https://github.com/Viren070/AIOStreams) addon: search a title, pick a season and episode, and choose a stream. Streams are grouped by how likely they are to play in a browser.
- **Auto-convert**: each viewer's browser checks what it can play and converts video it can't play natively (MKV, AC3/EAC3 audio, etc.), right there in that viewer's browser. Anyone whose device can't keep up can be sent a converted stream shared by someone else. Files with several audio tracks get an audio track menu, even when they play directly (browsers can only play the default track, so picking another one switches that viewer to converting, usually just a quick re-pack); if you switch language, the show's next episodes start in that language on your device too (remembered per show).
- Screen sharing and stream-your-own-file over peer-to-peer WebRTC, with an optional Cloudflare TURN relay for strict networks.
- A queue with drag to reorder.
- **Watch later**: a list of titles the room wants to watch some day, separate from the queue (Queue tab → **Watch later**). Anyone in the room saves a title with the bookmark button on a movie or show in the picker's Movies & Shows, on a Pick together match or shortlist (or by swiping a Pick together card up), or a pasted link ("Watch later" next to Play now). Clicking a saved title opens its streams in the picker (a series at the room's next unwatched episode); a saved link plays right away (or goes to the queue) and leaves the list. Saved titles also come up early in Pick together decks. Up to 100 per room, saved with the room; link addresses stay on the server.
- **Stop video**: anyone can clear the player for everyone (⋯ menu or the top of the picker). The queue stays as it is.

**Player**

- Fullscreen with auto-hiding controls and cursor, keyboard shortcuts (`?` lists them; hold Space to play the room at 2×) and phone gestures.
- **Media keys and the lock screen**: keyboard media keys, Bluetooth headphone buttons, the phone's lock screen / notification shade and the OS media overlay show what the room is watching (title, episode, poster, room name, progress) and control the room like the on-screen buttons: play/pause, ±10 s and scrubbing for everyone, and next (the queue's next item, or the next episode while its "Up next" card shows).
- **Picture-in-picture with subtitles**: in Chrome, Edge and recent Firefox the PiP button opens a small always-on-top window with the video, your subtitles in your style and a few controls (play/pause and ±10 s for everyone, sync state, subtitle list, back to tab); the video keeps playing in sync, and the player keys work there too. Elsewhere (Safari, older browsers, Firefox's own PiP toggle) the browser's PiP window shows the subtitles with the browser's captions.
- Subtitles: upload, load from a URL, **search by title** (movies, shows and anime, no API key needed; it guesses the title and episode from what's playing), or get them automatically for movies and shows. Whatever you pick loads for everyone. Adjust the **subtitle offset** for everyone or just yourself; it's remembered per title and episode. **Auto-sync** (the wand in the subtitles menu) listens to a few minutes of the video's audio in your browser and lines the subtitles up with the speech, also correcting frame-rate drift (subtitles made for a 25 fps release on a 23.976 fps video and similar); the host can turn it on for every subtitle loaded in a room (one viewer's device does the work). Size and style are adjustable. Long subtitle lists are grouped by language with a filter. If you had subtitles on, the next episode turns them on again in the same language (and keeps them off if you had them off).
- **Volume boost and Night mode** (just you, remembered per device, in the Audio menu: the headphones button): play up to 300 % louder, and/or even out the volume so speech is louder and explosions quieter, with a limiter so it doesn't distort. Works for everything except YouTube, as long as the video's server allows it (AIOStreams streams, HLS/DASH, converted videos and shares do). If a later video's server doesn't, the page reloads once to play it normally. In Firefox, MKV files whose audio would stutter through the boost are re-packed in the browser first (a copy, no re-encoding).
- Chat with reactions and emoji. Messages show as bubbles over the video in fullscreen or with the sidebar hidden, where `c` opens a one-line quick reply (with an emoji picker). The full chat (history, replies, reactions, emoji) can slide in over the right side of the video there too: the chat button in the player controls (with an unread count) or `Shift + C`; the video keeps playing at full size, and it starts collapsed every time. Videos that start on their own (queue, next episode) get a "Now playing" line.

**Rooms and hosting**

- **SponsorBlock for YouTube** (on by default, per room): sponsors, self-promotion and "like and subscribe" reminders in YouTube videos are skipped for everyone at once, using segments from the [SponsorBlock](https://sponsor.ajay.app) community. The host picks the categories (also intros, endcards, previews, hooks, filler, non-music parts). Skipped parts are marked on the seek bar, and everyone sees "Skipped sponsor (0:32) · Undo" for a few seconds; Undo takes the room back and doesn't skip that part again. The server looks segments up by a hash prefix only, so neither the video id nor anyone's browser goes to SponsorBlock.
- **Notifications** (off by default, the host turns them on per room): while the room is in a background tab, the tab title counts new messages ("(3) Movie night") and, for people who turn them on for their device, the browser notifies about new messages, someone joining, what starts playing, a ready check waiting for you, a call starting and the scheduled start. Asked only when you choose "Turn on", never on page load; bursts collapse into one notification and clicking one brings the tab back (or reopens the room). They work on Android too, through the app's service worker. Home in a background tab tells a host when someone joins one of their rooms that has notifications on.
- **Install as an app**: on phones and desktops WatchParty can be installed and opens in its own window like an app (Chrome, Edge and Android offer **Install**; on iPhone and iPad, Safari's **Share → Add to Home Screen**). It nudges you once, never during a playing video, and "Not now" keeps it quiet for 30 days. The app starts faster and opens offline with a friendly "You're offline" card that reconnects by itself. When a new version is deployed, open tabs show **A newer version of WatchParty is available · Reload** and never reload on their own, so nobody is thrown out mid-movie.
- Room settings: title, ready check, when the next-episode card appears, subtitle auto-sync, skip intro (automatic, plus a fixed fallback), SponsorBlock and notifications.
- Resizable sidebar on desktop, and a bottom sheet on phones.
- **Accounts by invite only**: the instance owner's account comes from `ADMIN_USERNAME`/`ADMIN_PASSWORD`. They invite people with single-use links (Home → Invite someone or the admin page, valid 7 days), and the invited person picks a username and password. Signed-in people can start rooms (up to `MAX_ROOMS_PER_USER` each), skip room passwords, and see the watch history of the rooms they host. **Account** (⋯ menu, on Home and in rooms) shows your username and since when you're a member, lets members change their password and anyone sign out their other devices; the instance owner's password stays in `ADMIN_PASSWORD`.
- **Guests without an account** get a room link plus that room's auto-generated password (or a link with the password built in), pick a display name once, and can only use that one room.
- **Room host**: whoever starts a room hosts it and has its controls (settings, room password, removing people, call moderation, deleting it). They can hand it over to another signed-in person (People → Make host); the instance owner can control every room. Removing someone revokes their access (also while the password is off) until the password is changed or turned on. Someone without an account who clears their browser's cookies can rejoin an open room.
- **Admin page** (`/admin`, the instance owner only, via the **Admin** button in the top bar of Home; in open mode everyone is the instance owner, so everyone sees it): one screen on desktop (the page itself never scrolls, each pane scrolls on its own), with the headline numbers beside the section tabs (people, open invites, rooms, rooms live now, watch time in the last 7 days against the 7 before, the database size with the last backup; each opens its section). It refreshes every 15 seconds while the tab is open and shows when it last did; `1`–`5` switch sections, `/` jumps to search and `R` refreshes.
  - **People**: every account as a table (online / last seen, joined, rooms hosted as "2 of 3") with a filter and search, and a ⋯ menu to rename, set an own room limit (or none), make a password-reset link, log out everywhere, disable or delete; a deleted account's rooms move to you, and disabling, deleting or logging someone out signs them out at once. Beside it, invites: a note ("For Grandma") and an expiry of 1–30 days, open invites with revoke, and used/expired ones behind a toggle.
  - **Rooms**: live rooms as cards (what's playing and how far, who's there with host and guest badges, how many are in the call, a room password switch, and remove someone), then every room as a table with last activity, when it would be deleted for inactivity ("Deleted in 2 days" is highlighted) and a filter for rooms expiring soon or pinned. Pin a room to keep it forever, select several to delete them together, or **Clean up…** rooms idle for N days with a preview. Open, transfer the host, delete.
  - **Usage**: per room or per person over 7 days, 30 days or all time, biggest first, in readable times like "3 h 20 min". "All rooms" / "Everyone" shows totals (watch time, viewers, visits, videos) against the period before; any row shows its daily chart, a weekday × hour heatmap of when people are around (in your time zone) and the most played titles, beside the list.
  - **Activity**: who did what (host changes, passwords, people removed, rooms deleted or pinned, invites, account changes, password resets) and failed sign-ins, filterable, plus failed logins and room passwords per IP over 24 hours, 7 or 30 days, with the ones locked out right now marked.
  - **Server**: version, Node, uptime, memory (against the container limit), rooms in memory, database and write-ahead log size, the newest backup (warns when it's over 2 days old), and every integration with whether it's set up and a **Test** button (AIOStreams, TURN, YouTube, OpenSubtitles, SponsorBlock, episode timestamps, title search). Never shows keys or URLs.

  Disabling, deleting, removing and revoking ask first. Usage keeps only readable titles, never video links, stays after a room or account is deleted, and is pruned after a year (`USAGE_RETENTION_DAYS`); the activity log is pruned the same way and never keeps more than 20,000 entries.

- Everything is stored in one SQLite file, so rooms survive restarts. A sidecar container takes a nightly backup and checks each copy before keeping it (a bad copy never replaces a good one); `npm run restore-check` proves a backup opens (see [`DEPLOY.md`](DEPLOY.md#backups-and-restore)).
- The host can delete a room (room menu or Home's Your rooms), and rooms nobody has used for 60 days are deleted automatically (`ROOM_MAX_IDLE_DAYS`, `0` keeps them forever; rooms pinned on the admin page are always kept).
- One `docker compose up -d` with a Cloudflare Tunnel, so the host doesn't need to open any ports.

## Development

Requires Node 24+.

```bash
npm install
cp .env.example .env   # optional settings; everything works with defaults
npm run dev            # server on :8080
npm run ui             # client dev server (in a second shell)
```

How it's built (socket protocol, HTTP API, data, client, tests) is documented in [`docs/`](docs/), starting from [`CLAUDE.md`](CLAUDE.md).

Checks (the same ones CI runs):

```bash
npm run format:check && npm run check && npx vite build
```

## Deployment

One `docker compose up -d` runs the app, a Cloudflare Tunnel and a nightly SQLite backup, with no ports opened on the host. The app image is built on the host from the checkout. See [`DEPLOY.md`](DEPLOY.md) for the step-by-step setup.

## Configuration

All settings are environment variables. See [`.env.example`](.env.example) and `server/config.ts`. The important ones:

| Variable                                         | Purpose                                                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD`              | The instance owner's account (default username `admin`). Blank password = no logins (dev only)                 |
| `MAX_ROOMS_PER_USER`                             | How many rooms each member can host (default `3`, `0` = no limit; the instance owner has none)                 |
| `SESSION_SECRET`                                 | Signs login cookies. Set it in production so logins survive restarts                                           |
| `DATA_DIR`                                       | Where the SQLite database lives (default `./data`)                                                             |
| `CF_TURN_KEY_ID` / `CF_TURN_API_TOKEN`           | Cloudflare Realtime TURN relay for voice calls and screen/file share behind strict networks                    |
| `AIOSTREAMS_MANIFEST_URL`                        | Your AIOStreams manifest URL. Turns on movies & shows search. **Secret**: it contains your config              |
| `SUBTITLE_LANGS`                                 | Preferred languages for automatic subtitles, e.g. `en,es` (default `en`)                                       |
| `ROOM_MAX_IDLE_DAYS`                             | Delete rooms nobody has used for this many days (default `60`, `0` = never)                                    |
| `USAGE_RETENTION_DAYS`                           | Keep the admin page's usage data and activity log this many days (default `365`, `0` = forever)                |
| `CINEMETA_URL` / `KITSU_URL`                     | Pick together's catalogs (default: the public Cinemeta and Kitsu addons). Only for a mirror                    |
| `SPONSORBLOCK_URL`                               | Where YouTube SponsorBlock segments come from (default: the public server). `off` turns it off                 |
| `INTRODB_URL` / `THEINTRODB_URL` / `ANISKIP_URL` | Where episode intro/recap/credits timestamps come from (default: the public servers). `off` turns a source off |
| `YOUTUBE_API_KEY`                                | Turns on YouTube search and titles, and longer playlists (200 videos instead of 100)                           |
| `OPENSUBTITLES_KEY`                              | Adds subtitle search by file name (an OpenSubtitles.com API key); title search needs no key                    |

## Credits

Intro and credits timestamps from [IntroDB](https://introdb.app) are available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/); more come from [TheIntroDB](https://theintrodb.org) and [AniSkip](https://aniskip.com).

## License

MIT, as upstream. See [`LICENSE`](LICENSE).

// Plain-text descriptions of chat system commands, for the chat overlay (and the sidebar chat if it wants them).
import { formatTimestamp } from "../../../utils/utils";
import { parseShareUrl } from "../logic/media";
import { formatTiming, normalizeScale } from "../logic/subtitles";
import { formatSkipIntro } from "../logic/introSkip";
import { describeSponsorCategories } from "../logic/sponsorBlock";
import { describePickMatch } from "../pick/logic";
import { formatScheduleWhen } from "../../../utils/schedule";

/** A subtitle timing chat msg: the offset ("2.35"), or JSON {offset, scale} with a time scale */
function parseTimingMsg(
  msg: string | undefined,
): { offset: number; scale: number } | undefined {
  const text = msg ?? "";
  if (text.startsWith("{")) {
    try {
      const d = JSON.parse(text) as { offset?: unknown; scale?: unknown };
      return typeof d.offset === "number" && Number.isFinite(d.offset)
        ? {
            offset: d.offset,
            scale: normalizeScale(typeof d.scale === "number" ? d.scale : 1),
          }
        : undefined;
    } catch {
      return undefined;
    }
  }
  const n = text.trim() === "" ? NaN : Number(text);
  return Number.isFinite(n) ? { offset: n, scale: 1 } : undefined;
}

/**
 * Describes a chat message's `cmd` (play, pause, seek, host, subtitleOffset, ...) as "Alex <text>". Returns undefined
 * for commands it doesn't know. `subtitleOffset` is new with the player redesign: msg is the offset in seconds.
 */
export function describeChatCommand(
  cmd: string,
  msg: string | undefined,
  mediaName: (url?: string) => string = (u) => u ?? "",
  /** A person's display name by clientId (hostTransfer names the new host) */
  nameOf: (clientId: string) => string | undefined = () => undefined,
): string | undefined {
  switch (cmd) {
    case "host": {
      const share = parseShareUrl(msg);
      if (share) {
        // The person who starts a share is always the sharer (the server sets the URL from their own id)
        return share.kind === "screen"
          ? "started sharing their screen"
          : "started sharing a file";
      }
      return msg
        ? `changed the video to ${mediaName(msg)}`
        : "stopped the video";
    }
    case "playlistAdd":
      return `added ${mediaName(msg)} to the queue`;
    case "playlistAddMany":
      return describePlaylistAddMany(msg);
    case "watchlistAdd":
      // Old chat lines from when Watch later was per room (no longer posted); msg is the saved title (never a URL)
      return `saved ${msg} for later`;
    case "seek":
      return `jumped to ${formatTimestamp(msg)}`;
    case "episodeSkip":
      // msg is the segment's kind (the Skip intro / Skip recap button)
      return msg === "recap" ? "skipped the recap" : "skipped the intro";
    case "play":
      return `started the video at ${formatTimestamp(msg)}`;
    case "pause":
      return `paused the video at ${formatTimestamp(msg)}`;
    case "playbackRate":
      return `set the speed to ${msg === "0" ? "auto" : `${msg}×`}`;
    case "subtitleOffset": {
      const t = parseTimingMsg(msg);
      return t
        ? t.offset === 0 && t.scale === 1
          ? "reset the subtitle offset"
          : `set subtitles ${formatTiming(t.offset, t.scale)} for everyone`
        : undefined;
    }
    case "subtitleAutoSync": {
      // The room's auto-sync applied a timing computed on this person's device
      const t = parseTimingMsg(msg);
      return t
        ? t.offset === 0 && t.scale === 1
          ? "auto-synced the subtitles (already in sync)"
          : `auto-synced the subtitles: ${formatTiming(t.offset, t.scale)} for everyone`
        : undefined;
    }
    case "roomSettings":
      return describeRoomSettingsChange(msg);
    case "schedule":
      return describeScheduleChange(msg);
    case "nowPlaying":
      return describeNowPlaying(msg, mediaName);
    case "hostTransfer":
      // msg is the new host's clientId
      return msg ? `made ${nameOf(msg) || "someone"} the host` : undefined;
    case "pickStart":
      return "started Pick together";
    case "pickMatch":
      // Personless: msg is JSON {title, via}, never anyone's votes
      return describePickMatch(msg);
    case "roomPassword":
      // msg is what changed, never the password itself
      return msg === "changed"
        ? "changed the room password"
        : msg === "on"
          ? "turned on the room password"
          : msg === "off"
            ? "turned off the room password"
            : undefined;
    default:
      return undefined;
  }
}

/** `playlistAddMany`: msg is JSON {count, title} (a YouTube playlist's videos) → "added 12 videos from Mix to the queue" */
function describePlaylistAddMany(msg: string | undefined): string | undefined {
  try {
    const d = JSON.parse(msg ?? "") as { count?: unknown; title?: unknown };
    if (typeof d.count !== "number" || !Number.isInteger(d.count)) {
      return undefined;
    }
    const videos = d.count === 1 ? "1 video" : `${d.count} videos`;
    const from =
      typeof d.title === "string" && d.title ? ` from ${d.title}` : "";
    return `added ${videos}${from} to the queue`;
  } catch {
    return undefined;
  }
}

/**
 * A line without a person (`id: ""`): the server posts these for things nobody chose, like the queue advancing or
 * the next episode starting (`nowPlaying`). The chat shows them without a name or avatar.
 */
export function isPersonlessLine(m: Pick<ChatMessageBase, "id">): boolean {
  return !m.id;
}

/**
 * `nowPlaying` lines: msg is JSON `{via: "queue"|"nextEpisode"|"home", title}` (the server's readable name, never an
 * AIOStreams URL) or `{via, url}` when it had none, named like a `host` line. → "Now playing Spring (from the queue)"
 */
function describeNowPlaying(
  msg: string | undefined,
  mediaName: (url?: string) => string,
) {
  let data: { via?: unknown; title?: unknown; url?: unknown };
  try {
    data = JSON.parse(msg ?? "");
  } catch {
    return undefined;
  }
  if (!data || typeof data !== "object") {
    return undefined;
  }
  const name =
    typeof data.title === "string" && data.title
      ? data.title
      : typeof data.url === "string" && data.url
        ? mediaName(data.url)
        : "";
  const why =
    data.via === "queue"
      ? " (from the queue)"
      : data.via === "nextEpisode"
        ? " (next episode)"
        : data.via === "home"
          ? " (started from Home)"
          : "";
  return name
    ? `Now playing ${name}${why}`
    : `Now playing the next video${why}`;
}

/**
 * `schedule` lines: msg is JSON {at, note?} (set or changed) or "" (cleared). The time is shown in this device's
 * timezone. → "scheduled “Movie night” for Fri 21:00"
 */
export function describeScheduleChange(
  msg: string | undefined,
  now = Date.now(),
  locale?: string,
) {
  if (!msg) {
    return "cleared the scheduled time";
  }
  let data: { at?: unknown; note?: unknown };
  try {
    data = JSON.parse(msg);
  } catch {
    return undefined;
  }
  if (!data || typeof data.at !== "number" || !Number.isFinite(data.at)) {
    return undefined;
  }
  const when = formatScheduleWhen(data.at, now, locale);
  return typeof data.note === "string" && data.note
    ? `scheduled “${data.note}” for ${when}`
    : `scheduled the room for ${when}`;
}

/** `roomSettings` lines: msg is JSON with the one setting that changed, e.g. `{"readyCheck":true}` */
function describeRoomSettingsChange(msg: string | undefined) {
  let change: Partial<Record<keyof RoomSettings, unknown>>;
  try {
    change = JSON.parse(msg ?? "");
  } catch {
    return undefined;
  }
  if (!change || typeof change !== "object") {
    return undefined;
  }
  if (typeof change.title === "string") {
    return change.title
      ? `renamed the room to “${change.title}”`
      : "reset the room name";
  }
  if (typeof change.readyCheck === "boolean") {
    return `turned the ready check ${change.readyCheck ? "on" : "off"}`;
  }
  if (typeof change.autoSyncSubtitles === "boolean") {
    return `turned subtitle auto-sync ${change.autoSyncSubtitles ? "on" : "off"}`;
  }
  if (typeof change.nextEpisodeOffset === "number") {
    return `set the next-episode card to ${change.nextEpisodeOffset}s before the end`;
  }
  if (typeof change.skipIntro === "boolean") {
    return change.skipIntro
      ? "turned on skipping intros automatically"
      : "turned off skipping intros automatically";
  }
  if (typeof change.skipIntroFallback === "number") {
    return change.skipIntroFallback > 0
      ? `set videos without intro timestamps to start at ${formatSkipIntro(change.skipIntroFallback)}`
      : "set videos without intro timestamps to start at the beginning";
  }
  // Chat lines from before intro timestamps (one number of seconds)
  if (typeof change.skipIntro === "number") {
    return change.skipIntro > 0
      ? `set skip intro to ${formatSkipIntro(change.skipIntro)}`
      : "turned off skip intro";
  }
  if (typeof change.notifications === "boolean") {
    return `turned notifications ${change.notifications ? "on" : "off"}`;
  }
  if (Array.isArray(change.sponsorBlock)) {
    return change.sponsorBlock.length
      ? `set SponsorBlock to skip ${describeSponsorCategories(change.sponsorBlock as SponsorCategory[])}`
      : "turned off SponsorBlock";
  }
  return undefined;
}

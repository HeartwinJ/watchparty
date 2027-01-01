// Pure helpers for what the shell shows about the room: a short now-playing title and each person's state.
import { formatTimestamp } from "../../../utils/utils";
import {
  classifyMedia,
  getAttachedDisplayName,
  isAddress,
  shortUrlTitle,
  type MediaKind,
} from "../logic/media";

const KIND_LABEL: Record<MediaKind, string> = {
  none: "",
  youtube: "YouTube",
  screenshare: "Screen share",
  fileshare: "Shared file",
  dash: "DASH stream",
  hls: "HLS stream",
  direct: "Video",
  other: "Link",
};

export function mediaKindLabel(url: string | undefined): string {
  return KIND_LABEL[classifyMedia(url)];
}

/**
 * A short title for a media URL: the name attached to it by the source picker ("Title · S02E04"), which always wins
 * (AIOStreams playback URLs contain a credential), else the display name the room has for it (e.g. "Alex's screen"),
 * else its file name or host (shortUrlTitle). Never the address.
 */
export function shortMediaTitle(
  url: string | undefined,
  displayName: string,
): string {
  if (!url) {
    return "";
  }
  const attached = getAttachedDisplayName(url);
  if (attached) {
    return attached;
  }
  return displayName && displayName !== url && !isAddress(displayName)
    ? displayName
    : shortUrlTitle(url);
}

export type PlaybackTone = "ok" | "warn" | "idle";

/** Under this much drift from the room (in seconds) someone counts as in sync. */
export const IN_SYNC_SEC = 1.5;

/**
 * One line about a person's playback for the People tab, from their reported timestamp and the room's
 * reference time (the median of everyone's).
 */
export function describePlayback(opts: {
  ts: number | undefined;
  referenceTs: number | undefined;
  hasMedia: boolean;
  hasDuration: boolean;
}): { label: string; tone: PlaybackTone } {
  const { ts, referenceTs, hasMedia, hasDuration } = opts;
  if (!hasMedia) {
    return { label: "Idle", tone: "idle" };
  }
  if (ts === undefined || !Number.isFinite(ts)) {
    return { label: "Joining…", tone: "idle" };
  }
  if (!hasDuration) {
    return { label: "Watching", tone: "ok" };
  }
  const at = formatTimestamp(ts);
  if (referenceTs === undefined || !Number.isFinite(referenceTs)) {
    return { label: `At ${at}`, tone: "ok" };
  }
  const drift = ts - referenceTs;
  if (Math.abs(drift) < IN_SYNC_SEC) {
    return { label: `In sync · ${at}`, tone: "ok" };
  }
  const sec = Math.abs(drift).toFixed(Math.abs(drift) < 10 ? 1 : 0);
  return {
    label: `${sec} s ${drift < 0 ? "behind" : "ahead"} · ${at}`,
    tone: "warn",
  };
}

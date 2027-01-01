// Pure helpers about the room's media URL: what kind of source it is and how to show it.
import {
  isDash,
  isDirectVideoUrl,
  isFileShare,
  isHls,
  isHttp,
  isScreenShare,
  isYouTube,
} from "../../../utils/utils";

export type MediaKind =
  | "none"
  | "youtube"
  | "screenshare"
  | "fileshare"
  | "dash"
  | "hls"
  | "direct"
  | "other";

/**
 * Classifies a room media URL. The order matters: it matches how the player picks a playback path
 * (DASH before HLS, then a direct file that can be played or converted).
 */
export function classifyMedia(url: string | undefined): MediaKind {
  if (!url) {
    return "none";
  }
  if (isYouTube(url)) {
    return "youtube";
  }
  if (isScreenShare(url)) {
    return "screenshare";
  }
  if (isFileShare(url)) {
    return "fileshare";
  }
  if (isDash(url)) {
    return "dash";
  }
  if (isHls(url)) {
    return "hls";
  }
  if (isDirectVideoUrl(url)) {
    return "direct";
  }
  return "other";
}

/** The media plays in the YouTube iframe (everything else uses the <video> element). */
export const usesYouTube = (url: string) => isYouTube(url);

/** The media has a defined runtime (YouTube, links, etc., as opposed to WebRTC shares). */
export const hasDuration = (url: string) => isHttp(url);

/** The media is shared from someone's device over WebRTC. */
export const isWebRTCShare = (url: string) =>
  isScreenShare(url) || isFileShare(url);

export const findSharer = (participants: User[]) =>
  participants.find((p) => p.isScreenShare);

/** Whether anyone may press Stop video: not on a share, which its sharer ends, unless they've dropped out */
export const canStopMedia = (url: string, participants: User[]) =>
  Boolean(url) && (!isWebRTCShare(url) || !findSharer(participants));

/** `screenshare://<clientId>` / `fileshare://<clientId>` (optionally `@...`) → the kind and the sharer's client id */
export function parseShareUrl(
  url: string | undefined,
): { kind: "screen" | "file"; sharerId: string } | undefined {
  const m = /^(screenshare|fileshare):\/\/([^@]*)/.exec(url ?? "");
  return m
    ? { kind: m[1] === "screenshare" ? "screen" : "file", sharerId: m[2] }
    : undefined;
}

const DISPLAY_NAME_PARAM = "wp-name=";

/**
 * Attaches a readable name to a media URL as a fragment (`#wp-name=Title%20·%20S02E04`). Fragments aren't sent to
 * the server, so the link still plays; getMediaDisplayName shows the name instead of the URL (top bar, chat, queue).
 * Used for AIOStreams links, whose URLs carry a debrid credential and shouldn't be shown.
 */
export function withDisplayName(url: string, name: string): string {
  const encoded = DISPLAY_NAME_PARAM + encodeURIComponent(name);
  return url.includes("#") ? `${url}&${encoded}` : `${url}#${encoded}`;
}

/** The name attached by withDisplayName, if any */
export function getAttachedDisplayName(url: string): string | undefined {
  const hash = url.indexOf("#");
  if (hash < 0) {
    return undefined;
  }
  const match = url
    .slice(hash + 1)
    .split("&")
    .find((part) => part.startsWith(DISPLAY_NAME_PARAM));
  if (!match) {
    return undefined;
  }
  try {
    return (
      decodeURIComponent(match.slice(DISPLAY_NAME_PARAM.length)) || undefined
    );
  } catch {
    return undefined;
  }
}

/** Whether the text starts like a web address ("https://…") rather than being a name */
export const isAddress = (text: string) =>
  /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(text);

const FILE_NAME_MAX = 200;

/** A long unbroken run that isn't made of words ("The_Lord_of_the_Rings_…") is an id or a token */
const hasToken = (name: string) =>
  (name.match(/[\w-]{40,}/g) ?? []).some((run) =>
    run
      .split(/[-_]+/)
      .some(
        (part) =>
          part.length > 20 ||
          (part.length > 8 && !/^(\d+|[A-Za-z]?[a-z]+|[A-Z]+)$/.test(part)),
      ),
  );

function parseLink(text: string): URL | undefined {
  // Without a scheme, "user:pass@host/…" parses too, as the scheme "user:" without a host
  for (const candidate of isAddress(text)
    ? [text]
    : [text, `https://${text}`]) {
    try {
      const url = new URL(candidate);
      if (url.hostname) {
        return url;
      }
    } catch {
      // Not a URL like this
    }
  }
  return undefined;
}

/**
 * The file name at the end of a link ("My Movie.mp4"), or undefined when it has none that's safe to show. Links can
 * carry tokens, so it never has anything from the folders (encoded ones included), query, fragment or credentials.
 */
export function urlFileName(url: string): string | undefined {
  const last = parseLink(url)?.pathname.split("/").filter(Boolean).pop() ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // Badly encoded: shown as it is
  }
  name = (name.split(/[/\\]/).pop() ?? "").trim();
  const usable =
    name.length <= FILE_NAME_MAX &&
    /[^.]\.[a-z0-9]{2,6}$/i.test(name) &&
    // Still has an address's separators, maybe encoded twice: other parts of a link may be in it
    !/[?#]|:.*@|%(2f|5c|3f|23|3a|40)/i.test(name) &&
    !hasToken(name);
  return usable ? name : undefined;
}

/**
 * What a link is called wherever the app shows one without a better name: its file name, `YouTube · id`, or its host.
 * Never the address itself.
 */
export function shortUrlTitle(url: string): string {
  const link = parseLink(url);
  if (!link) {
    return /[/?#@:\\]/.test(url) ? "Link" : url;
  }
  if (usesYouTube(url)) {
    const id =
      link.searchParams.get("v") ??
      link.pathname.split("/").filter(Boolean).pop();
    return id ? `YouTube · ${id}` : "YouTube video";
  }
  return urlFileName(url) ?? link.hostname;
}

/** A human-readable name for a media URL (fullscreen title, chat, ...): never the address (shortUrlTitle). */
export function getMediaDisplayName(
  input: string | undefined,
  ctx: { participants: User[]; nameMap: StringDict },
): string {
  if (!input) {
    return "";
  }
  const attached = getAttachedDisplayName(input);
  if (attached) {
    return attached;
  }
  const share = parseShareUrl(input);
  if (share) {
    // The URL names the sharer; the roster flag can lag behind (or be gone for old chat lines)
    const name =
      ctx.nameMap[share.sharerId] ??
      ctx.nameMap[findSharer(ctx.participants)?.id ?? ""];
    const what = share.kind === "screen" ? "screen" : "file";
    return name ? `${name}'s ${what}` : `a shared ${what}`;
  }
  if (input.includes("/proxy")) {
    const urlParsed = new URLSearchParams(input);
    const displayName = urlParsed.get("displayName");
    if (displayName && !isAddress(displayName)) {
      return displayName;
    }
  }
  return shortUrlTitle(input);
}

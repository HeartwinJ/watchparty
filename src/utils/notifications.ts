/**
 * Browser notifications while the tab is in the background (RoomSettings.notifications, off by default). Pure
 * helpers: what to notify about, rate limits, the per-device choice and the tab title's unread badge. The room page
 * wires them in components/App/hooks/useRoomNotifications.ts, Home in components/Home/useHomeNotifications.ts.
 *
 * Notification text never contains a URL, a room password or anything a guest of the room couldn't see anyway.
 */

import { getSwRegistration } from "../pwa/pwa";

/** Notifications replace each other per tag (one visible per kind and room), never stack */
export type NotifyKind =
  "chat" | "join" | "video" | "readyCheck" | "call" | "schedule";

export type NotifyEvent = { kind: NotifyKind; title: string; body: string };

/** Longest notification body (characters) */
export const NOTIFY_BODY_MAX = 120;

/** Per-device choice: localStorage key. "on" | "off"; missing = not asked yet. */
export const NOTIFY_PREF_KEY = "wp-notifications";
export type NotifyPref = "on" | "off" | null;

export function readNotifyPref(): NotifyPref {
  try {
    const v = window.localStorage.getItem(NOTIFY_PREF_KEY);
    return v === "on" || v === "off" ? v : null;
  } catch {
    return null;
  }
}

export function writeNotifyPref(value: "on" | "off") {
  try {
    window.localStorage.setItem(NOTIFY_PREF_KEY, value);
  } catch {
    // Blocked storage: the choice lasts for this page only
  }
}

/** The browser's permission, "unsupported" without the Notification API (e.g. iOS Safari outside a web app) */
export type NotifyPermission = NotificationPermission | "unsupported";

export function notifyPermission(): NotifyPermission {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return window.Notification.permission;
}

/**
 * What the room page shows about notifications for this person:
 * - off: the room setting is off, or this is a ghost (nothing at all)
 * - ask: the "Get notified…? Turn on / Not now" prompt (never asked on this device)
 * - on: notifying (permission granted, the person said yes)
 * - denied: they said yes but the browser blocks it (explain how to allow it, don't ask again)
 * - unsupported: no Notification API (only the tab title badge)
 * - declined: they said no / turned it off on this device
 */
export type NotifyStatus =
  "off" | "ask" | "on" | "denied" | "unsupported" | "declined";

export function notifyStatus(opts: {
  roomEnabled: boolean;
  ghost: boolean;
  pref: NotifyPref;
  permission: NotifyPermission;
}): NotifyStatus {
  const { roomEnabled, ghost, pref, permission } = opts;
  if (!roomEnabled || ghost) {
    return "off";
  }
  if (pref === "off") {
    return "declined";
  }
  if (permission === "unsupported") {
    return "unsupported";
  }
  if (permission === "denied") {
    // Asking again does nothing once the browser has blocked it
    return pref === "on" ? "denied" : "declined";
  }
  if (pref === null) {
    return "ask";
  }
  return permission === "granted" ? "on" : "ask";
}

/** Whether the tab title counts unread messages: the room setting is on and this person didn't turn it off */
export function badgeEnabled(status: NotifyStatus): boolean {
  return status !== "off" && status !== "declined";
}

/** "(3) Room name · WatchParty" while there's something unread, else the plain title */
export function titleWithBadge(title: string, unread: number): string {
  if (unread <= 0) {
    return title;
  }
  return `(${unread > 99 ? "99+" : unread}) ${title}`;
}

/** Text cut to `max` characters (by code point) with an ellipsis; whitespace collapsed */
export function truncate(text: string, max = NOTIFY_BODY_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : clean;
}

const URL_RE = /\b(?:https?|wss?|ftp):\/\/\S+/gi;
const HAS_URL = /\b(?:https?|wss?|ftp):\/\//i;

/** Chat text for a notification: links replaced (media links can carry credentials), truncated */
export function safeText(text: string, max = NOTIFY_BODY_MAX): string {
  return truncate(text.replace(URL_RE, "[link]"), max);
}

/** Chat lines that count as messages (a person wrote them): not system lines, reactions or personless lines */
export function isPersonMessage(m: ChatMessage, selfId: string): boolean {
  return Boolean(m.id) && m.id !== selfId && !m.cmd && !m.system;
}

const chatKey = (m: ChatMessage) => `${m.timestamp}|${m.id}|${m.msg ?? ""}`;

/**
 * Messages in `next` that weren't in `prev` (by timestamp, sender and text: a reaction replaces the message object,
 * which mustn't count as new). Use only when the chat wasn't reloaded in between (chatinit).
 */
export function newChatMessages(
  prev: ChatMessage[],
  next: ChatMessage[],
): ChatMessage[] {
  if (prev === next) {
    return [];
  }
  const seen = new Set(prev.map(chatKey));
  return next.filter((m) => !seen.has(chatKey(m)));
}

/**
 * The chat notification for messages that arrived while the tab is hidden. One message: "Alex" / its text; more:
 * "3 new messages" / "Alex: latest text".
 */
export function chatNotification(
  messages: ChatMessage[],
  nameMap: StringDict,
  roomName: string,
): NotifyEvent | null {
  const last = messages[messages.length - 1];
  if (!last) {
    return null;
  }
  const name = nameMap[last.id] || "Someone";
  if (messages.length === 1) {
    return {
      kind: "chat",
      title: `${name} · ${roomName}`,
      body: safeText(last.msg ?? ""),
    };
  }
  return {
    kind: "chat",
    title: `${messages.length} new messages · ${roomName}`,
    body: safeText(`${name}: ${last.msg ?? ""}`),
  };
}

/** People in `next` who weren't in `prev` (not us). The roster never lists ghosts. */
export function joinedPeople(
  prev: User[],
  next: User[],
  selfId: string,
): string[] {
  const before = new Set(prev.map((u) => u.id));
  return next.map((u) => u.id).filter((id) => id !== selfId && !before.has(id));
}

export function joinNotification(
  ids: string[],
  nameMap: StringDict,
  roomName: string,
): NotifyEvent | null {
  if (!ids.length) {
    return null;
  }
  const names = ids.map((id) => nameMap[id] || "Someone");
  const who =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names[0]} and ${names.length - 1} others`;
  return {
    kind: "join",
    title: roomName,
    body: truncate(`${who} joined`),
  };
}

/**
 * A readable name for what's playing, never a URL: the AIOStreams title (+ episode), the attached `#wp-name=`, a
 * share's owner, or a generic name.
 */
export function videoTitle(opts: {
  media: string;
  meta: VideoMeta | null;
  attachedName: string | undefined;
  sharerName: string | undefined;
}): string {
  const { media, meta, attachedName, sharerName } = opts;
  if (meta?.title) {
    const ep =
      meta.season != null && meta.episode != null
        ? ` S${String(meta.season).padStart(2, "0")}E${String(meta.episode).padStart(2, "0")}`
        : "";
    return truncate(meta.title + ep, 80);
  }
  if (attachedName && !HAS_URL.test(attachedName)) {
    return truncate(attachedName, 80);
  }
  if (/^screenshare:/.test(media)) {
    return sharerName ? `${sharerName}'s screen` : "a shared screen";
  }
  if (/^fileshare:/.test(media)) {
    return sharerName ? `${sharerName}'s file` : "a shared file";
  }
  if (/(^|\/\/)(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(media)) {
    return "a YouTube video";
  }
  return "a new video";
}

export function videoNotification(
  title: string,
  roomName: string,
): NotifyEvent {
  return { kind: "video", title: roomName, body: `Now playing ${title}` };
}

/** A ready check that just started waiting for us */
export function readyCheckWaitsForMe(
  prev: ReadyCheckState | null,
  next: ReadyCheckState | null,
  selfId: string,
): boolean {
  const waiting = (s: ReadyCheckState | null) =>
    Boolean(s?.active && s.waitingFor.includes(selfId));
  return waiting(next) && !waiting(prev);
}

export function readyCheckNotification(roomName: string): NotifyEvent {
  return {
    kind: "readyCheck",
    title: roomName,
    body: "The room paused and is waiting for you",
  };
}

/**
 * Who started a call we're not in: the call went from nobody to somebody (not us). Returns their clientId.
 */
export function callStarter(
  prev: CallMember[],
  next: CallMember[],
  selfId: string,
): string | null {
  if (prev.length > 0 || next.length === 0) {
    return null;
  }
  if (next.some((m) => m.clientId === selfId)) {
    return null;
  }
  return next[0].clientId;
}

export function callNotification(
  name: string | undefined,
  roomName: string,
): NotifyEvent {
  return {
    kind: "call",
    title: roomName,
    body: `${name || "Someone"} started a call`,
  };
}

export function scheduleNotification(text: string): NotifyEvent {
  return { kind: "schedule", title: "WatchParty", body: truncate(text) };
}

/**
 * Rate limits: at most one notification per kind every `perKindMs` (default 8 s) and `max` in all per `windowMs`
 * (default 6 a minute). Chat collapses what's held back into the next one (see the room hook).
 */
export function createNotifyLimiter(
  opts: { perKindMs?: number; max?: number; windowMs?: number } = {},
) {
  const perKindMs = opts.perKindMs ?? 8_000;
  const max = opts.max ?? 6;
  const windowMs = opts.windowMs ?? 60_000;
  const lastByKind = new Map<string, number>();
  let recent: number[] = [];
  return {
    /** Whether a notification of `kind` may show now (and records it when it may) */
    allow(kind: string, now = Date.now()): boolean {
      const last = lastByKind.get(kind);
      if (last !== undefined && now - last < perKindMs) {
        return false;
      }
      recent = recent.filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        return false;
      }
      recent.push(now);
      lastByKind.set(kind, now);
      return true;
    },
    /** When a held-back notification of `kind` may show (ms from now, 0 = now) */
    waitFor(kind: string, now = Date.now()): number {
      const last = lastByKind.get(kind);
      const kindWait = last === undefined ? 0 : last + perKindMs - now;
      recent = recent.filter((t) => now - t < windowMs);
      const windowWait = recent.length >= max ? recent[0] + windowMs - now : 0;
      return Math.max(0, kindWait, windowWait);
    },
  };
}

/** A shown notification; close() takes it away (when the tab becomes visible again) */
export interface ShownNotification {
  close(): void;
}

/**
 * Shows a notification that replaces the previous one of the same kind in the same room (`tag`) and focuses the tab
 * when clicked. With the service worker (production builds) it goes through `registration.showNotification`, the
 * only way Android Chrome allows; its notificationclick handler (pwa/sw.ts) focuses the tab of `url`, or opens it
 * again. Without one, `new Notification`. Errors are swallowed.
 */
export function showNotification(
  event: NotifyEvent,
  scope: string,
  url: string = window.location.pathname,
): ShownNotification | null {
  const tag = `wp:${scope}:${event.kind}`;
  const options = { body: event.body, tag, icon: "/icons/icon-192.png" };
  const registration = getSwRegistration();
  if (registration) {
    registration
      .showNotification(event.title, { ...options, data: { url } })
      .catch(() => {});
    return {
      close: () => {
        registration
          .getNotifications({ tag })
          .then((list) => list.forEach((n) => n.close()))
          .catch(() => {});
      },
    };
  }
  try {
    const n = new window.Notification(event.title, options);
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return n;
  } catch {
    return null;
  }
}

/** Home: hosted rooms with notifications on that went from empty to someone in them */
export function roomsSomeoneJoined(
  prev: AccountRoom[] | null,
  next: AccountRoom[],
): AccountRoom[] {
  if (!prev) {
    return [];
  }
  const before = new Map(prev.map((r) => [r.roomId, r.peopleNow]));
  return next.filter(
    (r) =>
      r.notifications &&
      r.peopleNow > 0 &&
      before.has(r.roomId) &&
      before.get(r.roomId) === 0,
  );
}

export function homeJoinNotification(room: AccountRoom, name: string) {
  return {
    kind: "join" as const,
    title: name,
    body:
      room.peopleNow === 1
        ? "Someone joined your room"
        : `${room.peopleNow} people are in your room`,
  };
}

/** How often Home asks GET /rooms/mine while it's in a background tab and could notify */
export const HOME_POLL_MS = 60_000;

/**
 * Whether Home should poll for people joining: in a background tab, notifications allowed and not turned off on this
 * device, and at least one hosted room has the setting on. Otherwise it never polls.
 */
export function shouldPollHome(opts: {
  hidden: boolean;
  permission: NotifyPermission;
  pref: NotifyPref;
  hosted: readonly AccountRoom[];
}): boolean {
  return (
    opts.hidden &&
    opts.permission === "granted" &&
    opts.pref !== "off" &&
    opts.hosted.some((r) => r.notifications)
  );
}

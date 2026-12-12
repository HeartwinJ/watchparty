// Pure logic for the "Install WatchParty as an app" nudge (PwaPrompts.tsx).

/** localStorage key: {dismissedAt} after "Not now", {installed: true} after installing */
export const NUDGE_KEY = "wp-install-nudge";
/** "Not now" hides it for this long */
export const NUDGE_SNOOZE_MS = 30 * 24 * 60 * 60_000;
/** The page must be open this long before the nudge shows */
export const NUDGE_DELAY_MS = 20_000;

export interface NudgeStore {
  dismissedAt?: number;
  installed?: boolean;
}

export type NudgeKind = "none" | "prompt" | "ios";

export interface NudgeInput {
  /** Running as an installed app already */
  standalone: boolean;
  /** The browser fired beforeinstallprompt (Chromium) */
  promptAvailable: boolean;
  /** iOS Safari, which can install but has no prompt */
  iosSafari: boolean;
  stored: NudgeStore;
  now: number;
  /** The room page's state; null elsewhere (Home, admin) */
  room: { playing: boolean; ghost: boolean } | null;
}

export function decideInstallNudge(input: NudgeInput): NudgeKind {
  const { stored, room } = input;
  if (input.standalone || stored.installed) {
    return "none";
  }
  if (
    stored.dismissedAt !== undefined &&
    input.now - stored.dismissedAt < NUDGE_SNOOZE_MS
  ) {
    return "none";
  }
  // Never over a playing video (it comes back once paused), never for an invisible spectator
  if (room && (room.ghost || room.playing)) {
    return "none";
  }
  if (input.promptAvailable) {
    return "prompt";
  }
  return input.iosSafari ? "ios" : "none";
}

/**
 * Safari on an iPhone/iPad (iPadOS reports a Mac with touch). Other iOS browsers and in-app web views are left out:
 * they either can't add to the home screen or do it differently.
 */
export function isIosSafari(ua: string, maxTouchPoints: number): boolean {
  const ios =
    /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  if (!ios || !/Version\/[\d.]+.*Safari\//.test(ua)) {
    return false;
  }
  return !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo|Brave|FBAN|FBAV|Instagram|Line\/|Twitter|Snapchat/i.test(
    ua,
  );
}

export function readNudgeStore(storage: Pick<Storage, "getItem">): NudgeStore {
  try {
    const raw = JSON.parse(storage.getItem(NUDGE_KEY) ?? "null") as unknown;
    if (!raw || typeof raw !== "object") {
      return {};
    }
    const { dismissedAt, installed } = raw as Record<string, unknown>;
    return {
      ...(typeof dismissedAt === "number" ? { dismissedAt } : {}),
      ...(installed === true ? { installed: true } : {}),
    };
  } catch {
    return {};
  }
}

export function writeNudgeStore(
  storage: Pick<Storage, "setItem">,
  value: NudgeStore,
) {
  try {
    storage.setItem(NUDGE_KEY, JSON.stringify(value));
  } catch {
    // Blocked storage: the choice lasts for this page only
  }
}

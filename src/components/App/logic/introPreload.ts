// Loading the part after an intro before the room skips there (hooks/useIntroPreload.ts). Pure.
import { bufferedAhead } from "./readyCheck";

/** Start loading the part after the intro this long (seconds) before the intro begins */
export const PRELOAD_LEAD_SEC = 25;
/** Keep the preload this long (seconds) after its start was reached, so the player has taken it over */
const PRELOAD_KEEP_SEC = 5;
/** Only once the player itself has this much (seconds) ahead, or everything up to the intro: it goes first */
const PRELOAD_MIN_AHEAD_SEC = 8;

/**
 * Whether a second <video> on the same URL shares what it downloads with the first: Chromium and Firefox do, WebKit
 * (Safari, and every browser on iOS) doesn't, so there it would only download things twice.
 */
export const sharesMediaCache = (ua = navigator.userAgent) =>
  /(Chrome|Chromium|Firefox)\//.test(ua);

/** The intro whose end should be loading now that the player is at `time` */
export function introToPreload<S extends { start: number; end: number }>(
  segments: readonly S[],
  time: number,
): S | undefined {
  return segments.find(
    (s) =>
      time >= s.start - PRELOAD_LEAD_SEC && time < s.end + PRELOAD_KEEP_SEC,
  );
}

/** Whether to start it: it isn't there yet and the player has enough for itself */
export function shouldStartPreload(
  segment: { start: number; end: number },
  time: number,
  ranges: { start: number; end: number }[],
): boolean {
  return (
    time < segment.end &&
    bufferedAhead(ranges, segment.end) === 0 &&
    bufferedAhead(ranges, time) >=
      Math.min(PRELOAD_MIN_AHEAD_SEC, Math.max(0.5, segment.start - time))
  );
}

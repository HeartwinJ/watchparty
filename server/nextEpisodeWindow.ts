// When the next-episode card shows: when the episode's credits start (episode segments, see episodeSegments.ts), or
// the room's nextEpisodeOffset seconds before the end when they're unknown. Pure and dependency-free: the client
// imports this file too (src/components/App/nextEpisode/logic.ts), so the server accepts an offer exactly when a
// player sends it.

/** A credits window outside the nextEpisodeOffset setting's own range (server/roomSettings.ts) is bad data */
export const CREDITS_WINDOW_MIN_S = 5;
export const CREDITS_WINDOW_MAX_S = 300;

/**
 * Seconds before the end at which the card shows for a video of `duration` seconds: `duration − credits start`
 * (rounded up) when `segments` has credits (the last one if several) and that is 5–300 s; otherwise `offset`.
 * `segments` must be the current video's.
 */
export function nextEpisodeWindow(opts: {
  offset: number;
  duration: number | null | undefined;
  segments: readonly { kind: string; start: number }[] | null | undefined;
}): number {
  const { offset, duration, segments } = opts;
  if (
    typeof duration !== "number" ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !segments
  ) {
    return offset;
  }
  let credits: number | null = null;
  for (const s of segments) {
    if (
      s.kind === "credits" &&
      Number.isFinite(s.start) &&
      (credits === null || s.start > credits)
    ) {
      credits = s.start;
    }
  }
  if (credits === null) {
    return offset;
  }
  const window = Math.ceil(duration - credits);
  return window >= CREDITS_WINDOW_MIN_S && window <= CREDITS_WINDOW_MAX_S
    ? window
    : offset;
}

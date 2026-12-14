// Shared by SponsorBlock (logic/sponsorBlock.ts) and episode segments (logic/episodeSegments.ts): where the player is
// relative to a list of skippable segments, and how long one is. Pure.

/** Closer than this to a segment's end, playing on is as good as skipping */
export const SEGMENT_END_SLACK_SEC = 0.75;

/** The segment the player is in at `time` (seconds), if there's enough of it left to skip */
export function segmentAt<S extends { start: number; end: number }>(
  segments: readonly S[],
  time: number,
): S | undefined {
  if (!Number.isFinite(time)) {
    return undefined;
  }
  return segments.find(
    (s) => time >= s.start && time < s.end - SEGMENT_END_SLACK_SEC,
  );
}

/** A segment's length as m:ss ("0:32", "1:30"), at least 1 s */
export function segmentLength(s: { start: number; end: number }): string {
  const seconds = Math.max(1, Math.round(s.end - s.start));
  const m = Math.floor(seconds / 60);
  return `${m}:${String(seconds % 60).padStart(2, "0")}`;
}

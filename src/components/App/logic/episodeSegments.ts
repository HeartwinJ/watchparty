// Episode segments (intro/recap/credits timestamps of catalog videos, see server/episodeSegments.ts): which intros this
// player reports for the room to skip (only while the room's Skip intro is on), which get a "Skip intro"/"Skip recap"
// button instead, what the seek bar marks and the "Skipped intro" notice. Pure, so it's tested without a room.
import { segmentLength } from "./segments";

/** The seek bar's names */
export const EPISODE_SEGMENT_LABELS: Record<EpisodeSegmentKind, string> = {
  intro: "Intro",
  recap: "Recap",
  credits: "Credits",
};

/** How long the "Skipped intro · Undo" notice stays up */
export const EPISODE_SKIP_NOTICE_MS = 8000;

/** The current video's segments (none when they're for another video) */
export function episodeSegmentsFor(
  info: EpisodeSegmentsInfo | null,
  video: string,
): EpisodeSegment[] {
  return info && info.video === video ? info.segments : [];
}

/** The intros the room skips on its own: Skip intro is on, minus the ones someone chose to watch */
export function autoSkipEpisodeSegments(
  info: EpisodeSegmentsInfo | null,
  skipIntro: boolean | undefined,
  video: string,
): EpisodeSegment[] {
  if (!skipIntro) {
    return [];
  }
  return episodeSegmentsFor(info, video).filter(
    (s) => s.kind === "intro" && !info!.unskipped.includes(s.id),
  );
}

/**
 * The segments that get a Skip button while the player is inside them: recaps, and intros the room doesn't skip on
 * its own (Skip intro off, or someone chose to watch it). Credits never (only marked on the seek bar).
 */
export function skipButtonSegments(
  info: EpisodeSegmentsInfo | null,
  skipIntro: boolean | undefined,
  video: string,
): EpisodeSegment[] {
  const auto = autoSkipEpisodeSegments(info, skipIntro, video);
  return episodeSegmentsFor(info, video).filter(
    (s) => s.kind === "recap" || (s.kind === "intro" && !auto.includes(s)),
  );
}

/** "Skip intro" / "Skip recap" */
export function skipButtonLabel(kind: EpisodeSegmentKind): string {
  return kind === "recap" ? "Skip recap" : "Skip intro";
}

/** "Skipped intro (1:30)" */
export function episodeSkipText(info: EpisodeSkipInfo): string {
  return `Skipped ${info.kind === "recap" ? "recap" : "intro"} (${segmentLength(info)})`;
}

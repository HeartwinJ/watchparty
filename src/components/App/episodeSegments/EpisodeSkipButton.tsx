import { IconPlayerTrackNext } from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import { segmentAt } from "../logic/segments";
import { skipButtonLabel, skipButtonSegments } from "../logic/episodeSegments";
import { showEpisodeSkipNotice } from "./EpisodeSkipNotice";
import styles from "./EpisodeSkipButton.module.css";

/**
 * "Skip intro" / "Skip recap": bottom-right over the player while it's inside a recap, or an intro the room doesn't
 * skip on its own (Skip intro off, or someone chose to watch it). Pressing it skips everyone to the segment's end
 * (CMD:episodeSkip manual). Render it inside PlayerArea (not for ghosts) so it lives in the fullscreen element;
 * `currentTime` is the player's live position (usePlaybackState).
 */
export function EpisodeSkipButton(props: { room: Room; currentTime: number }) {
  const { room, currentTime } = props;
  const { episodeSegments, roomSettings, roomMedia, loading, isLiveStream } =
    room.state;
  if (
    loading ||
    isLiveStream ||
    room.state.ghost ||
    showEpisodeSkipNotice(room.state.episodeSkip, Date.now())
  ) {
    return null;
  }
  const seg = segmentAt(
    skipButtonSegments(episodeSegments, roomSettings.skipIntro, roomMedia),
    currentTime,
  );
  if (!seg) {
    return null;
  }
  return (
    <EpisodeSkipButtonView
      kind={seg.kind}
      onSkip={() => room.cmd.episodeSkipNow(seg.id)}
    />
  );
}

/** The button itself (testable without a room) */
export function EpisodeSkipButtonView(props: {
  kind: EpisodeSegmentKind;
  onSkip: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.skip}
      onClick={props.onSkip}
      // Clicks here shouldn't reach the player's tap/click handling
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {skipButtonLabel(props.kind)}
      <IconPlayerTrackNext size={16} aria-hidden="true" />
    </button>
  );
}

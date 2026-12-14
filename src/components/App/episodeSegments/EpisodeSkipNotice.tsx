import { useEffect, useState } from "react";
import type { Room } from "../hooks/useRoom";
import {
  EPISODE_SKIP_NOTICE_MS,
  episodeSkipText,
} from "../logic/episodeSegments";
import { SkipNoticeView } from "../sponsorBlock/SponsorSkipNotice";

/** Whether the "Skipped intro" notice is up (the fixed skip's notice makes way for it) */
export function showEpisodeSkipNotice(
  info: { at: number } | null,
  now: number,
): boolean {
  return Boolean(info && now - info.at < EPISODE_SKIP_NOTICE_MS);
}

/**
 * "Skipped intro (1:00) · Undo": shown to everyone for a few seconds after the room skipped an episode's intro or
 * recap (REC:episodeSkip, on its own or by someone's Skip button). Undo takes everyone back to its start, and the room
 * won't skip it on its own again. Render it inside PlayerArea so it lives in the fullscreen element. Ghosts see it
 * without the button.
 */
export function EpisodeSkipNotice({ room }: { room: Room }) {
  const { episodeSkip, ghost } = room.state;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!episodeSkip) {
      return;
    }
    const left = EPISODE_SKIP_NOTICE_MS - (Date.now() - episodeSkip.at);
    const id = window.setTimeout(
      () => setTick((n) => n + 1),
      Math.max(0, left) + 50,
    );
    return () => window.clearTimeout(id);
  }, [episodeSkip]);
  if (!episodeSkip || !showEpisodeSkipNotice(episodeSkip, Date.now())) {
    return null;
  }
  return (
    <SkipNoticeView
      text={episodeSkipText(episodeSkip)}
      onUndo={ghost ? undefined : () => room.cmd.episodeUndo(episodeSkip.id)}
    />
  );
}

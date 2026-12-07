import { useEffect } from "react";
import type { RoomState, RoomStore } from "../roomState";
import type { RoomCommands } from "../socketEvents";
import type { PlayerApi } from "./usePlayer";
import { usesYouTube } from "../logic/media";
import {
  activeSponsorSegments,
  SPONSOR_REPORT_COOLDOWN_MS,
  sponsorSegmentAt,
} from "../logic/sponsorBlock";

/** How often the YouTube player's position is checked while the video has segments to skip */
export const SPONSOR_POLL_MS = 250;

/**
 * SponsorBlock: while a YouTube video with segments to skip plays, checks our position 4× a second and tells the
 * room when we're inside one (CMD:sponsorSkip). The server skips everyone on the first report and ignores the rest,
 * so every viewer reports and the earliest one wins. Ghosts never report.
 */
export function useSponsorBlock(opts: {
  /** The rendered state (useRoom re-renders on every change) */
  state: RoomState;
  store: RoomStore;
  cmd: RoomCommands;
  player: PlayerApi;
}) {
  const { store, cmd, player } = opts;
  const { sponsorSegments, roomSettings, roomMedia, ghost } = opts.state;
  const segments = activeSponsorSegments(
    sponsorSegments,
    roomSettings.sponsorBlock,
    roomMedia,
  );
  const watching = segments.length > 0 && !ghost && usesYouTube(roomMedia);
  // Re-run when the set of segments to skip changes (not on every store update)
  const key = watching ? segments.map((s) => s.uuid).join(",") : "";

  useEffect(() => {
    if (!key) {
      return;
    }
    const reported = new Map<string, number>();
    const id = window.setInterval(() => {
      const s = store.get();
      if (s.loading || s.isLiveStream || s.roomPaused) {
        return;
      }
      const p = player.current();
      if (p.shouldPlay()) {
        // Paused locally
        return;
      }
      const active = activeSponsorSegments(
        s.sponsorSegments,
        s.roomSettings.sponsorBlock,
        s.roomMedia,
      );
      const seg = sponsorSegmentAt(active, p.getCurrentTime());
      if (!seg) {
        return;
      }
      const now = Date.now();
      if (
        now - (reported.get(seg.uuid) ?? -Infinity) <
        SPONSOR_REPORT_COOLDOWN_MS
      ) {
        return;
      }
      reported.set(seg.uuid, now);
      cmd.sponsorSkip(seg.uuid);
    }, SPONSOR_POLL_MS);
    return () => window.clearInterval(id);
  }, [key, store, cmd, player]);
}

import type { RoomState, RoomStore } from "../roomState";
import type { RoomCommands } from "../socketEvents";
import type { PlayerApi } from "./usePlayer";
import { usesYouTube } from "../logic/media";
import { activeSponsorSegments } from "../logic/sponsorBlock";
import { useSegmentReports } from "./useSegmentReports";

const active = (s: RoomState) =>
  activeSponsorSegments(
    s.sponsorSegments,
    s.roomSettings.sponsorBlock,
    s.roomMedia,
  );

/**
 * SponsorBlock: while a YouTube video with segments to skip plays, checks our position 4× a second and tells the
 * room when we're inside one (CMD:sponsorSkip, see useSegmentReports). The server skips everyone on the first report
 * and ignores the rest, so every viewer reports and the earliest one wins. Ghosts never report.
 */
export function useSponsorBlock(opts: {
  /** The rendered state (useRoom re-renders on every change) */
  state: RoomState;
  store: RoomStore;
  cmd: RoomCommands;
  player: PlayerApi;
}) {
  const { store, cmd, player, state } = opts;
  const segments = active(state);
  const watching =
    segments.length > 0 && !state.ghost && usesYouTube(state.roomMedia);
  useSegmentReports({
    // Re-run when the set of segments to skip changes (not on every store update)
    key: watching ? segments.map((s) => s.uuid).join(",") : "",
    store,
    player,
    active,
    idOf: (s) => s.uuid,
    report: (uuid) => cmd.sponsorSkip(uuid),
  });
}

import type { RoomState, RoomStore } from "../roomState";
import type { RoomCommands } from "../socketEvents";
import type { PlayerApi } from "./usePlayer";
import { autoSkipEpisodeSegments } from "../logic/episodeSegments";
import { useSegmentReports } from "./useSegmentReports";

const active = (s: RoomState) =>
  autoSkipEpisodeSegments(
    s.episodeSegments,
    s.roomSettings.skipIntro,
    s.roomMedia,
  );

/**
 * Episode intros the room skips (roomSettings.skipIntro on, timestamps from REC:episodeSegments): while the video
 * plays, tells the room when we're inside one (CMD:episodeSkip, see useSegmentReports). Like SponsorBlock, every
 * viewer reports and the server skips everyone on the first. Ghosts never report. The "Skip intro"/"Skip recap"
 * button for the segments the room doesn't skip on its own is `EpisodeSkipButton`.
 */
export function useEpisodeSegments(opts: {
  /** The rendered state (useRoom re-renders on every change) */
  state: RoomState;
  store: RoomStore;
  cmd: RoomCommands;
  player: PlayerApi;
}) {
  const { store, cmd, player, state } = opts;
  const segments = active(state);
  useSegmentReports({
    key:
      segments.length > 0 && !state.ghost
        ? segments.map((s) => s.id).join(",")
        : "",
    store,
    player,
    active,
    idOf: (s) => s.id,
    report: (id) => cmd.episodeSkip(id),
  });
}

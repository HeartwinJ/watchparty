import { useEffect, useRef } from "react";
import type { RoomState, RoomStore } from "../roomState";
import type { PlayerApi } from "./usePlayer";
import { segmentAt } from "../logic/segments";

/** How often the player's position is checked while the video has segments to skip */
export const SEGMENT_POLL_MS = 250;
/** Don't report the same segment again within this time (the server ignores repeats anyway) */
export const SEGMENT_REPORT_COOLDOWN_MS = 3000;

/**
 * Shared by SponsorBlock and episode intros: while `key` is set (the ids of the segments the room skips; "" = none or
 * a ghost), checks our position 4× a second while playing (not paused, loading or live) and calls `report` when we're
 * inside one of `active(state)`, at most once per segment per 3 s. Every viewer reports; the server skips everyone on
 * the first and ignores the rest, so the earliest player wins.
 */
export function useSegmentReports<
  S extends { start: number; end: number },
>(opts: {
  key: string;
  store: RoomStore;
  player: PlayerApi;
  /** The segments to skip, from the latest state */
  active: (state: RoomState) => readonly S[];
  idOf: (s: S) => string;
  report: (id: string) => void;
}) {
  const { key, store, player } = opts;
  // The latest callbacks without restarting the interval on every render
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });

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
      const { active, idOf, report } = ref.current;
      const seg = segmentAt(active(s), p.getCurrentTime());
      if (!seg) {
        return;
      }
      const segId = idOf(seg);
      const now = Date.now();
      if (
        now - (reported.get(segId) ?? -Infinity) <
        SEGMENT_REPORT_COOLDOWN_MS
      ) {
        return;
      }
      reported.set(segId, now);
      report(segId);
    }, SEGMENT_POLL_MS);
    return () => window.clearInterval(id);
  }, [key, store, player]);
}

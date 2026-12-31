import { useEffect, useRef } from "react";
import type { SkipRange } from "../../../utils/clientTranscode";
import { autoSkipEpisodeSegments } from "../logic/episodeSegments";
import {
  introToPreload,
  sharesMediaCache,
  shouldStartPreload,
} from "../logic/introPreload";
import type { RoomState, RoomStore } from "../roomState";
import type { PlayerApi } from "./usePlayer";

const POLL_MS = 1000;

const active = (s: RoomState) =>
  autoSkipEpisodeSegments(
    s.episodeSegments,
    s.roomSettings.skipIntro,
    s.roomMedia,
  );

/**
 * Has the part after an intro ready before the room skips there, so nobody buffers after the skip. Only for intros the
 * room skips on its own (not the Skip intro button, SponsorBlock or streams).
 * - Converted files: the converter leaves the intro out and continues at its end (ClientTranscoder.setSkips).
 * - Files the browser plays itself: it decides what to load, but videos on a page share their downloads per URL. A
 *   second, unattached <video> waits at the intro's end shortly before the intro.
 */
export function useIntroPreload(opts: {
  state: RoomState;
  store: RoomStore;
  player: PlayerApi;
  setSkips: (skips: readonly SkipRange[]) => void;
}) {
  const { state, store, player, setSkips } = opts;
  const segments = active(state);
  const key = segments.map((s) => `${s.id}:${s.start}-${s.end}`).join(",");
  const latest = useRef(segments);
  latest.current = segments;

  useEffect(() => {
    setSkips(latest.current.map(({ start, end }) => ({ start, end })));
  }, [key, state.roomMedia, setSkips]);

  const direct = state.playback?.mode === "direct";
  useEffect(() => {
    if (!key || !direct || !sharesMediaCache()) {
      return;
    }
    let preload: { el: HTMLVideoElement; id: string; src: string } | null =
      null;
    const drop = () => {
      // Without a source the browser stops loading and frees the decoder
      preload?.el.removeAttribute("src");
      preload?.el.load();
      preload = null;
    };
    const check = () => {
      const video = player.html().getVideoEl();
      const src = video?.currentSrc ?? "";
      const s = store.get();
      const time = video?.currentTime ?? 0;
      const seg =
        /^https?:/.test(src) && !s.loading && !s.isLiveStream
          ? introToPreload(latest.current, time)
          : undefined;
      if (preload && (preload.id !== seg?.id || preload.src !== src)) {
        drop();
      }
      if (!seg || preload) {
        return;
      }
      const ranges = Array.from({ length: video.buffered.length }, (_, i) => ({
        start: video.buffered.start(i),
        end: video.buffered.end(i),
      }));
      if (!shouldStartPreload(seg, time, ranges)) {
        return;
      }
      const el = document.createElement("video");
      // The downloads are only shared between elements with the same CORS mode
      el.crossOrigin = video.crossOrigin;
      el.muted = true;
      el.preload = "auto";
      el.src = src;
      el.currentTime = seg.end;
      preload = { el, id: seg.id, src };
    };
    const id = window.setInterval(check, POLL_MS);
    return () => {
      window.clearInterval(id);
      drop();
    };
  }, [key, direct, state.roomMedia, store, player]);
}

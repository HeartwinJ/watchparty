import { useEffect, useMemo, useRef } from "react";
import { isMobile, testAutoplay } from "../../../utils/utils";
import { HTML } from "../HTML";
import { YouTube } from "../YouTube";
import type { Player } from "../Player";
import type { RoomStore } from "../roomState";
import type { RoomCommands } from "../socketEvents";
import type { ShareSession } from "./useShare";
import { hasDuration, isWebRTCShare, usesYouTube } from "../logic/media";
import { isScreenShare } from "../../../utils/utils";
import {
  getEffectiveDuration,
  getLeaderTime,
  getLocalSeekTarget,
  getSyncStatus,
  initialDriftState,
  isSameSyncStatus,
  nextDriftAction,
  shouldAutoSyncRate,
  toRoomTime,
  type DriftState,
} from "../logic/sync";
import { decideOnVideoEnded } from "../logic/playlist";
import {
  BOOST_RELOAD_AT_KEY,
  BOOST_RELOAD_KEY,
  BOOST_RELOAD_LOOP_MS,
  saveBoostSettings,
  type BoostSettings,
} from "../audioBoost";
import { toast } from "../ui/toast";
import { STALL_POLL_MS, StallDetector } from "../logic/stallDetector";
import {
  nextDurationReport,
  type DurationReport,
} from "../logic/durationReport";

/** id of the <video> element used for everything except YouTube */
export const VIDEO_ELEMENT_ID = "leftVideo";
/** id of the YouTube iframe */
/** How often a YouTube video that's cued while the room plays is started again (each cue reports CUED twice) */
const CUED_RETRIES = 4;
export const YOUTUBE_ELEMENT_ID = "leftYt";
const YOUTUBE_API_URL = "https://www.youtube.com/iframe_api";
/** HTMLMediaElement.HAVE_FUTURE_DATA */
const HAVE_FUTURE_DATA = 3;
/** The last moments of a video, where a still playhead is just the end arriving */
const END_MARGIN_SEC = 0.3;

/**
 * Wraps the two player implementations (HTML.ts for <video>, YouTube.ts for the iframe) and exposes playback actions.
 * "local*" functions only affect this device; "room*" functions also tell the room (CMD:*).
 */
export function usePlayer(opts: {
  store: RoomStore;
  cmd: RoomCommands;
  clientId: string;
  /** Screen/file share state, needed to decide whether to mute (see useShare) */
  share: ShareSession;
  /** Starts the 1s CMD:ts reporting loop once the socket exists */
  connected: boolean;
}) {
  const { store, cmd, clientId, share } = opts;
  const youtubeRef = useRef(new YouTube(null));
  /** Restarts of a YouTube video that ended up cued while the room plays (per video, see onStateChange) */
  const cuedRetryRef = useRef({ media: "", count: 0 });
  const htmlRef = useRef(new HTML(VIDEO_ELEMENT_ID));
  /** The player container (video + controls + overlays) that goes fullscreen; set by the player view */
  const containerRef = useRef<HTMLElement | null>(null);
  const driftRef = useRef<DriftState>(initialDriftState());
  /** Last drift seen by the controller (leader minus us, seconds) */
  const driftValueRef = useRef(0);

  const api = useMemo(() => {
    const current = (): Player =>
      usesYouTube(store.get().roomMedia) ? youtubeRef.current : htmlRef.current;
    const usingYoutube = () => usesYouTube(store.get().roomMedia);
    const usingNative = () => !usingYoutube();
    const roomHasDuration = () => hasDuration(store.get().roomMedia);
    const isPauseDisabled = () => isScreenShare(store.get().roomMedia);

    const getDuration = () =>
      getEffectiveDuration(
        current().getDuration(),
        store.get().isLiveStream,
        current().getVideoEl()?.seekable,
      );
    const leaderTime = () => {
      const { participants, tsMap } = store.get();
      return getLeaderTime(participants.length, tsMap);
    };
    const roomTime = (time: number) =>
      toRoomTime(time, store.get().isLiveStream, getDuration());

    const localSeek = (roomTimeToSeek?: number) => {
      // Jump to the leader's position, or a custom one
      const target = getLocalSeekTarget({
        roomTime: roomTimeToSeek,
        leaderTime: leaderTime(),
        isLiveStream: store.get().isLiveStream,
        duration: getDuration(),
      });
      if (target !== undefined) {
        console.log("syncing self to leader or custom:", target);
        current().seekVideo(target);
      }
    };

    const localSetMute = (muted: boolean) => {
      current().setMute(muted);
    };

    const localSetVolume = (volume: number) => {
      const v = Math.min(1, Math.max(0, volume));
      current().setVolume(v);
      if (v > 0 && current().isMuted()) {
        current().setMute(false);
      }
    };

    const localToggleMute = () => localSetMute(!current().isMuted());

    /** Volume boost / Night mode for this device (audioBoost.ts). Call from a click so audio may start at once. */
    const setAudioBoost = (patch: Partial<BoostSettings>) => {
      const audioBoost = { ...store.get().audioBoost, ...patch };
      saveBoostSettings(audioBoost);
      store.set({ audioBoost });
      htmlRef.current.boost.set(audioBoost);
    };

    const localPlay = async () => {
      if (!store.get().roomMedia) {
        return;
      }
      // Someone who used the page may have sound. Not testing it then matters: Chromium can confuse the test clip with
      // our video, which starts at the same moment, and pause the wrong one
      const canAutoplay =
        store.get().isAutoPlayable ||
        navigator.userActivation?.hasBeenActive ||
        (await testAutoplay());
      store.set({ roomPaused: false, isAutoPlayable: canAutoplay });
      if (store.get().playback?.mode === "probing") {
        // No source yet: onHost starts playing once the probe has picked one (roomPaused is now false)
        return;
      }
      if (!store.get().isAutoPlayable || (share.localStream && !share.isFile)) {
        console.log("auto-muting to allow autoplay or screenshare host");
        localSetMute(true);
      } else {
        localSetMute(false);
      }
      try {
        await current().playVideo();
      } catch (e: any) {
        console.warn(e, e.name);
        if (e.name === "NotSupportedError" && usingNative()) {
          store.set({ loading: false, nonPlayableMedia: true });
        }
        if (e.name === "NotAllowedError" && !current().isMuted()) {
          // No sound yet after all (Safari wants a click on the player itself): muted, with the Unmute button
          store.set({ isAutoPlayable: false });
          localSetMute(true);
          await current()
            .playVideo()
            .catch((err: unknown) => console.warn(err));
        }
      }
    };

    const localPause = () => {
      store.set({ roomPaused: true });
      current().pauseVideo();
    };

    const fullscreenElement = (): Element | null =>
      document.fullscreenElement ??
      // Safari < 16.4
      (document as any).webkitFullscreenElement ??
      null;

    /** Whether the player container is fullscreen */
    const isFullscreen = () =>
      Boolean(
        containerRef.current && fullscreenElement() === containerRef.current,
      );

    /**
     * Toggles fullscreen on the player container (video + controls + chat overlay + menus), not the bare <video>, so
     * the custom controls keep working. iOS Safari has no element fullscreen: fall back to the video's native one.
     * Phones also lock to landscape where the browser allows it.
     */
    const toggleFullscreen = async () => {
      const el = containerRef.current as any;
      const video = htmlRef.current.getVideoEl() as any;
      try {
        if (fullscreenElement()) {
          if (document.exitFullscreen) {
            await document.exitFullscreen();
          } else {
            await (document as any).webkitExitFullscreen?.();
          }
          (screen.orientation as any)?.unlock?.();
          return;
        }
        if (el?.requestFullscreen) {
          await el.requestFullscreen({ navigationUI: "hide" });
        } else if (el?.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        } else if (usingNative() && video?.webkitEnterFullscreen) {
          video.webkitEnterFullscreen();
          return;
        } else {
          return;
        }
        if (isMobile() || window.matchMedia?.("(pointer: coarse)").matches) {
          await (screen.orientation as any)
            ?.lock?.("landscape")
            ?.catch?.(() => {});
        }
      } catch (e) {
        console.warn("fullscreen failed", e);
      }
    };

    /** A ghost (GHOST_SPECTATE) only watches: the room* actions below do nothing */
    const isGhost = () => store.get().ghost;

    /** Play for everyone (or, if the room is already playing and only this device stopped, just catch up) */
    const roomPlay = () => {
      if (isPauseDisabled() || isGhost()) {
        return;
      }
      if (store.get().roomPaused) {
        cmd.play();
      }
      localPlay();
    };

    const roomPause = () => {
      if (isPauseDisabled() || isGhost()) {
        return;
      }
      cmd.pause();
      localPause();
    };

    const roomTogglePlay = () => {
      if (current().shouldPlay()) {
        // e.g. YouTube paused itself while the room plays: roomPlay only catches up
        roomPlay();
      } else {
        roomPause();
      }
    };

    const roomSeek = (time: number) => {
      if (isGhost()) {
        return;
      }
      const target = Math.max(time, 0);
      current().seekVideo(target);
      cmd.seek(roomTime(target));
      // We picked a position: an end from here on is a real one
      store.set({ introSkipStart: null });
      // Our own reported time is stale for a moment; don't let the drift controller fight the seek
      driftRef.current = initialDriftState();
    };

    /** ±seconds for everyone, clamped to the media */
    const roomSeekBy = (seconds: number) => {
      const duration = getDuration();
      let target = current().getCurrentTime() + seconds;
      if (Number.isFinite(duration) && duration > 0) {
        target = Math.min(target, duration - 0.1);
      }
      roomSeek(target);
    };

    const roomRate = () => store.get().roomPlaybackRate || 1;

    /** Recomputes the sync indicator state and stores it if it changed */
    const updateSyncStatus = () => {
      const s = store.get();
      const status = getSyncStatus({
        connected: s.socketConnected,
        buffering: s.buffering && !s.roomPaused,
        correcting: driftRef.current.correcting,
        drift: driftValueRef.current,
      });
      if (!isSameSyncStatus(status, s.syncStatus)) {
        store.set({ syncStatus: status });
      }
    };

    const setBuffering = (buffering: boolean) => {
      if (store.get().buffering !== buffering) {
        store.set({ buffering });
        updateSyncStatus();
      }
    };

    // Mid-play stalls of the <video> (logic/stallDetector.ts): `waiting`, no data at the playhead, or a playhead that
    // stopped moving. YouTube reports its own BUFFERING state instead.
    const stall = new StallDetector();
    /** The <video> fired `waiting` and hasn't recovered yet */
    let waiting = false;
    /** Samples the <video> (every STALL_POLL_MS, and when it recovers) and updates `state.buffering` */
    const checkStall = () => {
      if (usingYoutube()) {
        stall.reset();
        return;
      }
      const s = store.get();
      const el = htmlRef.current.getVideoEl();
      if (!el) {
        stall.reset();
        setBuffering(false);
        return;
      }
      const time = el.currentTime || 0;
      const duration = el.duration;
      const nearEnd =
        Number.isFinite(duration) &&
        duration > 0 &&
        time >= duration - END_MARGIN_SEC;
      setBuffering(
        stall.update(
          {
            shouldPlay:
              Boolean(s.roomMedia) && !s.roomPaused && !el.paused && !el.ended,
            waiting,
            noData: el.readyState < HAVE_FUTURE_DATA,
            time,
            watchTime:
              !s.loading &&
              !document.hidden &&
              el.playbackRate > 0 &&
              !nearEnd &&
              !isWebRTCShare(s.roomMedia),
          },
          Date.now(),
        ),
      );
    };
    /** The <video>'s `waiting` (true) and `playing`/`canplay`/`emptied` (false); YouTube's BUFFERING state */
    const setWaiting = (value: boolean) => {
      if (usingYoutube()) {
        setBuffering(value);
        return;
      }
      waiting = value;
      if (!value) {
        // Recovering shows at once; a stall only after the detector's delay
        checkStall();
      }
    };

    const setSocketConnected = (socketConnected: boolean) => {
      store.set({ socketConnected });
      updateSyncStatus();
    };

    /** "Resync me": jump to the room's position and start the controller fresh */
    const resync = () => {
      driftRef.current = initialDriftState();
      driftValueRef.current = 0;
      current().setPlaybackRate(roomRate());
      localSeek();
      updateSyncStatus();
    };

    const onVideoEnded = (endedUrl: string) => {
      const { loading, roomLoop, playlist, roomMedia } = store.get();
      const action = decideOnVideoEnded({
        loading,
        loop: roomLoop,
        playlistLength: playlist.length,
        roomMedia,
        endedUrl,
      });
      if (action.type === "ignore") {
        return;
      }
      // Skip intro started this video past its end (shorter than the skip): it "ended" at once. Not a real end: the
      // server puts everyone back to 0 and resumes (REC:seek + REC:play) once a viewer reports the duration. Uses the
      // skip's start, not the notice, which the server may already have hidden.
      const skipStart = store.get().introSkipStart;
      const duration = getDuration();
      if (skipStart !== null && duration <= skipStart + 1) {
        return;
      }
      // A stale "ended" (queued before a seek moved the player away from the end, e.g. the join seek after that
      // undo): the player isn't at the end any more, so it isn't one
      if (
        Number.isFinite(duration) &&
        duration > 0 &&
        current().getCurrentTime() < duration - 1
      ) {
        return;
      }
      localPause();
      if (action.type === "loop") {
        localSeek(0);
        localPlay();
      } else if (action.type === "playlistNext") {
        // Pass the url of the video at the time this video was started
        cmd.playlistNext(action.url);
      } else if (action.type === "setMedia") {
        // Play next fileIndex
        cmd.setMedia(action.url);
      } else if (action.type === "stop" && store.get().videoMeta) {
        // Starts the next episode if the room is showing its card (the server ignores it otherwise)
        cmd.nextEpisode({ action: "ended", url: roomMedia });
      }
    };

    /** The <video> got to its end */
    const onElementEnded = () => {
      const { media } = htmlRef.current;
      // Else a file whose share is still starting: the room plays something else
      if (media && media === store.get().roomMedia) {
        onVideoEnded(media);
      }
    };

    /**
     * Drift correction, run on every REC:tsMap (~1 s): small drift nudges the playback rate (0.95–1.05× the room
     * speed), large drift seeks (see logic/sync.ts nextDriftAction). Updates the sync indicator.
     */
    const onTsMap = (tsMap: NumberDict) => {
      const s = store.get();
      const active =
        shouldAutoSyncRate({
          roomPaused: s.roomPaused,
          isLiveStream: s.isLiveStream,
          hasDuration: roomHasDuration(),
        }) &&
        !s.loading &&
        !s.buffering &&
        tsMap[clientId] !== undefined;
      if (!active) {
        if (driftRef.current.correcting) {
          current().setPlaybackRate(roomRate());
        }
        driftRef.current = {
          ...driftRef.current,
          correcting: false,
        };
        driftValueRef.current = 0;
        updateSyncStatus();
        return;
      }
      const drift = leaderTime() - tsMap[clientId];
      driftValueRef.current = drift;
      const { state, action } = nextDriftAction(driftRef.current, {
        drift,
        baseRate: roomRate(),
        now: Date.now(),
        allowedRates: usingYoutube()
          ? youtubeRef.current.getAvailablePlaybackRates()
          : undefined,
      });
      driftRef.current = state;
      if (Math.abs(current().getPlaybackRate() - action.rate) > 0.001) {
        current().setPlaybackRate(action.rate);
      }
      if (action.type === "seek") {
        console.log("drift %ss: seeking to the room", drift.toFixed(2));
        localSeek();
      }
      updateSyncStatus();
    };

    /**
     * Loads the YouTube IFrame API, which creates the player in the iframe once ready. The API only calls
     * onYouTubeIframeAPIReady the first time it loads in a page, so a room opened later in the same tab (in-app
     * navigation) creates its player right away instead of waiting for a callback that never comes.
     */
    const loadYouTube = () => {
      window.onYouTubeIframeAPIReady = createYouTubePlayer;
      if (window.YT?.Player) {
        createYouTubePlayer();
        return;
      }
      // Still loading (another room page started it): the callback above runs when it's done
      if (!document.querySelector(`script[src="${YOUTUBE_API_URL}"]`)) {
        const tag = document.createElement("script");
        tag.src = YOUTUBE_API_URL;
        document.body.append(tag);
      }
    };

    function createYouTubePlayer() {
      // Note: this fails silently if the element is not available
      const ytPlayer = new window.YT.Player(YOUTUBE_ELEMENT_ID, {
        events: {
          onReady: () => {
            console.log("yt onReady");
            youtubeRef.current = new YouTube(ytPlayer);
            store.set({ loading: false });
            // We might have failed to play YT originally, ask for the current video again
            if (usingYoutube()) {
              console.log("requesting host data again after ytReady");
              cmd.askHost();
            }
          },
          onStateChange: (e) => {
            const states = window.YT?.PlayerState;
            if (usingYoutube()) {
              setWaiting(e.data === states?.BUFFERING);
            }
            if (usingYoutube() && e.data === states?.CUED) {
              store.set({ loading: false });
              // YouTube can finish cueing after our playVideo (it cues in two steps), which leaves the new video
              // cued while the room plays: a queue advance that needed a click. Start it again, a few times per video.
              const { roomPaused, roomMedia } = store.get();
              const retry = cuedRetryRef.current;
              if (retry.media !== roomMedia) {
                cuedRetryRef.current = { media: roomMedia, count: 0 };
              }
              if (!roomPaused && cuedRetryRef.current.count < CUED_RETRIES) {
                cuedRetryRef.current.count++;
                localPlay();
              }
            }
            if (usingYoutube() && e.data === states?.ENDED) {
              console.log(e.data, e.target.getVideoUrl());
              onVideoEnded(e.target.getVideoUrl());
            }
            if (!usingYoutube()) {
              return;
            }
            // Nobody can click inside the YouTube player (no YouTube controls, and the gesture layer covers it), so
            // a PLAYING/PAUSED that disagrees with the room is the player acting on its own: autoplay blocked, a
            // background tab, a battery saver or extension. Never pass it on to the room (one viewer's player pausing
            // itself used to pause everyone, again after every play); follow the room or say what happened.
            const paused = store.get().roomPaused;
            if (e.data === states?.PLAYING && paused) {
              localPause();
            } else if (e.data === states?.PAUSED && !paused && isGhost()) {
              // A ghost only watches: keep following the room
              localPlay();
            } else if (e.data === states?.PAUSED && !paused) {
              store.set({
                playerNotice: {
                  text: "YouTube paused on this device. Press play to catch up.",
                  at: Date.now(),
                },
              });
            }
          },
        },
      });
    }

    return {
      /** The active player implementation for the room's media */
      current,
      html: () => htmlRef.current,
      youtube: () => youtubeRef.current,
      usingYoutube,
      usingNative,
      hasDuration: roomHasDuration,
      isPauseDisabled,
      isWebRTCShare: () => isWebRTCShare(store.get().roomMedia),
      getDuration,
      getLeaderTime: leaderTime,
      toRoomTime: roomTime,
      localSeek,
      localPlay,
      localPause,
      localSetMute,
      localSetVolume,
      localToggleMute,
      setAudioBoost,
      toggleFullscreen,
      isFullscreen,
      /** The player view registers its container element here (fullscreen target) */
      setContainer: (el: HTMLElement | null) => {
        containerRef.current = el;
      },
      getContainer: () => containerRef.current,
      roomTogglePlay,
      roomPlay,
      roomPause,
      roomSeek,
      roomSeekBy,
      setWaiting,
      checkStall,
      setSocketConnected,
      updateSyncStatus,
      resync,
      onTsMap,
      roomSetPlaybackRate: (
        rate: number,
        opts?: { hold?: boolean; end?: boolean },
      ) => {
        if (!isGhost() && cmd.setPlaybackRate(rate, opts) === false) {
          // Offline: only here, until REC:host after the reconnect
          store.set({ roomPlaybackRate: rate });
          current().setPlaybackRate(rate);
        }
      },
      roomSetLoop: (loop: boolean) => {
        if (!isGhost()) {
          cmd.setLoop(loop);
        }
      },
      onVideoEnded,
      onElementEnded,
      loadYouTube,
    };
  }, [store, cmd, clientId, share]);

  // Volume boost / Night mode: bind when a readable video loads or starts, reload when a new one can't be boosted
  useEffect(() => {
    const html = htmlRef.current;
    const boost = html.boost;
    boost.onStatus = (audioBoostStatus) => store.set({ audioBoostStatus });
    html.onBoostBlocked = () => {
      // Reload so this video plays on a fresh <video>. If that just happened, turn the boost off first: an inactive
      // boost never binds, so this can't loop.
      const now = Date.now();
      let last = 0;
      try {
        last = Number(window.sessionStorage.getItem(BOOST_RELOAD_AT_KEY)) || 0;
      } catch {
        // Treat as the first reload
      }
      const again = now - last < BOOST_RELOAD_LOOP_MS;
      if (again) {
        saveBoostSettings({ level: 1, night: false });
      }
      try {
        window.sessionStorage.setItem(BOOST_RELOAD_KEY, again ? "off" : "1");
        window.sessionStorage.setItem(BOOST_RELOAD_AT_KEY, String(now));
      } catch {
        // No notice after the reload, that's all
      }
      window.location.reload();
    };
    boost.set(store.get().audioBoost);
    try {
      const reloaded = window.sessionStorage.getItem(BOOST_RELOAD_KEY);
      if (reloaded) {
        window.sessionStorage.removeItem(BOOST_RELOAD_KEY);
        toast(
          reloaded === "off"
            ? "Reloaded to play this video, and turned volume boost and Night mode off."
            : "Reloaded to play this video. Volume boost and Night mode can't be used with it.",
          { tone: "warning" },
        );
      }
    } catch {
      // sessionStorage blocked
    }
    // Media events don't bubble, but capture listeners on the document see them
    const onMedia = (e: Event) => {
      if ((e.target as Element | null)?.id === VIDEO_ELEMENT_ID) {
        boost.refresh();
      }
    };
    const events = ["loadedmetadata", "play", "emptied"];
    events.forEach((e) => document.addEventListener(e, onMedia, true));
    return () => {
      events.forEach((e) => document.removeEventListener(e, onMedia, true));
      boost.onStatus = null;
      html.onBoostBlocked = null;
      boost.dispose();
    };
  }, [store]);

  // Watch the <video> for stalls the browser reports late or never
  useEffect(() => {
    const id = window.setInterval(api.checkStall, STALL_POLL_MS);
    return () => window.clearInterval(id);
  }, [api]);

  // Report our position to the room every second (and the duration now and then, for the watch history)
  useEffect(() => {
    if (!opts.connected) {
      return;
    }
    let lastDuration: DurationReport | null = null;
    const id = window.setInterval(() => {
      const { roomMedia, isLiveStream, loading } = store.get();
      // Not while our media is loading: the player is still at ~0 (or the previous video's time), and reporting that
      // would make us look like the room's position (a reload or re-join then restarted converted videos)
      if (roomMedia && !loading) {
        cmd.reportTime(api.toRoomTime(api.current().getCurrentTime()));
        const now = Date.now();
        const report = nextDurationReport(lastDuration, {
          media: roomMedia,
          duration: api.getDuration(),
          isLive: isLiveStream,
          hasDuration: hasDuration(roomMedia),
          now,
        });
        if (report !== undefined) {
          lastDuration = { media: roomMedia, duration: report, at: now };
          cmd.reportDuration(report);
        }
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [opts.connected, api, store, cmd]);

  return api;
}

export type PlayerApi = ReturnType<typeof usePlayer>;

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiFetch } from "../../../utils/api";
import { generateName } from "../../../utils/generateName";
import {
  getOrCreateClientId,
  isDash,
  isDirectVideoUrl,
  isFileShare,
  isHls,
  testAutoplay,
} from "../../../utils/utils";
import type { Chat } from "../../Chat/Chat";
import { createInitialRoomState } from "../roomState";
import {
  getMediaDisplayName,
  isWebRTCShare,
  parseShareUrl,
} from "../logic/media";
import { useStore } from "./useStore";
import { useSponsorBlock } from "./useSponsorBlock";
import { useEpisodeSegments } from "./useEpisodeSegments";
import { useIntroPreload } from "./useIntroPreload";
import { getJoinSeekTarget } from "../logic/sync";
import { useRoomSocket, type RoomSocketHandlers } from "./useRoomSocket";
import { usePlayer } from "./usePlayer";
import { getConvertStatus, useConvert } from "./useConvert";
import { isBoostActive } from "../audioBoost";
import { createShareSession, useShare } from "./useShare";
import { useChat } from "./useChat";
import { usePlaylist } from "./usePlaylist";
import { useSubtitles } from "./useSubtitles";
import { useReadyCheck } from "./useReadyCheck";
import { useSubtitleSync } from "../subsync/useSubtitleSync";
import { useCall } from "../call/useCall";
import { playDash, playHls, stopStream } from "../streamPlayers";
import { usePickTogether } from "../pick/usePickTogether";
import { toast } from "../ui/toast";
import { useAuth } from "../../AuthGate/AuthGate";
import { navigate } from "../../../router";
import { removeRecentRoom } from "../../../utils/recentRooms";
import { deviceStorage } from "../../../utils/storage";

declare global {
  interface Window {
    onYouTubeIframeAPIReady: any;
    YT: YT.JsApi;
  }
}

const MESSAGE_DURATION_MS = 3000;
const RECONNECTING = "Reconnecting...";
const OFFLINE_NOTICE = "You're offline. Try again once you're reconnected.";

/** `?visible=1` in the page URL: join visibly instead of as a ghost (the admin page's "Join visibly" link) */
const wantsVisibleJoin = () =>
  new URLSearchParams(window.location.search).get("visible") === "1";

/** One quiet toast when this device starts converting the room's video (replaces the previous one) */
const notifyConvertStart = (reason: string, heavy: boolean) =>
  toast(
    heavy
      ? `Converting the video on this device (${reason}). This can be heavy on phones and older laptops.`
      : `Converting for this browser: ${reason}`,
    { id: "wp-convert", title: "Auto-convert" },
  );

/**
 * Everything the room page needs: composes the store, socket, player, conversion, sharing, chat, playlist and
 * subtitle hooks, and wires the socket events to them. App.tsx only renders what this returns.
 */
export function useRoom(roomId: string) {
  const clientId = useMemo(() => getOrCreateClientId(), []);
  const [state, store] = useStore(createInitialRoomState);
  const shareSession = useRef(createShareSession()).current;
  const chatRef = useRef<Chat>(null);
  const handlersRef = useRef<RoomSocketHandlers>(null);
  /**
   * Where the room wants the current video (its REC:host start, moved by every REC:seek) and when we heard it. The
   * join seek when the media can play uses the latest one: a REC:seek that arrives while the video is still loading
   * (e.g. the server undoing a skipped intro) must not be overridden by the stale start.
   */
  const roomPositionRef = useRef({ time: 0, at: 0 });
  /** Counts the videos REC:host started loading: a slow one must not touch a later one */
  const loadRef = useRef(0);
  // The socket connects once we know whether autoplay is allowed
  const [ready, setReady] = useState(false);
  // Ghost spectate: `?visible=1` (or "Join visibly") asks the server to join normally; changing it reconnects
  const [visible, setVisible] = useState(wantsVisibleJoin);

  const { socket, cmd } = useRoomSocket(roomId, clientId, ready, handlersRef, {
    visible,
    isGhost: () => store.get().ghost,
    onBlocked: () => {
      toast(OFFLINE_NOTICE, { id: "wp-offline", tone: "warning" });
      // Toasts aren't visible in fullscreen
      store.set({ playerNotice: { text: OFFLINE_NOTICE, at: Date.now() } });
    },
  });
  // Read at call time by the socket handlers (kicked / access revoked send guests to the room password screen)
  const auth = useAuth();
  const authRef = useRef(auth);
  authRef.current = auth;

  const messageTimers = useRef<
    Partial<
      Record<"errorMessage" | "successMessage", ReturnType<typeof setTimeout>>
    >
  >({}).current;
  const showMessage = useCallback(
    (key: "errorMessage" | "successMessage", message: string) => {
      // The same message again counts as a new one (RoomMessages shows it again), for its full time
      clearTimeout(messageTimers[key]);
      store.set({
        [key]: message,
        [`${key}Count`]: store.get()[`${key}Count`] + 1,
      });
      messageTimers[key] = setTimeout(
        () => store.set({ [key]: "" }),
        MESSAGE_DURATION_MS,
      );
    },
    [store, messageTimers],
  );
  const showError = useCallback(
    (message: string) => showMessage("errorMessage", message),
    [showMessage],
  );

  const player = usePlayer({
    store,
    cmd,
    clientId,
    share: shareSession,
    connected: Boolean(socket),
  });
  const convertApi = useConvert({
    store,
    player,
    showError,
    reportIssue: cmd.reportPlaybackIssue,
    onConvertStart: notifyConvertStart,
  });
  const cancelLoad = useCallback(() => void loadRef.current++, []);
  const share = useShare({
    store,
    cmd,
    clientId,
    player,
    convert: convertApi,
    session: shareSession,
    showError,
    cancelLoad,
  });
  const chat = useChat({ store, chatRef });
  const playlist = usePlaylist({ store, cmd });
  const subtitles = useSubtitles({ store, player, clientId, cmd });
  const subsync = useSubtitleSync({
    store,
    player,
    cmd,
    clientId,
    subtitles,
    share: shareSession,
  });
  const readyCheck = useReadyCheck({
    store,
    cmd,
    player,
    clientId,
    connected: Boolean(socket),
  });
  const call = useCall({ store, cmd, clientId, roomId, player });
  const pick = usePickTogether({ store, cmd, clientId });
  useSponsorBlock({ state, store, cmd, player });
  useEpisodeSegments({ state, store, cmd, player });
  useIntroPreload({ state, store, player, setSkips: convertApi.setSkips });

  const actions = useMemo(() => {
    const updateName = (name: string) => {
      store.set({ myName: name });
      cmd.setName(name);
      deviceStorage.setItem("watchparty-username", name);
    };

    const displayName = (input?: string) =>
      getMediaDisplayName(input, store.get());

    const setLoadingFalse = () => store.set({ loading: false });

    /** "Alex paused": a toast, plus the player's on-screen display (toasts aren't visible in fullscreen) */
    const announce = (actor: PlaybackActor | undefined, verb: string) => {
      if (!actor || actor.id === clientId) {
        return;
      }
      const name = actor.name || store.get().nameMap[actor.id] || "Someone";
      const text = `${name} ${verb}`;
      toast(text, { id: "wp-playback-actor" });
      store.set({ playerNotice: { text, at: Date.now() } });
    };

    // REC:host: the room's media changed (or we just joined). Stop what's playing and load the new media.
    const onHost = async (data: HostState) => {
      const currentMedia = data.video || "";
      const prevMedia = store.get().roomMedia;
      if (share.endLostShare(currentMedia)) {
        // What the room plays instead comes with the next REC:host
        return;
      }
      share.yieldTo(currentMedia);
      if (isWebRTCShare(prevMedia)) {
        if (prevMedia !== currentMedia) {
          share.leaveShare({
            keepStream: parseShareUrl(currentMedia)?.sharerId === clientId,
          });
        } else {
          // Ignore, it's probably a reconnection. A file may have been paused or resumed meanwhile (here or there)
          if (
            isFileShare(currentMedia) &&
            data.paused !== store.get().roomPaused
          ) {
            if (data.paused) {
              player.localPause();
            } else {
              player.localPlay();
            }
          }
          return;
        }
      }
      const load = ++loadRef.current;
      subsync.onVideoChange();
      // Before the old video and its tracks are cleared
      subtitles.captureCarry();
      store.set({
        roomMedia: currentMedia,
        roomPaused: data.paused,
        roomSubtitle: data.subtitle,
        roomLoop: data.loop,
        roomPlaybackRate: data.playbackRate,
        loading: Boolean(data.video),
        nonPlayableMedia: false,
        isLiveStream: false,
        // A skipped intro is announced right after this (REC:introSkip)
        introSkip: null,
        introSkipStart: null,
        // The new video's segments come with REC:sponsorSegments
        sponsorSegments: null,
        sponsorSkip: null,
        // …and REC:episodeSegments
        episodeSegments: null,
        episodeSkip: null,
      });
      const video = player.html().getVideoEl();

      // Stop all players
      // Unless the user is sharing a file, because we play it in our <video> and capture the stream (useShare stopped
      // the stream player before that)
      if (!shareSession.isFile) {
        stopStream();
        convertApi.stopConvert();
        player.html().pauseVideo();
      }
      player.youtube().stopVideo();

      if (!shareSession.isFile) {
        player.current().clearState();
      }
      subtitles.onHostOffset(data.subtitleOffset, data.subtitleScale);
      if (data.subtitle) {
        player.current().loadSubtitles(data.subtitle);
        // Room auto-sync (waits for the cues to load; no-op unless the room setting is on)
        subsync.evaluate();
      }
      if (data.playbackRate) {
        player.current().setPlaybackRate(data.playbackRate);
      }

      if (player.isWebRTCShare()) {
        console.log(
          "exiting REC:host since we are using webRTC (fileshare or screenshare). Check setupRTCConnections()",
        );
        setLoadingFalse();
        return;
      }
      if (player.usingYoutube() && !player.youtube().isReady()) {
        console.log(
          "YT player not ready, onReady callback will retry when it is",
        );
        return;
      }
      const src = data.video;
      const time = data.videoTS;
      roomPositionRef.current = { time, at: Date.now() };
      const onLive = (isLiveStream: boolean) => store.set({ isLiveStream });
      player.html().media = player.usingNative() ? src : "";
      if (isDash(src)) {
        if (!(await playDash(video, src, onLive))) {
          return;
        }
      } else if (isHls(src) && window.MediaSource) {
        // Prefer using hls.js if MediaSource Extensions are supported
        // otherwise fallback to native HLS support using video tag (i.e. iPhones)
        if (!(await playHls(video, src, onLive))) {
          return;
        }
      } else if (isDirectVideoUrl(src)) {
        // Probes the file and plays it directly, converts it, or reports that it can't (see useConvert)
        await convertApi.playUrl(src, time);
      } else {
        await player.current().setSrcAndTime(src, time);
      }
      if (load !== loadRef.current) {
        // Another video came while this one was looked into
        return;
      }
      // Start this video. Use the current room state: REC:play/pause may have arrived while the link was probed
      if (!store.get().roomPaused) {
        player.localPlay();
      }
      // Do right before playing
      video?.addEventListener(
        "canplay",
        () => {
          if (load !== loadRef.current) {
            // This one never got to play: what can play now is a later video
            return;
          }
          setLoadingFalse();
          // The room's start, or a REC:seek that arrived while we were loading
          const position = roomPositionRef.current;
          let ts = undefined;
          // Hls and Dash reset position back to 0 so set it back here
          if (isHls(src) || isDash(src) || store.get().isLiveStream) {
            ts = position.time;
          }
          // Resync since the loading might have taken some time: to the other viewers, or (alone) to where the room
          // was, never to our own position, which was ~0 while loading (a reload used to restart converted videos)
          const s = store.get();
          player.localSeek(
            ts ??
              getJoinSeekTarget({
                tsMap: s.tsMap,
                selfId: clientId,
                participantCount: s.participants.length,
                hostTime: position.time,
                hostReceivedAt: position.at,
                now: Date.now(),
                paused: s.roomPaused,
                rate: s.roomPlaybackRate || 1,
              }),
          );
          if (s.roomPlaybackRate) {
            // Loading a source resets the speed; it may have changed meanwhile too
            player.current().setPlaybackRate(s.roomPlaybackRate);
          }
        },
        { once: true },
      );
    };

    const handlers: RoomSocketHandlers = {
      connect: async () => {
        store.set({
          connection: "connected",
          // A ghost hears REC:ghost right after connecting
          ghost: false,
          overlayMsg: "",
          errorMessage: "",
          successMessage: "",
          warningMessage: "",
        });
        player.setSocketConnected(true);
        call.onConnect();
        // The History tab was opened before: subscribe this connection again
        if (store.get().history !== null) {
          cmd.historyList();
        }
        // Use the name in our state; signed-in people start with their username, others with a random name
        const { authRequired, user } = authRef.current;
        const known =
          store.get().myName || (authRequired && user ? user.username : "");
        if (known) {
          updateName(known);
          return;
        }
        let generated: string;
        try {
          generated = await generateName();
        } catch (e) {
          // No name for now: they can still type one, and the next connection tries again
          console.warn("couldn't get a random name", e);
          return;
        }
        // They may have typed a name meanwhile: that one stays
        if (!store.get().myName) {
          updateName(generated);
        }
      },
      connectError: (err, retrying) => {
        if (retrying && store.get().connection === "connected") {
          // Already in the room (the server restarts, the network is gone): the video plays on meanwhile
          store.set({ warningMessage: RECONNECTING });
          return;
        }
        if (err.message === "Invalid namespace") {
          store.set({ overlayMsg: "Couldn't load this room." });
        } else if (err.message === "wrong_origin") {
          store.set({
            overlayMsg:
              "This page's address isn't the one the server is reached at, so it refused the connection. The person who runs it can check the proxy settings.",
          });
        } else if (err.message === "password") {
          store.set({
            overlayMsg: "This room has a password, which isn't supported.",
          });
        } else {
          store.set({ overlayMsg: err?.message ?? "An error occurred" });
        }
      },
      disconnect: (reason) => {
        player.setSocketConnected(false);
        call.onDisconnect(reason);
        if (reason === "io server disconnect") {
          // the disconnection was initiated by the server (e.g. another tab took over), you need to reconnect manually
          if (store.get().isPublishing) {
            // Stop recording; the other tab ends the share for the room (endLostShare), or the server does
            share.leaveShare();
          }
          store.set({ overlayMsg: "Disconnected from server." });
        } else {
          // else the socket will automatically try to reconnect
          // Use the alert pill since it's less disruptive
          store.set({ warningMessage: RECONNECTING });
        }
      },
      errorMessage: (err) => showMessage("errorMessage", err),
      successMessage: (msg) => showMessage("successMessage", msg),
      kicked: () => {
        if (authRef.current.role === "guest") {
          authRef.current.roomAccessLost(roomId, "kicked");
        } else {
          // Accounts stay out of this room until the host changes the password; everything else still works
          toast("You were removed from this room.", { tone: "warning" });
          navigate("/");
        }
      },
      "REC:roomAccess": (roomAccess) => store.set({ roomAccess }),
      "REC:roomHost": (roomHost) => store.set({ roomHost }),
      "REC:accessRevoked": () =>
        authRef.current.roomAccessLost(roomId, "passwordChanged"),
      "REC:roomDeleted": (info) => {
        removeRecentRoom(roomId);
        if (info?.by?.id === clientId) {
          // We deleted it: back to Home
          toast("Room deleted.");
          navigate("/");
          return;
        }
        const by = info?.by
          ? store.get().nameMap[info.by.id] || info.by.name || null
          : null;
        store.set({ roomDeleted: { by } });
      },
      "REC:play": (_video, actor) => {
        player.localPlay();
        announce(actor, "played");
      },
      "REC:pause": (actor) => {
        player.localPause();
        announce(actor, "paused");
      },
      "REC:subtitleOffset": (data) => {
        if (data && typeof data.offset === "number") {
          subtitles.onRemoteOffset(data.offset, data.scale);
        }
      },
      "REC:seek": (time) => {
        roomPositionRef.current = { time, at: Date.now() };
        store.set({ introSkipStart: null });
        player.localSeek(time);
      },
      "REC:playbackRate": (rate) => {
        store.set({ roomPlaybackRate: rate });
        if (rate > 0) {
          player.current().setPlaybackRate(rate);
        }
      },
      "REC:subtitle": (url) => {
        subtitles.onSubtitle(url);
        subsync.evaluate();
      },
      "REC:subtitleSync": subsync.onEvent,
      "REC:loop": (loop) => store.set({ roomLoop: loop }),
      "REC:host": onHost,
      "REC:chat": chat.onMessage,
      "REC:addReaction": chat.onAddReaction,
      "REC:removeReaction": chat.onRemoveReaction,
      "REC:tsMap": (tsMap) => {
        store.set({ tsMap });
        // Drift correction (playback rate nudges / seeks) and the sync indicator
        player.onTsMap(tsMap);
        subtitles.syncToSharer();
      },
      "REC:nameMap": (nameMap) => store.set({ nameMap }),
      "REC:pictureMap": (pictureMap) => store.set({ pictureMap }),
      roster: (participants) => {
        store.set({ participants });
        share.setupRTCConnections();
      },
      chatinit: chat.onInit,
      playlist: (items) => store.set({ playlist: items }),
      "REC:watchlist": (items) =>
        store.set({ watchlist: Array.isArray(items) ? items : [] }),
      "REC:watchlistOpen": (info) =>
        store.set({ watchlistOpen: { ...info, at: Date.now() } }),
      "REC:videoMeta": (videoMeta) => {
        store.set({ videoMeta });
        subtitles.onVideoMeta();
      },
      "REC:introSkip": (info) => {
        const skipped =
          info && typeof info.seconds === "number" && info.seconds > 0;
        store.set({
          introSkip: skipped ? { seconds: info.seconds, at: Date.now() } : null,
          // null only hides the notice: the start stays known until someone seeks
          ...(skipped ? { introSkipStart: info.seconds } : {}),
        });
      },
      "REC:sponsorSegments": (sponsorSegments) =>
        store.set({ sponsorSegments }),
      "REC:sponsorSkip": (info) =>
        store.set({ sponsorSkip: info ? { ...info, at: Date.now() } : null }),
      "REC:episodeSegments": (episodeSegments) =>
        store.set({ episodeSegments }),
      "REC:episodeSkip": (info) =>
        store.set({ episodeSkip: info ? { ...info, at: Date.now() } : null }),
      "REC:playbackIssue": (issue) =>
        store.set({ playbackIssue: { ...issue, at: Date.now() } }),
      "REC:roomSettings": (roomSettings) => {
        const was = store.get().roomSettings.autoSyncSubtitles;
        store.set({ roomSettings });
        if (roomSettings.autoSyncSubtitles && !was) {
          // Turned on with subtitles already showing: sync those too
          subsync.evaluate();
        }
      },
      "REC:schedule": (schedule) => store.set({ schedule }),
      "REC:readyCheck": readyCheck.onState,
      "REC:nextEpisode": (nextEpisode) =>
        store.set({ nextEpisode: { ...nextEpisode, at: Date.now() } }),
      "REC:episodePlay": (result) =>
        store.set({ episodePlay: { ...result, at: Date.now() } }),
      signalSS: share.handleSignal,
      "REC:shareRefused": share.onRefused,
      "REC:callState": call.onState,
      "REC:callSignal": call.onSignal,
      "REC:callModerated": call.onModerated,
      "REC:pick": pick.onState,
      "REC:history": (info) =>
        store.set({ history: Array.isArray(info?.items) ? info.items : [] }),
      "REC:pickDeck": pick.onDeck,
      "REC:ghost": (info) => {
        const ghost = info?.active === true;
        store.set({ ghost });
        if (ghost) {
          // View-only: never in the call (a reload of a tab that was in it may have started rejoining)
          call.teardown();
        }
      },
    };

    return { updateName, displayName, handlers };
  }, [
    roomId,
    clientId,
    store,
    cmd,
    player,
    convertApi,
    share,
    chat,
    subtitles,
    subsync,
    readyCheck,
    call,
    pick,
    shareSession,
    showMessage,
  ]);

  useLayoutEffect(() => {
    handlersRef.current = actions.handlers;
  }, [actions]);

  // Mount: heartbeat, autoplay check, YouTube API, then connect. Unmount: stop sharing (the socket hook disconnects).
  useEffect(() => {
    let unmounted = false;
    // Send heartbeat to the server
    const heartbeat = window.setInterval(
      () => apiFetch("/ping"),
      10 * 60 * 1000,
    );
    (async () => {
      const canAutoplay = await testAutoplay();
      if (unmounted) {
        return;
      }
      store.set({ isAutoPlayable: canAutoplay });
      player.loadYouTube();
      setReady(true);
    })();
    return () => {
      unmounted = true;
      window.clearInterval(heartbeat);
    };
    // Runs once per room page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A layout effect so this cleanup runs before the socket disconnects (CMD:leaveScreenShare still gets sent)
  const shareRef = useRef(share);
  shareRef.current = share;
  useLayoutEffect(() => () => void shareRef.current.stopPublishing(), []);
  useEffect(() => stopStream, []);

  // Theater/video fullscreen
  useEffect(() => {
    document.onfullscreenchange = () => {
      store.set({ fullScreen: Boolean(document.fullscreenElement) });
      setTimeout(() => chatRef.current?.scrollToBottom(), 100);
    };
    return () => {
      document.onfullscreenchange = null;
    };
  }, [store]);

  // Volume boost turned on: Firefox needs laced Matroska re-packed to play it smoothly (useConvert.repackForBoost)
  const boostActive = isBoostActive(state.audioBoost);
  useEffect(() => {
    if (boostActive) {
      void convertApi.repackForBoost();
    }
  }, [boostActive, convertApi]);

  // room.convert also carries the live "Converting · 34% buffered" status for the player/top bar
  const convertStatus = getConvertStatus(state);
  const convertStatusKey = convertStatus
    ? `${convertStatus.label}|${convertStatus.heavy}|${convertStatus.reason}`
    : "";
  const convert = useMemo(
    () => ({ ...convertApi, status: convertStatus }),
    // convertStatus is derived from the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [convertApi, convertStatusKey],
  );

  /** Ghost spectate: reconnect as a normal, visible member (and stay visible on reload) */
  const joinVisibly = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("visible", "1");
    window.history.replaceState(window.history.state, "", url);
    store.set({ ghost: false });
    setVisible(true);
  }, [store]);

  return {
    state,
    store,
    clientId,
    joinVisibly,
    cmd,
    socket,
    chatRef,
    player,
    convert,
    share,
    playlist,
    subtitles,
    subsync,
    readyCheck,
    call,
    pick,
    showError,
    updateName: actions.updateName,
    getMediaDisplayName: actions.displayName,
  };
}

export type Room = ReturnType<typeof useRoom>;

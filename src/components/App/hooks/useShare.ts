import { useMemo } from "react";
import { stopStream } from "../streamPlayers";
import { getIceServers } from "../../../utils/iceServers";
import { openFileSelector } from "../../../utils/utils";
import { isClientTranscodeSupported } from "../../../utils/clientTranscode";
import config from "../../../config";
import type { RoomStore } from "../roomState";
import type { RoomCommands, SignalMessage } from "../socketEvents";
import type { PlayerApi } from "./usePlayer";
import type { ConvertApi } from "./useConvert";
import { findSharer, parseShareUrl } from "../logic/media";
import { stripExtmapAllowMixed, tuneAnswerSdp } from "../logic/sdp";

/**
 * Mutable WebRTC state for screen/file share. Not React state: connections change during signaling and nothing
 * renders them directly (the store's isPublishing flag drives the UI).
 */
export interface ShareSession {
  /** The stream this device is sharing (screen capture, or captureStream() of the <video> playing a file) */
  localStream?: MediaStream;
  /** Whether localStream comes from a file played in our own <video> */
  isFile: boolean;
  /** CMD:joinScreenShare was sent for localStream: a REC:shareRefused is about it */
  announced: boolean;
  /** The player was silent before we started (a screen sharer's own player is muted while sharing) */
  wasMuted: boolean;
  /** The local file being shared, if any (subtitle auto-sync reads its audio) */
  file?: File;
  /** As the sharer: one connection per viewer, by client id */
  publisherConns: PCDict;
  /** As a viewer: the connection to the sharer */
  consumerConn?: RTCPeerConnection;
}

export const createShareSession = (): ShareSession => ({
  isFile: false,
  announced: false,
  wasMuted: false,
  publisherConns: {},
});

/** Same words as the server's refusal */
const ALREADY_SHARED = "There is already an active share in this room";

/** Resolves once the video knows its tracks (true), or can't be played (false) */
const videoLoaded = (video: HTMLMediaElement) =>
  new Promise<boolean>((resolve) => {
    const done = (loaded: boolean) => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      resolve(loaded);
    };
    const onLoaded = () => done(true);
    const onError = () => done(false);
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
  });

/**
 * Screen share and file share. Both publish a MediaStream peer-to-peer to every viewer: the room media becomes
 * screenshare:// or fileshare://, the server relays signaling (signalSS) and the ICE servers come from /iceServers.
 */
export function useShare(opts: {
  store: RoomStore;
  cmd: RoomCommands;
  clientId: string;
  player: PlayerApi;
  convert: ConvertApi;
  session: ShareSession;
  showError: (message: string) => void;
  /** The <video> is ours now: a room video that's still loading into it must not touch it anymore */
  cancelLoad: () => void;
}) {
  const { store, cmd, clientId, player, convert, session } = opts;
  const { showError, cancelLoad } = opts;

  return useMemo(() => {
    const setLocalStream = (
      stream: MediaStream | undefined,
      isFile: boolean,
    ) => {
      session.localStream = stream;
      session.isFile = isFile;
      session.announced = false;
      if (!stream) {
        session.file = undefined;
      }
      store.set({ isPublishing: Boolean(stream) });
    };

    /**
     * The room's video isn't this share anymore (it ended, or someone replaced it): close its connections and, unless
     * we're just starting our own, give our stream back.
     */
    const leaveShare = ({ keepStream = false } = {}) => {
      session.consumerConn?.close();
      session.consumerConn = undefined;
      Object.values(session.publisherConns).forEach((pc) => {
        pc.close();
      });
      session.publisherConns = {};
      if (keepStream) {
        return;
      }
      convert.stopConvert();
      if (session.localStream) {
        // We don't actually need to unmute if it's a fileshare but this is fine
        player.localSetMute(false);
      }
      session.localStream?.getTracks().forEach((track) => {
        track.stop();
      });
      setLocalStream(undefined, false);
    };

    /** Ends our share for everyone (offline: once we're back, see endLostShare) */
    const stopPublishing = async () => {
      if (session.localStream) {
        cmd.leaveScreenShare();
      }
      leaveShare();
    };

    /**
     * REC:host says the room shows our share, but this page has no stream for it: it was reloaded, or we stopped
     * while offline. Ends the share and returns true.
     */
    const endLostShare = (media: string) => {
      if (
        session.localStream ||
        store.get().ghost ||
        parseShareUrl(media)?.sharerId !== clientId
      ) {
        return false;
      }
      cmd.leaveScreenShare();
      return true;
    };

    /** The share didn't start (refused, or the connection dropped while it was starting): give everything back */
    const abandonShare = () => {
      const isScreen = session.localStream && !session.isFile;
      session.localStream?.getTracks().forEach((track) => track.stop());
      setLocalStream(undefined, false);
      convert.stopConvert();
      if (isScreen && !session.wasMuted && player.current().isMuted()) {
        player.localSetMute(false);
      }
    };

    /** Tells the room about our stream. False (and everything given back) when that isn't possible */
    const announce = (file: boolean) => {
      session.announced = true;
      if (cmd.joinScreenShare(file) === false) {
        abandonShare();
        return false;
      }
      return true;
    };

    /** The server didn't accept our share */
    const onRefused = ({ message }: { message: string }) => {
      showError(message);
      if (
        // Stopped already, or this was about an earlier one and the next is still starting
        !session.announced ||
        // Ours is on: this was a second try
        parseShareUrl(store.get().roomMedia)?.sharerId === clientId
      ) {
        return;
      }
      const hadPlayer = session.isFile;
      abandonShare();
      if (hadPlayer) {
        // The file played in our <video>: load what the room plays again
        cmd.askHost();
      }
    };

    /**
     * REC:host shows someone else's share while ours was starting: they were first. Gives our stream back before
     * we connect to theirs. (A refusal still comes if we had asked, with the reason.)
     */
    const yieldTo = (media: string) => {
      const sharer = parseShareUrl(media)?.sharerId;
      if (
        !session.localStream ||
        !sharer ||
        sharer === clientId ||
        media === store.get().roomMedia
      ) {
        return;
      }
      if (!session.announced) {
        showError(ALREADY_SHARED);
      }
      abandonShare();
    };

    const someoneElseShares = () => {
      const sharer = findSharer(store.get().participants);
      return Boolean(sharer) && sharer?.id !== clientId;
    };

    const startScreenShare = async () => {
      if (cmd.blockedOffline()) {
        return;
      }
      if (navigator.mediaDevices.getDisplayMedia) {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          //@ts-expect-error
          video: { height: 720, logicalSurface: true },
          audio: {
            autoGainControl: false,
            channelCount: 2,
            echoCancellation: false,
            noiseSuppression: false,
            sampleRate: 48000,
            sampleSize: 16,
          },
        });
        if (someoneElseShares()) {
          // Started while the screen was being chosen
          stream.getTracks().forEach((track) => track.stop());
          showError(ALREADY_SHARED);
          return;
        }
        session.wasMuted = player.current().isMuted();
        setLocalStream(stream, false);
        const [picture] = stream.getVideoTracks();
        if (picture) {
          // "Stop sharing" in the browser's own bar, which can come before the room heard of the share
          picture.onended = () =>
            session.announced ? void stopPublishing() : abandonShare();
        }
        // Warm the ICE server cache before viewers start connecting
        await getIceServers();
        if (session.localStream === stream) {
          announce(false);
        }
      }
    };

    // Plays `source` in our own <video> (converted first if asked) and publishes its captureStream() to the room
    // through the file-share pipeline. Returns false if it didn't start.
    const publishFromVideo = async (
      source: File | string,
      options: { convert: boolean; startTime?: number },
    ): Promise<boolean> => {
      if (options.convert && !isClientTranscodeSupported()) {
        showError("Your browser doesn't support converting videos");
        return false;
      }
      if (!options.convert && typeof source === "string") {
        // A cross-origin <video> can't be captured; URL shares always go through the converter
        return false;
      }
      if (cmd.blockedOffline()) {
        return false;
      }
      if (someoneElseShares()) {
        // Before taking the <video>, which shows their share
        showError(ALREADY_SHARED);
        return false;
      }
      convert.stopConvert();
      stopStream();
      cancelLoad();
      player.current().clearState();
      const video = player.html().getVideoEl();
      // Else a video that hadn't loaded yet leaves its start position to ours
      video.currentTime = 0;
      player.html().media = `fileshare://${clientId}`;
      if (options.convert) {
        const transcoder = convert.createTranscoder(
          source,
          video,
          options.startTime ?? 0,
          (err) => {
            // Conversion failed mid-share
            showError(`Conversion failed: ${err.message}`);
            const { announced } = session;
            stopPublishing();
            if (!announced) {
              // No share for the server to end, so it won't send what the room plays by itself
              cmd.askHost();
            }
          },
        );
        try {
          await transcoder.start();
        } catch (err) {
          console.error(err);
          if (convert.isCurrent(transcoder)) {
            convert.stopConvert();
            showError(
              err instanceof Error
                ? err.message
                : "Unable to convert this file",
            );
            // The file took the player: load what the room plays again
            cmd.askHost();
          }
          return false;
        }
        if (!convert.isCurrent(transcoder)) {
          // Cancelled while starting up
          return false;
        }
      } else {
        video.src = URL.createObjectURL(source as File);
      }
      session.file = typeof source === "string" ? undefined : source;
      video.play();
      //@ts-expect-error captureStream isn't in the DOM types for HTMLMediaElement
      const stream: MediaStream | undefined = video?.captureStream();
      setLocalStream(stream, true);
      if (!stream) {
        return false;
      }
      // The stream gets its tracks once the file loaded: viewers who connect before that would never get any
      if (stream.getTracks().length === 0) {
        const loaded = await videoLoaded(video);
        if (session.localStream !== stream) {
          // Stopped meanwhile
          return false;
        }
        if (!loaded) {
          abandonShare();
          showError(
            "This browser can't play that file. Try converting it while sharing.",
          );
          cmd.askHost();
          return false;
        }
      }
      // Warm the ICE server cache before viewers start connecting
      await getIceServers();
      return session.localStream === stream && announce(true);
    };

    // Shares a file from this device. With convert, the file is first transcoded in this browser (see useConvert),
    // then shared the same way as an unconverted file.
    const startFileShare = async (options?: { convert?: boolean }) => {
      const files = await openFileSelector();
      if (!files) {
        return;
      }
      await publishFromVideo(files[0], { convert: Boolean(options?.convert) });
    };

    /**
     * "Share converted stream": for viewers whose device can't play or convert the room's video, this device
     * converts the URL once and streams the result to everyone over the file-share pipeline (limited by this
     * device's upload). The AIOStreams metadata is re-attached to the new fileshare:// media.
     */
    const startUrlShare = async (
      url: string,
      options: { startTime?: number; meta?: VideoMeta | null } = {},
    ) => {
      const started = await publishFromVideo(url, {
        convert: true,
        startTime: options.startTime,
      });
      if (started && options.meta) {
        cmd.setVideoMeta(`fileshare://${clientId}`, options.meta);
      }
      return started;
    };

    const sendSignal = (to: string, msg: SignalMessage, sharer?: boolean) =>
      cmd.signal(to, msg, sharer);

    // Creates the connections for the current roster (called on every roster change)
    const setupRTCConnections = async () => {
      if (!player.isWebRTCShare()) {
        return;
      }
      // Everything below runs synchronously after this, so concurrent calls can't create duplicate connections
      const iceServers = await getIceServers();
      if (!player.isWebRTCShare()) {
        return;
      }
      const { participants } = store.get();
      const sharer = findSharer(participants);
      const localTrack = session.localStream?.getVideoTracks()[0];
      if (localTrack && !localTrack.onended) {
        // Stop sharing if the local stream stops
        localTrack.onended = () => stopPublishing();
      }

      // We're the sharer, create a connection to each other member
      if (sharer?.id === clientId) {
        // Delete and close any connections that aren't in the current member list (maybe someone disconnected)
        // This allows them to rejoin later
        const clientIds = new Set(participants.map((p) => p.id));
        Object.entries(session.publisherConns).forEach(([key, value]) => {
          if (!clientIds.has(key)) {
            value.close();
            delete session.publisherConns[key];
          }
        });

        participants.forEach((user) => {
          const id = user.id;
          if (id === clientId && session.isFile) {
            // Don't set up a connection to ourselves if sharing file
            return;
          }
          if (!session.publisherConns[id]) {
            // Set up the RTCPeerConnection for sharing media to each member
            const pc = new RTCPeerConnection({ iceServers });
            session.publisherConns[id] = pc;
            const stream = session.localStream;
            stream?.getTracks().forEach((track) => {
              pc.addTrack(track, stream);
            });
            pc.onicecandidate = (event) => {
              // We generated an ICE candidate, send it to peer
              if (event.candidate) {
                sendSignal(id, { ice: event.candidate }, true);
              }
            };
            pc.onnegotiationneeded = async () => {
              // Start connection for peer's video
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              sendSignal(id, { sdp: pc.localDescription }, true);
            };
          }
        });
      }
      // We're a watcher, establish connection to sharer
      // If screensharing, sharer also does this
      // If filesharing, sharer does not do this since we use our own <video>
      if (sharer && !session.consumerConn && !session.isFile) {
        const pc = new RTCPeerConnection({ iceServers });
        session.consumerConn = pc;
        pc.onicecandidate = (event) => {
          // We generated an ICE candidate, send it to sharer
          if (event.candidate) {
            sendSignal(sharer.id, { ice: event.candidate });
          }
        };
        pc.ontrack = (event: RTCTrackEvent) => {
          // Mount the stream from sharer
          const video = player.html().getVideoEl();
          if (video) {
            video.src = "";
            video.srcObject = event.streams[0];
            player.localPlay();
          }
        };
      }
    };

    // Handles a signaling message relayed by the server
    const handleSignal = async (data: {
      msg: SignalMessage;
      from: string;
      sharer: boolean;
    }) => {
      config.NODE_ENV === "development" && console.log(data);
      // setupRTCConnections waits for the ICE servers before creating connections, so wait for them too
      // (it awaited first, so its connections exist by the time this continues)
      await getIceServers();
      const { msg, from } = data;
      // Determine whether the message came from the sharer or the sharee
      const pc = data.sharer
        ? session.consumerConn
        : session.publisherConns[from];
      if (!pc) {
        console.warn("signalSS: no connection for", from);
        return;
      }
      if (msg.ice !== undefined) {
        pc.addIceCandidate(new RTCIceCandidate(msg.ice));
      } else if (msg.sdp && msg.sdp.type === "offer") {
        const offer = {
          type: msg.sdp.type,
          sdp: stripExtmapAllowMixed(msg.sdp.sdp ?? ""),
        };
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await pc.createAnswer();
        //@ts-expect-error window.chrome is Chromium-only
        const isChromium = Boolean(window.chrome);
        if (answer.sdp) {
          answer.sdp = tuneAnswerSdp(answer.sdp, isChromium);
        }
        await pc.setLocalDescription(answer);
        sendSignal(from, { sdp: pc.localDescription }, !data.sharer);
      } else if (msg.sdp && msg.sdp.type === "answer") {
        pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
      }
    };

    return {
      startScreenShare,
      startFileShare,
      startUrlShare,
      stopPublishing,
      leaveShare,
      endLostShare,
      yieldTo,
      onRefused,
      setupRTCConnections,
      handleSignal,
    };
  }, [store, cmd, clientId, player, convert, session, showError, cancelLoad]);
}

export type ShareApi = ReturnType<typeof useShare>;

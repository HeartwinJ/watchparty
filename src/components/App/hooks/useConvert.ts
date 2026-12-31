import { useMemo, useRef } from "react";
import {
  ClientTranscoder,
  describeAudioTracks,
  probeMedia,
  type SkipRange,
} from "../../../utils/clientTranscode";
import {
  AUTO_CONVERT_KEY,
  type PlaybackState,
  type RoomState,
  type RoomStore,
} from "../roomState";
import {
  decidePlayback,
  switchableAudioTracks,
  type PlaybackDecision,
  type ProbeResult,
} from "../logic/playback";
import { hasLacedAudio, urlRangeReader } from "../../../utils/matroskaLacing";
import { isBoostActive, stuttersOnLacedAudio } from "../audioBoost";
import type { PlayerApi } from "./usePlayer";
import {
  preferredAudioLanguage,
  rememberAudioLanguage,
  type AudioPref,
} from "../logic/audioCarry";

const localStore = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

/** What the player/top bar can show while this device converts the room's video */
export interface ConvertStatus {
  /** e.g. "Converting · 34% buffered" */
  label: string;
  /** 0–1, how much of the file has been converted */
  progress: number;
  /** The video is re-encoded (heavy on weak devices), not just remuxed */
  heavy: boolean;
  /** Why conversion is needed, e.g. "AC-3 audio isn't supported in this browser" */
  reason: string;
}

/** Pure: the conversion status line for the current state, or null when not converting */
export function getConvertStatus(
  state: Pick<RoomState, "playback" | "convertProgress">,
): ConvertStatus | null {
  const { playback, convertProgress } = state;
  if (playback?.mode !== "convert" || convertProgress === undefined) {
    return null;
  }
  const pct = Math.round(Math.min(Math.max(convertProgress, 0), 1) * 100);
  return {
    label: `Converting · ${pct}% buffered`,
    progress: convertProgress,
    heavy: playback.heavy,
    reason: playback.reason,
  };
}

/** Why a directly playing file switches to the converter: the viewer picked another audio track in the Audio menu */
export const SWITCH_TRACK_REASON = "playing the audio track you picked";

/** Why a file plays through the converter only because of Volume boost / Night mode (see needsRepack) */
export const REPACK_REASON =
  "Volume boost needs this file's audio re-packed in this browser";
const LACING_TIMEOUT_MS = 8000;

type AudioTrackCodec = Parameters<
  typeof describeAudioTracks
>[0][number]["codec"];

/**
 * In-browser conversion of media the browser can't play natively (clientTranscode.ts: WebCodecs + mediabunny, both
 * loaded lazily). playUrl() probes every direct link this device is asked to play and picks direct play, conversion
 * or failure (logic/playback.ts), gated by the per-device "Auto-convert when needed" setting. Also used for
 * converted file shares (see useShare).
 */
export function useConvert(opts: {
  store: RoomStore;
  player: PlayerApi;
  showError: (message: string) => void;
  /** Tells the room this device can't play the video (CMD:playbackIssue) */
  reportIssue?: (reason: string) => void;
  /** Shown when conversion kicks in, e.g. a toast */
  onConvertStart?: (reason: string, heavy: boolean) => void;
}) {
  const { store, player, showError } = opts;
  const transcoderRef = useRef<ClientTranscoder | undefined>(undefined);
  // Invalidates an in-flight probe/playback when the media changes
  const playGenRef = useRef(0);
  // The link playing directly, the load (playGenRef) it belongs to and, when it was probed, its tracks
  const directRef = useRef<{
    src: string;
    gen: number;
    probe?: ProbeResult;
  } | null>(null);
  // Parts of the video the room skips (useIntroPreload): the converter leaves them out
  const skipsRef = useRef<readonly SkipRange[]>([]);
  // This page's last audio track pick, for the next plain link (logic/audioCarry.ts)
  const lastAudioRef = useRef<AudioPref | null>(null);
  const callbacksRef = useRef(opts);
  callbacksRef.current = opts;

  return useMemo(() => {
    const setPlayback = (playback: PlaybackState | undefined) =>
      store.set({ playback });

    // Stops client-side conversion (if running) and releases its resources
    const stopConvert = () => {
      playGenRef.current += 1;
      transcoderRef.current?.stop();
      transcoderRef.current = undefined;
      const { convertProgress, audioTracks, playback } = store.get();
      if (
        convertProgress !== undefined ||
        audioTracks !== undefined ||
        playback !== undefined
      ) {
        store.set({
          convertProgress: undefined,
          audioTracks: undefined,
          audioTrackId: undefined,
          playback: undefined,
        });
      }
    };

    const isCurrent = (transcoder: ClientTranscoder) =>
      transcoderRef.current === transcoder;

    const createTranscoder = (
      source: File | string,
      video: HTMLMediaElement,
      startTime: number,
      onError: (err: Error) => void,
      audioTrackId?: number,
    ) => {
      const transcoder = new ClientTranscoder({
        source,
        video,
        startTime,
        audioTrackId,
        onProgress: (fraction) => {
          if (isCurrent(transcoder)) {
            store.set({ convertProgress: fraction });
          }
        },
        onAudioTracks: (audioTracks, audioTrackId) => {
          if (isCurrent(transcoder)) {
            store.set({ audioTracks, audioTrackId });
          }
        },
        onError,
      });
      transcoder.setSkips(skipsRef.current);
      transcoderRef.current = transcoder;
      store.set({ convertProgress: 0 });
      return transcoder;
    };

    // Volume boost / Night mode is on in a browser that stutters on laced Matroska audio (audioBoost.ts)
    const wantsRepack = () =>
      isBoostActive(store.get().audioBoost) && stuttersOnLacedAudio();

    /** A copy into fragmented MP4 is enough (video and the audio track copy as-is) and the audio is laced */
    const needsRepack = async (
      src: string,
      probe: ProbeResult,
      audioTrackId: number | undefined,
    ) => {
      if (
        !probe.transcodeSupported ||
        (probe.container !== "matroska" && probe.container !== "webm") ||
        (probe.video && !probe.video.copy)
      ) {
        return false;
      }
      const track =
        probe.audio.find((t) => t.id === audioTrackId) ?? probe.audio[0];
      if (!track?.copy) {
        return false;
      }
      const abort = new AbortController();
      const timer = window.setTimeout(() => abort.abort(), LACING_TIMEOUT_MS);
      try {
        return await hasLacedAudio(urlRangeReader(src, abort.signal));
      } finally {
        window.clearTimeout(timer);
      }
    };

    const report = (reason: string) => {
      console.warn("[playback] can't play:", reason);
      callbacksRef.current.reportIssue?.(reason);
    };

    /**
     * Plays the URL directly. If the browser then fails to decode it, report it to the room (or, when allowed,
     * fall back to converting it).
     */
    const playDirect = async (
      src: string,
      time: number,
      gen: number,
      fallback?: () => void,
      probe?: ProbeResult,
    ) => {
      directRef.current = { src, gen, probe };
      const video = player.html().getVideoEl();
      const onError = () => {
        const err = video.error;
        if (playGenRef.current !== gen || !err) {
          return;
        }
        // 3 = MEDIA_ERR_DECODE, 4 = MEDIA_ERR_SRC_NOT_SUPPORTED
        if (err.code !== 3 && err.code !== 4) {
          return;
        }
        if (fallback) {
          fallback();
          return;
        }
        const reason =
          err.code === 4
            ? "This browser can't play this video format"
            : "This browser couldn't decode the video";
        setPlayback({ mode: "fail", reason });
        report(reason);
      };
      video.addEventListener("error", onError, { once: true });
      await player.current().setSrcAndTime(src, time);
    };

    // Plays a media URL in this browser after converting it. Only affects this client: the room's media URL is
    // unchanged.
    const convertAndPlay = async (
      src: string,
      time: number,
      audioTrackId?: number,
    ) => {
      const gen = playGenRef.current;
      const video = player.html().getVideoEl();
      const transcoder = createTranscoder(
        src,
        video,
        time,
        (err) => {
          // Conversion failed while playing. Carry on without it.
          showError(
            `Conversion failed: ${err.message}. Playing without conversion.`,
          );
          stopConvert();
          const fresh = playGenRef.current;
          setPlayback({ mode: "direct" });
          playDirect(src, video.currentTime, fresh);
        },
        audioTrackId,
      );
      try {
        await transcoder.start();
      } catch (err) {
        console.error(err);
        if (isCurrent(transcoder) && playGenRef.current === gen) {
          // Typically a CORS restriction or a link that isn't a media file
          stopConvert();
          const reason =
            err instanceof Error ? err.message : "Unable to convert this video";
          showError(`${reason}. Playing without conversion.`);
          const fresh = playGenRef.current;
          setPlayback({ mode: "direct" });
          await playDirect(src, time, fresh);
        }
      }
    };

    /**
     * Entry point for direct links (REC:host): with auto-convert on, probe the real tracks first and decide how to
     * play them; with it off, play directly and only report failures.
     */
    const playUrl = async (src: string, time: number) => {
      const gen = ++playGenRef.current;
      const { convertEnabled } = store.get();
      const repack = wantsRepack();
      if (!convertEnabled && !repack) {
        setPlayback({ mode: "direct" });
        await playDirect(src, time, gen);
        return;
      }
      setPlayback({ mode: "probing" });
      let decision: PlaybackDecision;
      let canConvert = false;
      let probe: ProbeResult;
      try {
        probe = await probeMedia(src);
        canConvert = probe.transcodeSupported;
        // Read after the probe: by now REC:videoMeta for this video has arrived (it follows REC:host right away)
        const preferLanguage = preferredAudioLanguage({
          meta: store.get().videoMeta,
          last: lastAudioRef.current,
          storage: localStore(),
        });
        decision = decidePlayback(probe, {
          autoConvert: convertEnabled,
          preferLanguage,
        });
        if (
          decision.mode === "direct" &&
          repack &&
          (await needsRepack(src, probe, decision.audioTrackId))
        ) {
          const { audioTrackId } = decision;
          decision = {
            mode: "convert",
            audioTrackId,
            heavy: false,
            reason: REPACK_REASON,
          };
        }
      } catch (e) {
        // Not readable from here (no CORS, not a media file, timeout): let the <video> element try
        console.warn(
          "[playback] probe failed, playing directly:",
          e instanceof Error ? e.message : e,
        );
        if (playGenRef.current === gen) {
          setPlayback({ mode: "direct" });
          await playDirect(src, time, gen);
        }
        return;
      }
      if (playGenRef.current !== gen) {
        return;
      }
      // Never log the URL: AIOStreams playback links carry a debrid credential
      console.log(
        "[playback] decision:",
        decision.mode,
        decision.mode === "direct" ? (decision.note ?? "") : decision.reason,
      );
      if (decision.mode === "direct") {
        setPlayback({ mode: "direct", note: decision.note });
        // The browser plays only the default track; list the others so a pick can switch to the converter
        const switchable = switchableAudioTracks(probe, decision.audioTrackId);
        if (switchable.length > 0) {
          store.set({
            audioTracks: describeAudioTracks(
              switchable.map((t) => ({
                id: t.id,
                languageCode: t.language,
                name: t.name,
                codec: t.codec as AudioTrackCodec,
                numberOfChannels: t.channels,
              })),
            ),
            audioTrackId: decision.audioTrackId,
          });
        }
        // canPlayType can be optimistic; if decoding fails, convert instead
        const fallback = canConvert
          ? () => {
              const reason = "This browser couldn't decode the video";
              setPlayback({ mode: "convert", heavy: false, reason });
              callbacksRef.current.onConvertStart?.(reason, false);
              convertAndPlay(src, player.html().getVideoEl().currentTime);
            }
          : undefined;
        await playDirect(src, time, gen, fallback, probe);
      } else if (decision.mode === "convert") {
        const { heavy, reason, audioTrackId } = decision;
        setPlayback({ mode: "convert", heavy, reason });
        callbacksRef.current.onConvertStart?.(reason, heavy);
        await convertAndPlay(src, time, audioTrackId);
      } else {
        setPlayback({ mode: "fail", reason: decision.reason });
        report(decision.reason);
        // Try anyway: e.g. video without sound is better than nothing
        await player.current().setSrcAndTime(src, time);
      }
    };

    /**
     * Volume boost / Night mode was just turned on. In Firefox, a laced Matroska file playing directly would stutter
     * through Web Audio, so play it through the converter (a copy into fragmented MP4) from where it is.
     */
    const repackForBoost = async () => {
      const direct = directRef.current;
      const gen = playGenRef.current;
      if (
        !direct ||
        direct.gen !== gen ||
        store.get().playback?.mode !== "direct" ||
        !wantsRepack()
      ) {
        return;
      }
      let probe: ProbeResult;
      try {
        probe = await probeMedia(direct.src);
      } catch {
        return;
      }
      const decision = decidePlayback(probe, { autoConvert: false });
      if (
        playGenRef.current !== gen ||
        decision.mode !== "direct" ||
        !(await needsRepack(direct.src, probe, decision.audioTrackId)) ||
        playGenRef.current !== gen ||
        !wantsRepack()
      ) {
        return;
      }
      // A new load: the direct link's error handler no longer applies
      const fresh = ++playGenRef.current;
      setPlayback({ mode: "convert", heavy: false, reason: REPACK_REASON });
      callbacksRef.current.onConvertStart?.(REPACK_REASON, false);
      const video = player.html().getVideoEl();
      await convertAndPlay(
        direct.src,
        video.currentTime,
        decision.audioTrackId,
      );
      if (playGenRef.current === fresh && !store.get().roomPaused) {
        await player
          .html()
          .playVideo()
          .catch(() => {});
      }
    };

    /** Plays the directly playing link through the converter instead, on audio track `id`, from where it is */
    const switchToConvert = (src: string, id: number, probe: ProbeResult) => {
      const fresh = ++playGenRef.current;
      const video = player.html().getVideoEl();
      const heavy = Boolean(probe.video && !probe.video.copy);
      setPlayback({ mode: "convert", heavy, reason: SWITCH_TRACK_REASON });
      store.set({ audioTrackId: id });
      callbacksRef.current.onConvertStart?.(SWITCH_TRACK_REASON, heavy);
      void convertAndPlay(src, video.currentTime, id).then(async () => {
        if (playGenRef.current === fresh && !store.get().roomPaused) {
          await player
            .html()
            .playVideo()
            .catch(() => {});
        }
      });
    };

    // Switches the audio track of the file being converted (e.g. another language). Local to this device for links,
    // for a shared file it changes what everyone hears since viewers receive the converted stream. For links, the
    // language is remembered so the show's next episode starts in it (logic/audioCarry.ts).
    const setAudioTrack = async (id: number) => {
      try {
        const { audioTracks, audioTrackId, videoMeta, playback } = store.get();
        const track = audioTracks?.find((t) => t.id === id);
        const direct = directRef.current;
        if (transcoderRef.current) {
          await transcoderRef.current.selectAudioTrack(id);
        } else if (
          track &&
          id !== audioTrackId &&
          playback?.mode === "direct" &&
          direct?.probe &&
          direct.gen === playGenRef.current
        ) {
          // Playing directly: the browser can't switch tracks, so play the file through the converter on this one
          switchToConvert(direct.src, id, direct.probe);
        }
        if (
          track &&
          (playback?.mode === "convert" || playback?.mode === "direct")
        ) {
          const pref = rememberAudioLanguage({
            meta: videoMeta,
            lang: track.languageCode,
            storage: localStore(),
            now: Date.now(),
          });
          if (pref) {
            lastAudioRef.current = pref;
          }
        }
      } catch (err) {
        console.error(err);
        showError(
          err instanceof Error ? err.message : "Unable to change audio track",
        );
      }
    };

    /** The per-device "Auto-convert when needed" switch. Applies to the next video this device loads. */
    const setConvertEnabled = (convertEnabled: boolean) => {
      try {
        window.localStorage.setItem(
          AUTO_CONVERT_KEY,
          convertEnabled ? "1" : "0",
        );
      } catch {
        // Not persisted (private mode)
      }
      store.set({ convertEnabled });
    };

    const setSkips = (skips: readonly SkipRange[]) => {
      skipsRef.current = skips;
      transcoderRef.current?.setSkips(skips);
    };

    return {
      setSkips,
      stopConvert,
      isCurrent,
      createTranscoder,
      convertAndPlay,
      playUrl,
      repackForBoost,
      setAudioTrack,
      setConvertEnabled,
    };
  }, [store, player, showError]);
}

export type ConvertApi = ReturnType<typeof useConvert>;

import { MediaPlayerClass } from "dashjs";
import { youTubeVideoId } from "../../../server/utils/youtubeUrl";
import { Player } from "./Player";

export class YouTube implements Player {
  watchPartyYTPlayer: YT.Player | null;
  /** Whether we asked YouTube to show captions (the API can't tell us reliably) */
  private captionsOn = false;
  constructor(watchPartyYTPlayer: YT.Player | null) {
    this.watchPartyYTPlayer = watchPartyYTPlayer;
  }
  clearDashState = () => {};
  setDashState = (player: MediaPlayerClass) => {};

  getCurrentTime = () => {
    const player = this.watchPartyYTPlayer;
    // Seeked past the end (a SponsorBlock skip of the last part: segments often end after the real end), YouTube ends
    // but keeps reporting the position before the seek, so the end looked stale and the queue didn't advance
    const ended = window.YT?.PlayerState?.ENDED;
    if (player && ended !== undefined && player.getPlayerState?.() === ended) {
      return player.getDuration();
    }
    return player?.getCurrentTime() ?? 0;
  };

  getDuration = () => {
    return this.watchPartyYTPlayer?.getDuration() ?? 0;
  };

  isMuted = () => {
    return this.watchPartyYTPlayer?.isMuted() ?? false;
  };

  isSubtitled = (): boolean => {
    // This actually isn't accurate after subtitles have been toggled off because track doesn't update
    // try {
    //   const current = this.watchPartyYTPlayer?.getOption('captions', 'track');
    //   return Boolean(current && current.languageCode);
    // } catch (e) {
    //   console.warn(e);
    //   return false;
    // }
    return this.captionsOn;
  };

  getPlaybackRate = (): number => {
    return this.watchPartyYTPlayer?.getPlaybackRate() ?? 1;
  };

  setPlaybackRate = (rate: number) => {
    this.watchPartyYTPlayer?.setPlaybackRate(rate);
  };

  setSrcAndTime = async (src: string, time: number) => {
    // watch?v=ID, youtu.be/ID, /shorts/ID, /live/ID, /embed/ID on any YouTube host
    const videoId = youTubeVideoId(src);
    if (videoId) {
      this.watchPartyYTPlayer?.cueVideoById(videoId, time);
    }
    // this.watchPartyYTPlayer?.cuePlaylist({listType: 'playlist', list: 'OLAK5uy_mtoaOGQksRdPbwlNtQ9IiK67wir5QqyIc'});
  };

  playVideo = async () => {
    setTimeout(() => {
      console.log("play yt");
      this.watchPartyYTPlayer?.playVideo();
    }, 200);
  };

  pauseVideo = () => {
    this.watchPartyYTPlayer?.pauseVideo();
  };

  seekVideo = (time: number) => {
    // YouTube restarts a video that's seeked well past its end: end it instead (its duration is rounded up)
    const duration = this.watchPartyYTPlayer?.getDuration?.() ?? 0;
    this.watchPartyYTPlayer?.seekTo(
      duration > 0 ? Math.min(time, duration) : time,
      true,
    );
  };

  /** Play unless it's playing or loading: also for a video that's cued or never started (only PAUSED used to count) */
  shouldPlay = () => {
    const state = this.watchPartyYTPlayer?.getPlayerState();
    return (
      (state !== window.YT?.PlayerState.PLAYING &&
        state !== window.YT?.PlayerState.BUFFERING) ||
      this.getCurrentTime() === this.getDuration()
    );
  };

  setMute = (muted: boolean) => {
    if (muted) {
      this.watchPartyYTPlayer?.mute();
    } else {
      this.watchPartyYTPlayer?.unMute();
    }
  };

  setVolume = (volume: number) => {
    this.userVolume = volume;
    this.watchPartyYTPlayer?.setVolume(volume * this.duck * 100);
  };

  getVolume = (): number => {
    if (this.duck !== 1 && this.userVolume !== null) {
      return this.userVolume;
    }
    const volume = this.watchPartyYTPlayer?.getVolume();
    return (volume ?? 0) / 100;
  };

  /** Voice call ducking (see Player.setDuck) */
  private duck = 1;
  private userVolume: number | null = null;
  setDuck = (factor: number) => {
    if (!this.watchPartyYTPlayer?.setVolume) {
      return;
    }
    if (this.duck === 1 || this.userVolume === null) {
      this.userVolume = (this.watchPartyYTPlayer.getVolume?.() ?? 100) / 100;
    }
    this.duck = factor;
    // YouTube takes whole numbers
    this.watchPartyYTPlayer.setVolume(
      Math.round(this.userVolume * factor * 100),
    );
  };

  setSubtitleMode = (mode?: TextTrackMode, lang?: string) => {
    mode = mode ?? (this.captionsOn ? "hidden" : "showing");
    this.captionsOn = mode === "showing";
    // Show the available options
    // console.log(this.watchPartyYTPlayer?.getOptions('captions'));
    if (mode === "showing") {
      console.log(lang);
      //@ts-expect-error
      this.watchPartyYTPlayer?.setOption("captions", "reload", true);
      //@ts-expect-error
      this.watchPartyYTPlayer?.setOption("captions", "track", {
        languageCode: lang ?? "en",
      });
    }
    if (mode === "hidden") {
      // BUG this doesn't actually set the value of track
      // so we can't determine if subtitles are on or off
      // need to provide separate menu options
      //@ts-expect-error
      this.watchPartyYTPlayer?.setOption("captions", "track", {});
    }
  };

  getSubtitleMode = (): TextTrackMode => {
    return this.captionsOn ? "showing" : "hidden";
  };

  isReady = () => {
    return Boolean(this.watchPartyYTPlayer);
  };

  stopVideo = () => {
    this.watchPartyYTPlayer?.stopVideo();
  };

  clearState = () => {
    return;
  };

  loadSubtitles = async (src: string) => {
    return;
  };

  syncSubtitles = (sharerTime: number) => {
    return;
  };

  setSubtitleOffset = (_offset: number) => {
    // YouTube renders its own captions; there's no way to re-time them
  };

  /** Rates this video supports (the drift controller only nudges to these) */
  getAvailablePlaybackRates = (): number[] => {
    return this.watchPartyYTPlayer?.getAvailablePlaybackRates?.() ?? [1];
  };

  /** The video is loaded: cued, paused, playing or ended (not unstarted or buffering) */
  hasVideo = () => {
    const states = window.YT?.PlayerState;
    const state = this.watchPartyYTPlayer?.getPlayerState?.();
    return (
      states !== undefined &&
      (state === states.CUED ||
        state === states.PAUSED ||
        state === states.PLAYING ||
        state === states.ENDED)
    );
  };

  isBuffering = () =>
    this.watchPartyYTPlayer?.getPlayerState?.() ===
    window.YT?.PlayerState.BUFFERING;

  getTimeRanges = (): { start: number; end: number }[] => {
    return [
      {
        start: 0,
        end:
          (this.watchPartyYTPlayer?.getVideoLoadedFraction() ?? 0) *
          this.getDuration(),
      },
    ];
  };

  setLoop = (loop: boolean): void => {
    this.watchPartyYTPlayer?.setLoop(loop);
  };

  getVideoEl = (): HTMLMediaElement => {
    return document.getElementById("leftYt") as HTMLMediaElement;
  };
}

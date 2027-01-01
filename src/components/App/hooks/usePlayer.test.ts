// usePlayer on its own: play/pause/seek for the room, drift correction on REC:tsMap, fullscreen (incl. the iOS
// native fallback), what happens when a video ends, the YouTube iframe callbacks and the 1 s CMD:ts/CMD:duration loop.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  breakStorage,
  installFullscreen,
  installMatchMedia,
} from "../../../test/browserFakes";
import { mockActions } from "../../../test/renderRoom";
import { ROOM_KEYS } from "../../../test/roomKeys";

let autoplay = true;
let autoplayTests = 0;
let mobile = false;
vi.mock("../../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/utils")>()),
  testAutoplay: async () => {
    autoplayTests++;
    return autoplay;
  },
  isMobile: () => mobile,
}));

const toast = vi.fn();
vi.mock("../ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));

const { usePlayer } = await import("./usePlayer");
const { useStore } = await import("./useStore");
const { createInitialRoomState } = await import("../roomState");
const { createShareSession } = await import("./useShare");

const ME = "me";
const MEDIA = "https://cdn.example.com/movie.mp4";
const YT = "https://www.youtube.com/watch?v=abc";

const makeCmd = () => mockActions("cmd", ROOM_KEYS.cmd);

let video: HTMLVideoElement;
let time = 0;
let duration = 100;

function setup(
  opts: { connected?: boolean; state?: Record<string, unknown> } = {},
) {
  const cmd = makeCmd();
  const share = createShareSession();
  const hook = renderHook(
    ({ connected }) => {
      const [state, store] = useStore(createInitialRoomState);
      const player = usePlayer({
        store,
        cmd: cmd as any,
        clientId: ME,
        share,
        connected,
      });
      return { state, store, player };
    },
    { initialProps: { connected: opts.connected ?? false } },
  );
  act(() =>
    hook.result.current.store.set({
      roomMedia: MEDIA,
      isAutoPlayable: true,
      loading: false,
      socketConnected: true,
      ...opts.state,
    } as any),
  );
  const api = () => hook.result.current.player;
  // useRoom stores REC:tsMap before running the drift controller
  const tick = (tsMap: Record<string, number>) =>
    act(() => {
      hook.result.current.store.set({ tsMap });
      hook.result.current.player.onTsMap(tsMap);
    });
  const get = () => hook.result.current.store.get();
  const set = (patch: Record<string, unknown>) =>
    act(() => hook.result.current.store.set(patch as any));
  return { ...hook, cmd, share, api, get, set, tick };
}

beforeEach(() => {
  autoplay = true;
  mobile = false;
  time = 0;
  duration = 100;
  document.body.innerHTML = '<video id="leftVideo"></video>';
  video = document.getElementById("leftVideo") as HTMLVideoElement;
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => time,
    set: (v) => (time = v),
  });
  Object.defineProperty(video, "duration", {
    configurable: true,
    get: () => duration,
  });
  vi.spyOn(video, "play").mockResolvedValue();
  vi.spyOn(video, "pause").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("usePlayer playback", () => {
  it("picks the YouTube player for YouTube links and the <video> otherwise", () => {
    const { api, set } = setup();
    expect(api().usingNative()).toBe(true);
    expect(api().current()).toBe(api().html());
    expect(api().hasDuration()).toBe(true);
    expect(api().isWebRTCShare()).toBe(false);
    set({ roomMedia: YT });
    expect(api().usingYoutube()).toBe(true);
    expect(api().current()).toBe(api().youtube());
    set({ roomMedia: "screenshare://alex" });
    expect(api().isPauseDisabled()).toBe(true);
    expect(api().isWebRTCShare()).toBe(true);
  });

  it("localPlay unmutes when autoplay is allowed and plays", async () => {
    const { api, get } = setup();
    video.muted = true;
    await act(() => api().localPlay());
    expect(get().roomPaused).toBe(false);
    expect(video.muted).toBe(false);
    expect(video.play).toHaveBeenCalled();
  });

  it("localPlay mutes to get past the autoplay policy", async () => {
    autoplay = false;
    const { api, get } = setup({ state: { isAutoPlayable: false } });
    await act(() => api().localPlay());
    expect(get().isAutoPlayable).toBe(false);
    expect(video.muted).toBe(true);
  });

  it("localPlay doesn't try a test clip once someone used the page: it can make the browser pause the video", async () => {
    autoplay = false;
    autoplayTests = 0;
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
    try {
      const { api, get } = setup({ state: { isAutoPlayable: false } });
      await act(() => api().localPlay());
      expect(autoplayTests).toBe(0);
      expect(get().isAutoPlayable).toBe(true);
      expect(video.muted).toBe(false);
      expect(video.play).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("localPlay starts muted, with the Unmute button, when the browser refuses the sound after all", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api, get } = setup();
    (video.play as any).mockRejectedValueOnce(
      Object.assign(new Error("no"), { name: "NotAllowedError" }),
    );
    await act(() => api().localPlay());
    expect(get().isAutoPlayable).toBe(false);
    expect(video.muted).toBe(true);
    expect(video.play).toHaveBeenCalledTimes(2);
  });

  it("localPlay mutes the screen sharer (no echo)", async () => {
    const { api, share } = setup();
    share.localStream = {} as MediaStream;
    share.isFile = false;
    await act(() => api().localPlay());
    expect(video.muted).toBe(true);
  });

  it("localPlay does nothing without media and waits while probing", async () => {
    const { api, set, get } = setup();
    set({ roomMedia: "" });
    await act(() => api().localPlay());
    expect(video.play).not.toHaveBeenCalled();
    set({ roomMedia: MEDIA, playback: { mode: "probing" }, roomPaused: true });
    await act(() => api().localPlay());
    expect(get().roomPaused).toBe(false);
    expect(video.play).not.toHaveBeenCalled();
  });

  it("marks the media unplayable on NotSupportedError", async () => {
    const { api, get } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    (video.play as any).mockRejectedValueOnce(
      Object.assign(new Error("no"), { name: "NotSupportedError" }),
    );
    await act(() => api().localPlay());
    expect(get().nonPlayableMedia).toBe(true);
    expect(get().loading).toBe(false);
    // Other errors (e.g. NotAllowedError) aren't
    (video.play as any).mockRejectedValueOnce(
      Object.assign(new Error("no"), { name: "NotAllowedError" }),
    );
    act(() => api().localPause());
  });

  it("roomTogglePlay tells the room and plays or pauses", async () => {
    const { api, cmd, get, set } = setup();
    set({ roomPaused: true });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    await act(async () => api().roomTogglePlay());
    expect(cmd.play).toHaveBeenCalled();
    Object.defineProperty(video, "paused", {
      configurable: true,
      value: false,
    });
    await act(async () => api().roomTogglePlay());
    expect(cmd.pause).toHaveBeenCalled();
    expect(get().roomPaused).toBe(true);
    expect(video.pause).toHaveBeenCalled();
  });

  it("roomPlay only catches up when the room already plays; roomPause always pauses the room", async () => {
    const { api, cmd, get, set } = setup();
    set({ roomPaused: false });
    await act(async () => api().roomPlay());
    expect(cmd.play).not.toHaveBeenCalled();
    expect(video.play).toHaveBeenCalled();
    act(() => api().roomPause());
    expect(cmd.pause).toHaveBeenCalledTimes(1);
    expect(get().roomPaused).toBe(true);
    await act(async () => api().roomPlay());
    expect(cmd.play).toHaveBeenCalledTimes(1);
    // A ghost only watches
    set({ ghost: true });
    await act(async () => api().roomPlay());
    act(() => api().roomPause());
    expect(cmd.play).toHaveBeenCalledTimes(1);
    expect(cmd.pause).toHaveBeenCalledTimes(1);
  });

  it("roomTogglePlay is disabled for screen shares", () => {
    const { api, cmd, set } = setup();
    set({ roomMedia: "screenshare://alex" });
    api().roomTogglePlay();
    expect(cmd.play).not.toHaveBeenCalled();
    expect(cmd.pause).not.toHaveBeenCalled();
  });

  it("roomSeek clamps at 0 and sends the room time", () => {
    const { api, cmd } = setup();
    api().roomSeek(-5);
    expect(time).toBe(0);
    expect(cmd.seek).toHaveBeenLastCalledWith(0);
    api().roomSeek(30);
    expect(cmd.seek).toHaveBeenLastCalledWith(30);
  });

  it("roomSeekBy stays just before the end", () => {
    const { api, cmd } = setup();
    time = 95;
    api().roomSeekBy(10);
    expect(cmd.seek).toHaveBeenLastCalledWith(99.9);
    time = 20;
    api().roomSeekBy(-10);
    expect(cmd.seek).toHaveBeenLastCalledWith(10);
  });

  it("live streams send the offset from the live edge", () => {
    const { api, cmd } = setup({ state: { isLiveStream: true } });
    api().roomSeek(90);
    expect(cmd.seek).toHaveBeenLastCalledWith(-10);
    // localSeek to a live offset goes relative to the edge
    api().localSeek(-20);
    expect(time).toBe(80);
  });

  it("localSeek follows the leader", () => {
    const { api, set } = setup();
    set({ participants: [{ id: ME }, { id: "b" }], tsMap: { [ME]: 5, b: 42 } });
    expect(api().getLeaderTime()).toBe(42);
    api().localSeek();
    expect(time).toBe(42);
  });

  it("volume clamps and unmutes when raised", () => {
    const { api } = setup();
    video.muted = true;
    api().localSetVolume(2);
    expect(video.volume).toBe(1);
    expect(video.muted).toBe(false);
    api().localToggleMute();
    expect(video.muted).toBe(true);
    api().localSetVolume(0);
    expect(video.muted).toBe(true);
  });

  it("speed and loop are room commands", () => {
    const { api, cmd } = setup();
    api().roomSetPlaybackRate(1.5);
    api().roomSetPlaybackRate(2, { hold: true });
    api().roomSetLoop(true);
    expect(cmd.setPlaybackRate).toHaveBeenCalledWith(1.5, undefined);
    expect(cmd.setPlaybackRate).toHaveBeenCalledWith(2, { hold: true });
    expect(cmd.setLoop).toHaveBeenCalledWith(true);
  });

  it("uses the end of the seekable range as a live dash stream's duration", () => {
    duration = Infinity;
    const { api } = setup({ state: { isLiveStream: true } });
    Object.defineProperty(video, "seekable", {
      configurable: true,
      value: { length: 1, end: () => 300 },
    });
    expect(api().getDuration()).toBe(300);
  });
});

describe("usePlayer sync", () => {
  const playing = {
    roomPaused: false,
    participants: [{ id: ME }, { id: "b" }],
  };

  it("nudges the rate for small drift, then back to the room rate", () => {
    const { api, get, tick } = setup({ state: playing });
    tick({ [ME]: 10, b: 11 });
    expect(video.playbackRate).toBeCloseTo(1.05);
    expect(get().syncStatus).toEqual({ kind: "catching-up", behind: 1 });
    tick({ [ME]: 11, b: 11.05 });
    expect(video.playbackRate).toBe(1);
    expect(get().syncStatus).toEqual({ kind: "in-sync" });
  });

  it("seeks for large drift", () => {
    const { tick } = setup({ state: playing });
    tick({ [ME]: 10, b: 20 });
    expect(time).toBe(20);
  });

  it("stops correcting (and resets the rate) when paused or loading", () => {
    const { api, set, get, tick } = setup({ state: playing });
    tick({ [ME]: 10, b: 11 });
    expect(video.playbackRate).toBeCloseTo(1.05);
    set({ roomPaused: true });
    tick({ [ME]: 10, b: 11 });
    expect(video.playbackRate).toBe(1);
    expect(get().syncStatus.kind).toBe("in-sync");
    // Not reporting yet: inactive too
    set({ roomPaused: false });
    tick({ b: 11 });
    expect(video.playbackRate).toBe(1);
  });

  it("only uses YouTube's available rates", () => {
    const { api, set, tick } = setup({ state: playing });
    set({ roomMedia: YT });
    const yt = api().youtube();
    const setRate = vi.spyOn(yt, "setPlaybackRate");
    vi.spyOn(yt, "getPlaybackRate").mockReturnValue(1);
    vi.spyOn(yt, "getAvailablePlaybackRates").mockReturnValue([1, 1.25]);
    const seek = vi.spyOn(yt, "seekVideo");
    // No usable nudge: seeks from 1 s instead of 2 s
    tick({ [ME]: 10, b: 11.5 });
    expect(setRate).not.toHaveBeenCalled();
    expect(seek).toHaveBeenCalledWith(11.5);
  });

  it("buffering and connection show in the sync status", () => {
    // YouTube's BUFFERING state applies at once
    const { api, get, set } = setup({
      state: { roomPaused: false, roomMedia: YT },
    });
    act(() => api().setWaiting(true));
    expect(get().syncStatus).toEqual({ kind: "buffering" });
    // Same value: no change
    act(() => api().setWaiting(true));
    act(() => api().setSocketConnected(false));
    expect(get().syncStatus).toEqual({ kind: "reconnecting" });
    act(() => api().setSocketConnected(true));
    act(() => api().setWaiting(false));
    expect(get().syncStatus).toEqual({ kind: "in-sync" });
    set({ roomPlaybackRate: 1.5 });
  });

  describe("stall detection for the <video>", () => {
    let readyState = 4;
    let paused = false;
    let hidden = false;
    beforeEach(() => {
      vi.useFakeTimers();
      readyState = 4;
      paused = false;
      hidden = false;
      time = 10;
      Object.defineProperty(video, "readyState", {
        configurable: true,
        get: () => readyState,
      });
      Object.defineProperty(video, "paused", {
        configurable: true,
        get: () => paused,
      });
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => hidden,
      });
    });
    afterEach(() => {
      delete (document as { hidden?: boolean }).hidden;
    });
    /** Advances in poll steps; `move` seconds of playback per step */
    const advance = (ms: number, move = 0) => {
      for (let t = 0; t < ms; t += 250) {
        time += move;
        act(() => vi.advanceTimersByTime(250));
      }
    };

    it("a playhead that stops moving counts as buffering without any event", () => {
      const { get } = setup({ state: { roomPaused: false } });
      advance(2000, 0.25);
      expect(get().buffering).toBe(false);
      // Frozen, the browser says nothing
      advance(750);
      expect(get().buffering).toBe(true);
      expect(get().syncStatus).toEqual({ kind: "buffering" });
      // Moving again: cleared on the next sample
      advance(250, 0.25);
      expect(get().buffering).toBe(false);
    });

    it("`waiting` counts after a short delay and recovering clears it at once", () => {
      const { api, get } = setup({ state: { roomPaused: false } });
      act(() => api().setWaiting(true));
      // A hiccup: still moving and recovered in time
      advance(250, 0.25);
      act(() => api().setWaiting(false));
      advance(250, 0.25);
      expect(get().buffering).toBe(false);
      act(() => api().setWaiting(true));
      readyState = 2;
      advance(750, 0.01);
      expect(get().buffering).toBe(true);
      readyState = 4;
      act(() => api().setWaiting(false));
      expect(get().buffering).toBe(false);
    });

    it("not while paused, loading, hidden, at speed 0, at the end or for screen shares", () => {
      const { get, set } = setup({ state: { roomPaused: true } });
      advance(2000);
      expect(get().buffering).toBe(false);
      set({ roomPaused: false });
      paused = true;
      advance(2000);
      expect(get().buffering).toBe(false);
      paused = false;
      for (const patch of [
        { loading: true },
        { roomMedia: "screenshare://alex" },
      ]) {
        set(patch);
        advance(2000);
        expect(get().buffering).toBe(false);
      }
      set({ loading: false, roomMedia: MEDIA });
      hidden = true;
      advance(2000);
      expect(get().buffering).toBe(false);
      hidden = false;
      video.playbackRate = 0;
      advance(2000);
      expect(get().buffering).toBe(false);
      video.playbackRate = 1;
      time = 99.9;
      advance(2000);
      expect(get().buffering).toBe(false);
      // Otherwise a still playhead counts
      time = 50;
      advance(1000);
      expect(get().buffering).toBe(true);
    });
  });

  it("resync jumps to the leader at the room rate", () => {
    const { api } = setup({
      state: { ...playing, roomPlaybackRate: 1.5, tsMap: { [ME]: 1, b: 33 } },
    });
    video.playbackRate = 1.05;
    act(() => api().resync());
    expect(video.playbackRate).toBe(1.5);
    expect(time).toBe(33);
  });
});

describe("usePlayer when a video ends", () => {
  beforeEach(() => {
    // A real end: the player sits at the end
    time = duration;
  });

  it("restarts when looping", async () => {
    const { api } = setup({ state: { roomLoop: true } });
    time = 100;
    await act(async () => api().onVideoEnded(MEDIA));
    expect(time).toBe(0);
    expect(video.play).toHaveBeenCalled();
  });

  it("advances the playlist with the ended URL", async () => {
    const { api, cmd } = setup({
      state: { playlist: [{ url: "https://x/b.mp4" }] },
    });
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.playlistNext).toHaveBeenCalledWith(MEDIA);
  });

  it("plays the next file index", async () => {
    const url = "https://x/a?x=1&fileIndex=2";
    const { api, cmd } = setup({ state: { roomMedia: url } });
    await act(async () => api().onVideoEnded(url));
    expect(cmd.setMedia).toHaveBeenCalledWith("https://x/a?x=1&fileIndex=3");
  });

  it("tells the room an episode ended (next episode card)", async () => {
    const { api, cmd, set } = setup();
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.nextEpisode).not.toHaveBeenCalled();
    set({ videoMeta: { title: "Show" } });
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.nextEpisode).toHaveBeenCalledWith({
      action: "ended",
      url: MEDIA,
    });
    // The server compares it with its own, not with what a player calls it
    await act(async () => api().onVideoEnded(`${MEDIA}?as-the-player-says-it`));
    expect(cmd.nextEpisode).toHaveBeenLastCalledWith({
      action: "ended",
      url: MEDIA,
    });
  });

  it("ignores ends while loading and videos shorter than the intro skip", async () => {
    const { api, cmd, set, get } = setup({
      state: { loading: true, roomLoop: true },
    });
    await act(async () => api().onVideoEnded(MEDIA));
    expect(get().roomPaused).toBe(false);
    set({
      loading: false,
      roomLoop: false,
      // The skip's start, even after the server hid the notice (REC:introSkip null)
      introSkip: null,
      introSkipStart: 120,
    });
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.nextEpisode).not.toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
  });

  it("ignores a stale end once the player was moved away from the end", async () => {
    const { api, cmd } = setup({
      state: { playlist: [{ url: "https://x/b.mp4" }] },
    });
    // e.g. the join seek to 0 after an undone intro skip, with the old "ended" still queued
    time = 0.1;
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.playlistNext).not.toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
    // Someone sought back to the middle
    time = duration / 2;
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.playlistNext).not.toHaveBeenCalled();
    time = duration;
    await act(async () => api().onVideoEnded(MEDIA));
    expect(cmd.playlistNext).toHaveBeenCalledWith(MEDIA);
  });
});

describe("usePlayer fullscreen", () => {
  it("puts the player container in fullscreen and back", async () => {
    const fs = installFullscreen();
    const { api } = setup();
    const container = document.createElement("div");
    act(() => api().setContainer(container));
    expect(api().getContainer()).toBe(container);
    expect(api().isFullscreen()).toBe(false);
    await act(() => api().toggleFullscreen());
    expect(fs.request).toHaveBeenCalled();
    expect(api().isFullscreen()).toBe(true);
    await act(() => api().toggleFullscreen());
    expect(fs.exit).toHaveBeenCalled();
    expect(api().isFullscreen()).toBe(false);
  });

  it("locks phones to landscape", async () => {
    installFullscreen();
    installMatchMedia({ "(pointer: coarse)": true });
    const lock = vi.fn(async () => {});
    Object.defineProperty(screen, "orientation", {
      configurable: true,
      value: { lock, unlock: vi.fn() },
    });
    const { api } = setup();
    act(() => api().setContainer(document.createElement("div")));
    await act(() => api().toggleFullscreen());
    expect(lock).toHaveBeenCalledWith("landscape");
    await act(() => api().toggleFullscreen());
    expect((screen.orientation as any).unlock).toHaveBeenCalled();
  });

  it("uses the webkit prefixed API (old Safari)", async () => {
    mobile = true;
    const { api } = setup();
    const el = document.createElement("div") as any;
    el.requestFullscreen = undefined;
    el.webkitRequestFullscreen = vi.fn(async () => {
      (document as any).webkitFullscreenElement = el;
    });
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: undefined,
    });
    (document as any).webkitExitFullscreen = vi.fn(async () => {
      (document as any).webkitFullscreenElement = null;
    });
    act(() => api().setContainer(el));
    await act(() => api().toggleFullscreen());
    expect(el.webkitRequestFullscreen).toHaveBeenCalled();
    expect(api().isFullscreen()).toBe(true);
    await act(() => api().toggleFullscreen());
    expect((document as any).webkitExitFullscreen).toHaveBeenCalled();
    delete (document as any).webkitExitFullscreen;
    delete (document as any).webkitFullscreenElement;
  });

  it("falls back to the video's native fullscreen on iOS", async () => {
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null,
    });
    const { api, set } = setup();
    const el = document.createElement("div") as any;
    el.requestFullscreen = undefined;
    (video as any).webkitEnterFullscreen = vi.fn();
    act(() => api().setContainer(el));
    await act(() => api().toggleFullscreen());
    expect((video as any).webkitEnterFullscreen).toHaveBeenCalled();
    // Not for YouTube, and nothing to do without any API
    (video as any).webkitEnterFullscreen.mockClear();
    set({ roomMedia: YT });
    await act(() => api().toggleFullscreen());
    expect((video as any).webkitEnterFullscreen).not.toHaveBeenCalled();
  });

  it("logs a failed request instead of throwing", async () => {
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { api } = setup();
    const el = document.createElement("div") as any;
    el.requestFullscreen = vi.fn(async () => {
      throw new Error("denied");
    });
    act(() => api().setContainer(el));
    await act(() => api().toggleFullscreen());
    expect(warn).toHaveBeenCalledWith("fullscreen failed", expect.any(Error));
  });
});

describe("usePlayer time reports", () => {
  it("reports the time every second and the duration on change / every 30 s", () => {
    vi.useFakeTimers();
    const { cmd, set, rerender } = setup({ connected: false });
    vi.advanceTimersByTime(2000);
    expect(cmd.reportTime).not.toHaveBeenCalled();
    rerender({ connected: true });
    time = 12;
    vi.advanceTimersByTime(1000);
    expect(cmd.reportTime).toHaveBeenLastCalledWith(12);
    expect(cmd.reportDuration).toHaveBeenCalledTimes(1);
    expect(cmd.reportDuration).toHaveBeenLastCalledWith(100);
    vi.advanceTimersByTime(5000);
    expect(cmd.reportDuration).toHaveBeenCalledTimes(1);
    duration = 200;
    vi.advanceTimersByTime(1000);
    expect(cmd.reportDuration).toHaveBeenLastCalledWith(200);
    // Not while loading (the player is still at ~0)
    cmd.reportTime.mockClear();
    set({ loading: true });
    vi.advanceTimersByTime(3000);
    expect(cmd.reportTime).not.toHaveBeenCalled();
  });
});

describe("usePlayer YouTube iframe API", () => {
  function loadYT() {
    const ctx = setup();
    let config: any;
    const ytPlayer = {
      getVideoUrl: () => YT,
      playVideo: vi.fn(),
      pauseVideo: vi.fn(),
      getPlayerState: vi.fn(() => 1),
      getCurrentTime: () => 0,
      getDuration: () => 100,
      mute: vi.fn(),
      unMute: vi.fn(),
      isMuted: () => false,
      setPlaybackRate: vi.fn(),
      getPlaybackRate: () => 1,
      seekTo: vi.fn(),
    };
    const fakeApi = {
      Player: vi.fn(function (_id: string, c: unknown) {
        config = c;
        return ytPlayer;
      }),
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
    };
    ctx.api().loadYouTube();
    expect(document.querySelector("script")?.src).toBe(
      "https://www.youtube.com/iframe_api",
    );
    // The script loads and calls back
    (window as any).YT = fakeApi;
    (window as any).onYouTubeIframeAPIReady();
    return { ...ctx, events: () => config.events, ytPlayer, fakeApi };
  }
  afterEach(() => {
    delete (window as any).YT;
    document.querySelectorAll("script").forEach((s) => s.remove());
  });

  it("creates the player right away when the API already loaded in this page (a second room in the same tab)", () => {
    const first = loadYT();
    expect(first.fakeApi.Player).toHaveBeenCalledTimes(1);
    // The next room page: the API never calls onYouTubeIframeAPIReady again
    const second = setup();
    second.api().loadYouTube();
    expect(first.fakeApi.Player).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll("script")).toHaveLength(1);
  });

  it("waits for a script that is still loading instead of adding another", () => {
    setup().api().loadYouTube();
    setup().api().loadYouTube();
    expect(document.querySelectorAll("script")).toHaveLength(1);
    const Player = vi.fn(function () {
      return {};
    });
    (window as any).YT = { Player, PlayerState: {} };
    (window as any).onYouTubeIframeAPIReady();
    expect(Player).toHaveBeenCalledTimes(1);
  });

  it("creates the YouTube player once the API is ready and asks for the video again", () => {
    const { events, set, cmd, api, get } = loadYT();
    set({ roomMedia: YT, loading: true });
    act(() => events().onReady());
    expect(api().youtube().isReady()).toBe(true);
    expect(get().loading).toBe(false);
    expect(cmd.askHost).toHaveBeenCalled();
  });

  it("tracks buffering, cued and ended states", async () => {
    const { events, set, get, cmd } = loadYT();
    set({
      roomMedia: YT,
      loading: true,
      roomPaused: false,
      videoMeta: { title: "x" },
    });
    act(() => events().onStateChange({ data: 3, target: {} }));
    expect(get().buffering).toBe(true);
    act(() => events().onStateChange({ data: 5, target: {} }));
    expect(get().loading).toBe(false);
    expect(get().buffering).toBe(false);
    await act(async () =>
      events().onStateChange({ data: 0, target: { getVideoUrl: () => YT } }),
    );
    expect(cmd.nextEpisode).toHaveBeenCalledWith({ action: "ended", url: YT });
  });

  it("never sends YouTube's own play/pause to the room: follows the room or explains", async () => {
    const { events, set, get, cmd, ytPlayer } = loadYT();
    act(() => events().onReady());
    // The player started by itself while the room is paused: pause it again here only
    set({ roomMedia: YT, roomPaused: true });
    await act(async () => events().onStateChange({ data: 1, target: {} }));
    expect(ytPlayer.pauseVideo).toHaveBeenCalled();
    // It paused by itself (autoplay blocked, background tab) while the room plays: tell this viewer, not the room
    set({ roomPaused: false, playerNotice: null });
    await act(async () => events().onStateChange({ data: 2, target: {} }));
    expect(get().playerNotice?.text).toMatch(/Press play to catch up/);
    expect(get().roomPaused).toBe(false);
    expect(cmd.play).not.toHaveBeenCalled();
    expect(cmd.pause).not.toHaveBeenCalled();
  });

  it("starts a video that ends up cued while the room plays (a queue advance), a few times per video", async () => {
    const { events, set, ytPlayer } = loadYT();
    act(() => events().onReady());
    set({ roomMedia: YT, roomPaused: false, isAutoPlayable: true });
    // YouTube finished cueing after our playVideo: cued again while the room plays
    for (let i = 0; i < 6; i++) {
      await act(async () => events().onStateChange({ data: 5, target: {} }));
    }
    await vi.waitFor(() => expect(ytPlayer.playVideo).toHaveBeenCalledTimes(4));
    // The next video gets its own tries
    set({ roomMedia: YT + "&t=1" });
    await act(async () => events().onStateChange({ data: 5, target: {} }));
    await vi.waitFor(() => expect(ytPlayer.playVideo).toHaveBeenCalledTimes(5));
    // Never while the room is paused (a joiner waiting for a ready check)
    set({ roomMedia: YT + "&t=2", roomPaused: true });
    await act(async () => events().onStateChange({ data: 5, target: {} }));
    expect(ytPlayer.playVideo).toHaveBeenCalledTimes(5);
  });

  it("lets a ghost keep following the room", async () => {
    const { events, set, ytPlayer } = loadYT();
    act(() => events().onReady());
    set({
      roomMedia: YT,
      roomPaused: false,
      ghost: true,
      isAutoPlayable: true,
    });
    await act(async () => events().onStateChange({ data: 2, target: {} }));
    await vi.waitFor(() => expect(ytPlayer.playVideo).toHaveBeenCalled());
  });

  it("Play on a paused device in a playing room only catches up here", async () => {
    const { events, set, cmd, api, ytPlayer } = loadYT();
    act(() => events().onReady());
    ytPlayer.getPlayerState.mockReturnValue(2);
    set({ roomMedia: YT, roomPaused: false, isAutoPlayable: true });
    await act(async () => api().roomTogglePlay());
    expect(cmd.play).not.toHaveBeenCalled();
    expect(cmd.pause).not.toHaveBeenCalled();
    set({ roomPaused: true });
    await act(async () => api().roomTogglePlay());
    expect(cmd.play).toHaveBeenCalledTimes(1);
  });

  it("ignores state changes while the room isn't on YouTube", () => {
    const { events, get } = loadYT();
    act(() => events().onStateChange({ data: 3, target: {} }));
    expect(get().buffering).toBe(false);
    act(() => events().onReady());
  });
});

describe("usePlayer volume boost", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    toast.mockClear();
  });

  it("saves the setting and passes it to the player", () => {
    const r = setup();
    const boost = r.api().html().boost;
    const set = vi.spyOn(boost, "set");
    act(() => r.api().setAudioBoost({ level: 2 }));
    expect(r.get().audioBoost).toEqual({ level: 2, night: false });
    expect(localStorage.getItem("wp-volume-boost")).toBe("2");
    expect(set).toHaveBeenCalledWith({ level: 2, night: false });
    // No video loaded yet (and no Web Audio in the test DOM): waiting
    expect(r.get().audioBoostStatus).toBe("idle");
    act(() => r.api().setAudioBoost({ night: true }));
    expect(localStorage.getItem("wp-night-mode")).toBe("1");
  });

  it("re-checks the boost when the video loads or plays", () => {
    const r = setup();
    const refresh = vi.spyOn(r.api().html().boost, "refresh");
    video.dispatchEvent(new Event("loadedmetadata"));
    video.dispatchEvent(new Event("play"));
    expect(refresh).toHaveBeenCalledTimes(2);
    const other = document.createElement("audio");
    document.body.appendChild(other);
    other.dispatchEvent(new Event("play"));
    expect(refresh).toHaveBeenCalledTimes(2);
    r.unmount();
    video.dispatchEvent(new Event("play"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("reloads the page for a video the boost can't play, then explains", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    const r = setup();
    r.api().html().onBoostBlocked?.();
    expect(reload).toHaveBeenCalled();
    expect(sessionStorage.getItem("wp-boost-reload")).toBe("1");
    r.unmount();
    expect(r.api().html().onBoostBlocked).toBeNull();
    setup();
    expect(toast).toHaveBeenCalledWith(
      expect.stringContaining("Volume boost"),
      { tone: "warning" },
    );
    expect(sessionStorage.getItem("wp-boost-reload")).toBeNull();
  });

  it("turns the boost off instead of reloading in a loop", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    localStorage.setItem("wp-volume-boost", "2");
    localStorage.setItem("wp-night-mode", "1");
    const r = setup();
    r.api().html().onBoostBlocked?.();
    expect(localStorage.getItem("wp-volume-boost")).toBe("2");
    r.unmount();
    // The reloaded page hits it again within 30 s
    const again = setup();
    again.api().html().onBoostBlocked?.();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem("wp-volume-boost")).toBe("1");
    expect(localStorage.getItem("wp-night-mode")).toBe("0");
    again.unmount();
    toast.mockClear();
    const after = setup();
    expect(after.get().audioBoost).toEqual({ level: 1, night: false });
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("turned"), {
      tone: "warning",
    });
  });

  it("copes with blocked sessionStorage", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    breakStorage("blocked");
    const r = setup();
    r.api().html().onBoostBlocked?.();
    expect(reload).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

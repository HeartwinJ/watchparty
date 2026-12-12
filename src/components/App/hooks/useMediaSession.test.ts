// useMediaSession against a fake navigator.mediaSession: metadata, which handlers are registered, what they call,
// playback/position state and cleanup.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "./useStore";
import { createInitialRoomState, type RoomState } from "../roomState";
import { useMediaSession } from "./useMediaSession";
import type { Room } from "./useRoom";
import { withDisplayName } from "../logic/media";

class FakeMediaSession {
  metadata: any = null;
  playbackState: MediaSessionPlaybackState = "none";
  handlers = new Map<string, MediaSessionActionHandler>();
  positions: (MediaPositionState | undefined)[] = [];
  /** Actions this "browser" doesn't know: setActionHandler throws, like Safari/Firefox for newer ones */
  unknown = new Set<string>(["seekto"]);
  setActionHandler(action: string, handler: MediaSessionActionHandler | null) {
    if (this.unknown.has(action)) {
      throw new TypeError(`unknown action ${action}`);
    }
    if (handler) {
      this.handlers.set(action, handler);
    } else {
      this.handlers.delete(action);
    }
  }
  setPositionState(state?: MediaPositionState) {
    if (state && !(state.playbackRate! > 0)) {
      throw new TypeError("bad rate");
    }
    this.positions.push(state);
  }
}

class FakeMediaMetadata {
  constructor(init: MediaMetadataInit) {
    Object.assign(this, init);
  }
}

const URL_ = "https://cdn.example.com/movie.mp4";
let session: FakeMediaSession;
const media = { time: 30, duration: 600, rate: 1 };

function setup(patch: Partial<RoomState> = {}) {
  const player = {
    current: () => ({
      getCurrentTime: () => media.time,
      getPlaybackRate: () => media.rate,
      seekVideo: vi.fn(),
    }),
    getDuration: () => media.duration,
    hasDuration: () => true,
    isPauseDisabled: () => false,
    localPlay: vi.fn(),
    roomPlay: vi.fn(),
    roomPause: vi.fn(),
    roomSeek: vi.fn(),
    roomSeekBy: vi.fn(),
  };
  const cmd = { nextEpisode: vi.fn() };
  const playlist = { play: vi.fn() };
  const hook = renderHook(
    ({ name }) => {
      const [state, store] = useStore(createInitialRoomState);
      const room = {
        state,
        store,
        player,
        cmd,
        playlist,
        getMediaDisplayName: (u: string) => u,
      } as unknown as Room;
      useMediaSession(room, name);
      return store;
    },
    { initialProps: { name: "Brave otter" } },
  );
  const set = (p: Partial<RoomState>) =>
    act(() => hook.result.current.set(p as RoomState));
  set({ roomMedia: URL_, roomPaused: true, ...patch });
  return { ...hook, set, player, cmd, playlist };
}

beforeEach(() => {
  session = new FakeMediaSession();
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: session,
  });
  vi.stubGlobal("MediaMetadata", FakeMediaMetadata);
  media.time = 30;
  media.duration = 600;
  media.rate = 1;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (navigator as any).mediaSession;
});

const call = (
  action: string,
  details: Partial<MediaSessionActionDetails> = {},
) =>
  act(() =>
    session.handlers.get(action)!({
      action: action as MediaSessionAction,
      ...details,
    }),
  );

describe("useMediaSession", () => {
  it("shows the video and the room, without the URL", () => {
    const secret =
      "https://aio.example.com/api/v1/debrid/playback/eyFAKEBLOB/f.mkv";
    setup({
      roomMedia: withDisplayName(secret, "Example Show · S02E04"),
      videoMeta: {
        source: "aiostreams",
        type: "series",
        id: "tt1:2:4",
        imdbId: "tt1",
        season: 2,
        episode: 4,
        title: "Example Show",
        episodeTitle: "Four",
        poster: "https://images.example.com/p.jpg",
        bingeGroup: null,
      },
    });
    expect(session.metadata).toMatchObject({
      title: "Example Show",
      artist: "S02E04 · Four",
      album: "Brave otter",
      artwork: [{ src: "https://images.example.com/p.jpg" }],
    });
    expect(JSON.stringify(session.metadata)).not.toContain("aio.example.com");
  });

  it("registers the room's actions and skips ones the browser doesn't know", () => {
    const { player } = setup();
    expect([...session.handlers.keys()].sort()).toEqual([
      "pause",
      "play",
      "seekbackward",
      "seekforward",
    ]);
    call("play");
    expect(player.roomPlay).toHaveBeenCalled();
    call("pause");
    expect(player.roomPause).toHaveBeenCalled();
    call("seekbackward");
    expect(player.roomSeekBy).toHaveBeenLastCalledWith(-10);
    call("seekforward");
    expect(player.roomSeekBy).toHaveBeenLastCalledWith(10);
  });

  it("seekto seeks the room; a scrub only once it settles", () => {
    vi.useFakeTimers();
    session.unknown.clear();
    const { player } = setup();
    call("seekto", { seekTime: 42 });
    expect(player.roomSeek).toHaveBeenLastCalledWith(42);
    call("seekto", { seekTime: NaN });
    expect(player.roomSeek).toHaveBeenCalledTimes(1);
    call("seekto", { seekTime: 50, fastSeek: true });
    call("seekto", { seekTime: 60, fastSeek: true });
    expect(player.roomSeek).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(500));
    expect(player.roomSeek).toHaveBeenCalledTimes(2);
    expect(player.roomSeek).toHaveBeenLastCalledWith(60);
  });

  it("next: the queue's first item, or the offered next episode", () => {
    const { set, playlist, cmd } = setup();
    expect(session.handlers.has("nexttrack")).toBe(false);
    set({
      playlist: [{ url: "https://cdn.example.com/b.mp4" } as PlaylistVideo],
    });
    call("nexttrack");
    expect(playlist.play).toHaveBeenCalledWith(0);
    set({
      playlist: [],
      nextEpisode: { state: "offered" } as RoomState["nextEpisode"],
    });
    call("nexttrack");
    expect(cmd.nextEpisode).toHaveBeenCalledWith({ action: "playNow" });
  });

  it("a ghost gets the metadata but no actions", () => {
    setup({ ghost: true });
    expect(session.metadata).not.toBeNull();
    expect(session.handlers.size).toBe(0);
  });

  it("a screen share can't be seeked and play only resumes this device", () => {
    const { player } = setup({ roomMedia: "screenshare://abc" });
    (player as any).isPauseDisabled = () => true;
    expect(session.metadata).toMatchObject({ title: "Screen share" });
    expect([...session.handlers.keys()].sort()).toEqual(["pause", "play"]);
    call("play");
    expect(player.localPlay).toHaveBeenCalled();
    expect(player.roomPlay).not.toHaveBeenCalled();
  });

  it("keeps the playback and position state in step", () => {
    vi.useFakeTimers();
    const { set } = setup();
    expect(session.playbackState).toBe("paused");
    expect(session.positions.at(-1)).toEqual({
      duration: 600,
      position: 30,
      playbackRate: 1,
    });
    set({ roomPaused: false });
    expect(session.playbackState).toBe("playing");
    const sent = session.positions.length;
    // Playing on as the OS expects: nothing new
    media.time = 31;
    act(() => vi.advanceTimersByTime(1000));
    expect(session.positions.length).toBe(sent);
    // A jump (someone seeked)
    media.time = 300;
    act(() => vi.advanceTimersByTime(1000));
    expect(session.positions.at(-1)?.position).toBe(300);
    // Live stream: no duration, the position is cleared
    media.duration = Infinity;
    act(() => vi.advanceTimersByTime(1000));
    expect(session.positions.at(-1)).toBeUndefined();
    set({ roomMedia: "" });
    expect(session.playbackState).toBe("none");
    expect(session.metadata).toBeNull();
    expect(session.handlers.size).toBe(0);
  });

  it("clears everything when leaving the room", () => {
    const { unmount } = setup();
    unmount();
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe("none");
    expect(session.handlers.size).toBe(0);
    expect(session.positions.at(-1)).toBeUndefined();
  });

  it("does nothing without the Media Session API", () => {
    delete (navigator as any).mediaSession;
    const { unmount } = setup();
    unmount();
  });

  it("works without MediaMetadata", () => {
    vi.stubGlobal("MediaMetadata", undefined);
    setup();
    expect(session.metadata).toBeNull();
    expect(session.handlers.size).toBeGreaterThan(0);
  });
});

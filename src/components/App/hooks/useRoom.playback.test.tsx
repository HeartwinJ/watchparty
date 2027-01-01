// What plays, through the real useRoom and a browser-like <video>: loading the room's video (links, converted ones,
// HLS, DASH, YouTube), following play/pause/seek/speed, staying in sync, skipped intros and the end of a video.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoplay, fakeVideo, pickFile } from "../../../test/browserFakes";
import { sockets } from "../../../test/fakeSocket";
import {
  hostState,
  MOVIE,
  openRoom,
  openRoomPage,
} from "../../../test/roomHarness";

// Probing reads the media with mediabunny; tests decide what it finds (default: unreadable, so it plays directly)
const unreadable = async (_url: string): Promise<unknown> => {
  throw new Error("not readable in tests");
};
const probeMedia = vi.fn(unreadable);
vi.mock("../../../utils/clientTranscode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/clientTranscode")>()),
  probeMedia: (url: string) => probeMedia(url),
  // What it plays is a blob: of its own, like the real one
  ClientTranscoder: class {
    opts: { video: HTMLVideoElement };
    constructor(opts: { video: HTMLVideoElement }) {
      this.opts = opts;
    }
    setSkips() {}
    stop() {}
    async start() {
      this.opts.video.src = "blob:converted";
    }
  },
}));

const hlsPlayers: any[] = [];
vi.mock("hls.js", () => ({
  default: class {
    static Events = { LEVEL_LOADED: "hlsLevelLoaded" };
    handlers: Record<string, (e: unknown, d: unknown) => void> = {};
    loadSource = vi.fn();
    attachMedia = vi.fn((el: HTMLVideoElement) => (el.src = "blob:hls"));
    destroy = vi.fn();
    constructor() {
      hlsPlayers.push(this);
    }
    on(event: string, fn: (e: unknown, d: unknown) => void) {
      this.handlers[event] = fn;
    }
    level(live: boolean) {
      this.handlers.hlsLevelLoaded({}, { details: { live } });
    }
  },
}));
const dash = {
  handlers: {} as Record<string, () => void>,
  on: vi.fn((event: string, fn: () => void) => {
    dash.handlers[event] = fn;
  }),
  initialize: vi.fn((el: HTMLVideoElement) => (el.src = "blob:dash")),
  destroy: vi.fn(),
  isDynamic: vi.fn(() => true),
};
vi.mock("dashjs", () => ({ MediaPlayer: () => ({ create: () => dash }) }));

const NEXT = "https://media.example.com/next.mp4";
const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const LIVE = "https://media.example.com/live.m3u8";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  probeMedia.mockReset().mockImplementation(unreadable);
  hlsPlayers.length = 0;
  vi.clearAllMocks();
  (window as any).MediaSource = class {};
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (window as any).MediaSource;
});

const host = (patch: Partial<HostState>) => hostState(patch);

describe("loading the room's video", () => {
  it("shows loading, then starts where the room is", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, videoTS: 120 }));
    expect(r.state().roomMedia).toBe(MOVIE);
    expect(r.state().loading).toBe(true);
    expect(r.video.el.src).toBe(MOVIE);
    await act(async () => r.video.ready());
    expect(r.state().loading).toBe(false);
    expect(r.video.el.paused).toBe(false);
    expect(r.video.el.currentTime).toBeGreaterThanOrEqual(120);
    expect(r.video.el.currentTime).toBeLessThan(122);
  });

  it("stays paused when the room is", async () => {
    const r = await openRoom();
    await r.play({ paused: true, videoTS: 50 });
    expect(r.video.play).not.toHaveBeenCalled();
    expect(r.video.el.currentTime).toBe(50);
    expect(r.state().roomPaused).toBe(true);
  });

  it("joins the other viewers, not the room's older start", async () => {
    const r = await openRoom({ others: ["ann", "bob"] });
    await r.receive("REC:host", host({ video: MOVIE, videoTS: 10 }));
    await r.receive("REC:tsMap", { ann: 40, bob: 40 });
    await act(async () => r.video.ready());
    expect(r.video.el.currentTime).toBe(40);
  });

  it("keeps the room's speed, which the browser resets for a new source", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, playbackRate: 1.5 }));
    await act(async () => {
      // A source set after the speed was (the probe takes a while)
      r.video.el.src = MOVIE;
      r.video.ready();
    });
    expect(r.video.el.playbackRate).toBe(1.5);
  });

  it("a speed changed while it loads is the one it starts with", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, playbackRate: 1.5 }));
    await r.receive("REC:playbackRate", 2);
    await act(async () => r.video.ready());
    expect(r.video.el.playbackRate).toBe(2);
  });

  it("joining while someone holds Space, who lets go before it has loaded: the normal speed", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, playbackRate: 2 }));
    await r.receive("REC:playbackRate", 1);
    await act(async () => r.video.ready());
    expect(r.video.el.playbackRate).toBe(1);
  });

  it("joins once: buffering later doesn't jump back to where the video started", async () => {
    const r = await openRoom({ others: [] });
    await r.play({ videoTS: 10 });
    r.video.at(300);
    await act(async () => r.video.el.dispatchEvent(new Event("canplay")));
    expect(r.video.el.currentTime).toBe(300);
  });

  it("a seek that arrives while it loads wins over the stale start (an undone intro skip)", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, videoTS: 90 }));
    await r.receive("REC:introSkip", { seconds: 90 });
    await r.receive("REC:introSkip", null);
    await r.receive("REC:tsMap", {});
    await r.receive("REC:seek", 0);
    await r.receive("REC:play");
    await act(async () => r.video.ready(60));
    expect(r.video.el.currentTime).toBeLessThan(1);
  });

  it("nothing playing empties the player", async () => {
    const r = await openRoom();
    await r.play();
    await r.receive("REC:host", host({ video: "" }));
    expect(r.video.el.src).toBe("");
    expect(r.video.el.paused).toBe(true);
    expect(r.state()).toMatchObject({ roomMedia: "", loading: false });
  });

  it("the next video forgets what belonged to the last one", async () => {
    const r = await openRoom();
    await r.play();
    const segments = [
      { uuid: "s1", category: "sponsor" as const, start: 10, end: 40 },
    ];
    const episode = [{ id: "i", kind: "intro" as const, start: 60, end: 120 }];
    await r.receive("REC:introSkip", { seconds: 30 });
    await r.receive("REC:sponsorSegments", {
      video: MOVIE,
      segments,
      unskipped: [],
    });
    await r.receive("REC:sponsorSkip", segments[0]);
    await r.receive("REC:episodeSegments", {
      video: MOVIE,
      segments: episode,
      unskipped: [],
    });
    await r.receive("REC:episodeSkip", { ...episode[0], manual: false });
    expect(r.state().sponsorSegments?.segments).toEqual(segments);
    expect(r.state().sponsorSkip).toMatchObject({ uuid: "s1" });
    expect(r.state().episodeSkip).toMatchObject({ id: "i" });
    await r.receive("REC:host", host({ video: NEXT }));
    expect(r.state()).toMatchObject({
      introSkip: null,
      introSkipStart: null,
      sponsorSegments: null,
      sponsorSkip: null,
      episodeSegments: null,
      episodeSkip: null,
      nonPlayableMedia: false,
    });
  });

  it("says when this browser can't play the link", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE }));
    await act(async () => r.video.fail());
    expect(r.state()).toMatchObject({ nonPlayableMedia: true, loading: false });
  });

  it("plays without sound when the browser blocks sound", async () => {
    autoplay.allowed = false;
    const r = await openRoom();
    await r.play();
    expect(r.video.el.muted).toBe(true);
    expect(r.video.el.paused).toBe(false);
  });

  it("a page link that isn't a file goes to the player as it is", async () => {
    const r = await openRoom();
    const page = "https://www.reddit.com/r/videos/comments/abc";
    await r.receive("REC:host", host({ video: page, videoTS: 10 }));
    expect(r.video.el.src).toBe(page);
    expect(probeMedia).not.toHaveBeenCalled();
  });
});

describe("looking into a link first", () => {
  const dts = {
    container: "matroska",
    containerNative: false,
    video: {
      id: 1,
      codec: "avc",
      height: 1080,
      native: true,
      copy: true,
      decode: true,
    },
    audio: [
      {
        id: 2,
        codec: "dts",
        language: "eng",
        name: null,
        channels: 6,
        default: true,
        original: false,
        commentary: false,
        native: false,
        copy: false,
        decode: false,
      },
    ],
    transcodeSupported: true,
    encodeVideo: true,
    encodeAudio: true,
  };
  const MKV = "https://media.example.com/movie.mkv";

  it("tells the room when this browser can't play it, and still tries", async () => {
    probeMedia.mockResolvedValueOnce(dts);
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MKV, paused: true }));
    const reason = "DTS audio isn't supported in this browser";
    await waitFor(() =>
      expect(r.state().playback).toEqual({ mode: "fail", reason }),
    );
    expect(r.sent("CMD:playbackIssue")).toEqual([[{ reason }]]);
    expect(r.video.el.src).toBe(MKV);
  });

  /** A probe that answers when told to */
  function slowProbe() {
    let done!: () => void;
    probeMedia.mockImplementationOnce(
      () =>
        new Promise(
          (_, reject) => (done = () => reject(new Error("unreadable"))),
        ),
    );
    return () => act(async () => done());
  }

  it("a play pressed meanwhile starts it once there is something to play", async () => {
    const finish = slowProbe();
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, paused: true }));
    expect(r.state().playback).toEqual({ mode: "probing" });
    await r.receive("REC:play");
    expect(r.state().roomPaused).toBe(false);
    expect(r.video.play).not.toHaveBeenCalled();
    expect(r.state().nonPlayableMedia).toBe(false);
    await finish();
    await waitFor(() => expect(r.video.el.src).toBe(MOVIE));
    await act(async () => r.video.ready());
    expect(r.video.el.paused).toBe(false);
  });

  it("another video meanwhile: the late answer for the old one changes nothing", async () => {
    const finish = slowProbe();
    const r = await openRoom({ others: [] });
    await r.receive("REC:host", host({ video: MOVIE, playbackRate: 2 }));
    await r.receive("REC:host", host({ video: NEXT, paused: true }));
    expect(r.video.el.src).toBe(NEXT);
    await finish();
    expect(r.video.el.src).toBe(NEXT);
    await act(async () => r.video.ready());
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.video.el.paused).toBe(true);
  });

  it("the late answer for an old video doesn't bring back the sound of a muted later one", async () => {
    const finish = slowProbe();
    const r = await openRoom({ others: [] });
    await r.receive("REC:host", host({ video: MOVIE }));
    await r.receive("REC:host", host({ video: NEXT }));
    await act(async () => r.video.ready());
    await r.does((room) => room.player.localSetMute(true));
    await finish();
    expect(r.video.el.src).toBe(NEXT);
    expect(r.video.el.muted).toBe(true);
  });

  it("Stop video meanwhile: nothing plays, also once the answer comes, and the next video is normal", async () => {
    const finish = slowProbe();
    const r = await openRoom({ others: [] });
    await r.receive("REC:host", host({ video: MOVIE, videoTS: 90 }));
    // Someone holds Space while it loads (2x for everyone), and someone stops the video
    await r.receive("REC:playbackRate", 2);
    await r.receive("REC:host", host({ video: "" }));
    await finish();
    expect(r.video.el.src).toBe("");
    expect(r.video.el.paused).toBe(true);
    expect(r.state()).toMatchObject({ roomMedia: "", loading: false });
    await r.receive("REC:host", host({ video: NEXT, videoTS: 5 }));
    await act(async () => r.video.ready());
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.video.el.currentTime).toBeLessThan(7);
    expect(r.video.el.paused).toBe(false);
  });

  it.each([
    ["while it's looked into", false],
    ["while it loads", true],
  ])(
    "our own file started %s plays from its start, at its own speed",
    async (_when, answered) => {
      const finish = slowProbe();
      const r = await openRoom({ others: [] });
      await r.receive(
        "REC:host",
        host({ video: MOVIE, videoTS: 90, playbackRate: 2 }),
      );
      if (answered) {
        await finish();
        expect(r.video.el.src).toBe(MOVIE);
      }
      const { picked, stream } = pickFile(r.video.el);
      const sharing = r.does((room) => room.share.startFileShare());
      await act(async () => picked());
      await sharing;
      expect(r.video.el.src).toBe("blob:file");
      if (!answered) {
        await finish();
      }
      await act(async () => r.video.ready());
      expect(r.video.el.src).toBe("blob:file");
      expect(r.video.el.currentTime).toBeLessThan(2);
      expect(r.video.el.playbackRate).toBe(1);
      await r.receive("REC:host", host({ video: `fileshare://${r.me}` }));
      expect(r.video.el.src).toBe("blob:file");
      expect(r.state()).toMatchObject({ isPublishing: true, loading: false });
      // Replaced by a video for everyone: that one starts where and how the room says
      await r.receive("REC:host", host({ video: NEXT, videoTS: 30 }));
      expect(stream.tracks[0].readyState).toBe("ended");
      await r.receive("REC:playbackRate", 2);
      await act(async () => r.video.ready());
      expect(r.video.el.src).toBe(NEXT);
      expect(r.video.el.currentTime).toBeGreaterThanOrEqual(30);
      expect(r.video.el.playbackRate).toBe(2);
    },
  );

  it("someone's screen meanwhile: its picture isn't sought or sped up like the old video", async () => {
    const r = await openRoom();
    await r.receive(
      "REC:host",
      host({ video: MOVIE, videoTS: 90, playbackRate: 2 }),
    );
    await r.receive("REC:host", host({ video: "screenshare://bob" }));
    r.video.el.srcObject = new MediaStream();
    // Streams have no start position to keep
    r.video.el.currentTime = 0;
    await act(async () => r.video.ready(100));
    expect(r.video.el.currentTime).toBe(0);
    expect(r.video.el.playbackRate).toBe(1);
  });

  it("switching to YouTube meanwhile ends the look", async () => {
    const finish = slowProbe();
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE }));
    expect(r.state().playback).toEqual({ mode: "probing" });
    await r.receive("REC:host", host({ video: YT }));
    expect(r.state().playback).toBeUndefined();
    await finish();
    expect(r.state().playback).toBeUndefined();
    expect(r.video.el.src).toBe("");
  });

  it("with auto-convert off it plays directly, without looking", async () => {
    window.localStorage.setItem("wp-auto-convert", "0");
    const r = await openRoom();
    expect(r.state().convertEnabled).toBe(false);
    await r.receive("REC:host", host({ video: MKV, paused: true }));
    expect(probeMedia).not.toHaveBeenCalled();
    expect(r.state().playback).toEqual({ mode: "direct" });
    await r.does((room) => room.convert.setConvertEnabled(true));
    expect(window.localStorage.getItem("wp-auto-convert")).toBe("1");
    expect(r.state().convertEnabled).toBe(true);
  });
});

describe("live and adaptive streams", () => {
  it("HLS: starts at the room's distance from the live edge, and one player per video", async () => {
    const r = await openRoom({ others: [] });
    await r.receive("REC:host", host({ video: LIVE, videoTS: -50 }));
    await waitFor(() => expect(hlsPlayers).toHaveLength(1));
    const [hls] = hlsPlayers;
    expect(hls.loadSource).toHaveBeenCalledWith(LIVE);
    expect(hls.attachMedia).toHaveBeenCalledWith(r.video.el);
    act(() => hls.level(true));
    expect(r.state().isLiveStream).toBe(true);
    await act(async () => r.video.ready(200));
    expect(r.video.el.currentTime).toBe(150);
    await r.receive("REC:host", host({ video: LIVE + "?2" }));
    await waitFor(() => expect(hlsPlayers).toHaveLength(2));
    expect(hls.destroy).toHaveBeenCalledTimes(1);
  });

  it("without MediaSource (iPhones) the <video> plays HLS itself", async () => {
    delete (window as any).MediaSource;
    const r = await openRoom();
    await r.receive("REC:host", host({ video: LIVE }));
    expect(r.video.el.src).toBe(LIVE);
    expect(hlsPlayers).toHaveLength(0);
  });

  it("the video after a live stream isn't live, even if the stream still reports", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: LIVE }));
    await waitFor(() => expect(hlsPlayers).toHaveLength(1));
    act(() => hlsPlayers[0].level(true));
    await r.receive("REC:host", host({ video: YT }));
    expect(hlsPlayers[0].destroy).toHaveBeenCalledTimes(1);
    act(() => hlsPlayers[0].level(true));
    expect(r.state().isLiveStream).toBe(false);
  });

  it("leaving the room stops the stream, and the next room starts its own", async () => {
    const r = await openRoom();
    await r.receive("REC:host", host({ video: LIVE }));
    await waitFor(() => expect(hlsPlayers).toHaveLength(1));
    r.unmount();
    expect(hlsPlayers[0].destroy).toHaveBeenCalledTimes(1);
    const next = await openRoom({ host: { video: LIVE } });
    await waitFor(() => expect(hlsPlayers).toHaveLength(2));
    act(() => hlsPlayers[1].level(true));
    expect(next.state().isLiveStream).toBe(true);
  });

  it("a stream whose player was still loading when the video changed never starts", async () => {
    const r = await openRoom();
    await act(async () => {
      r.socket().receive("REC:host", host({ video: LIVE + "?1" }));
      r.socket().receive("REC:host", host({ video: LIVE + "?2" }));
    });
    await waitFor(() => expect(hlsPlayers.length).toBeGreaterThan(0));
    expect(hlsPlayers).toHaveLength(1);
    expect(hlsPlayers[0].loadSource).toHaveBeenCalledWith(LIVE + "?2");
  });

  it("DASH plays with dash.js, and stops with the video", async () => {
    const r = await openRoom();
    const url = "https://media.example.com/a.mpd";
    await r.receive("REC:host", host({ video: url }));
    await waitFor(() =>
      expect(dash.initialize).toHaveBeenCalledWith(r.video.el, url),
    );
    act(() => dash.handlers.streamInitialized());
    expect(r.state().isLiveStream).toBe(true);
    await r.receive("REC:host", host({ video: "" }));
    expect(dash.destroy).toHaveBeenCalledTimes(1);
    expect(r.state().isLiveStream).toBe(false);
  });

  it("YouTube keeps loading until its player is there, which asks for the video again", async () => {
    const r = await openRoom();
    await r.play();
    await r.receive("REC:host", host({ video: YT }));
    expect(r.state().loading).toBe(true);
    expect(r.video.el.paused).toBe(true);
    let events: any;
    (window as any).YT = {
      Player: function (_id: string, config: any) {
        events = config.events;
      },
      PlayerState: {},
    };
    act(() => (window as any).onYouTubeIframeAPIReady());
    await r.does(() => events.onReady());
    expect(r.sent("CMD:askHost")).toEqual([[]]);
    delete (window as any).YT;
  });
});

describe("following the room", () => {
  it("play, pause, seek, speed and loop", async () => {
    const r = await openRoom();
    await r.play({ paused: true });
    await r.receive("REC:play");
    expect(r.video.el.paused).toBe(false);
    expect(r.state().roomPaused).toBe(false);
    await r.receive("REC:pause");
    expect(r.video.el.paused).toBe(true);
    expect(r.state().roomPaused).toBe(true);
    await r.receive("REC:seek", 42);
    expect(r.video.el.currentTime).toBe(42);
    await r.receive("REC:playbackRate", 1.5);
    expect(r.video.el.playbackRate).toBe(1.5);
    expect(r.state().roomPlaybackRate).toBe(1.5);
    // 0 stands for "never set"
    await r.receive("REC:playbackRate", 0);
    expect(r.video.el.playbackRate).toBe(1.5);
    await r.receive("REC:loop", true);
    expect(r.state().roomLoop).toBe(true);
    // Following isn't echoed to the room
    const echoed = ["CMD:play", "CMD:pause", "CMD:seek", "CMD:playbackRate"];
    expect(r.socket().emitted.filter(([e]) => echoed.includes(e))).toEqual([]);
  });

  it("says who pressed it, also in fullscreen, but not for ourselves or an unknown person", async () => {
    const r = await openRoom();
    await r.play();
    await r.receive("REC:pause", { id: "bob" });
    expect(r.state().playerNotice?.text).toBe("Bob paused");
    expect(screen.getByText("Bob paused")).toBeTruthy();
    await r.receive("REC:play", MOVIE, { id: "zoe", name: "Zoe" });
    expect(r.state().playerNotice?.text).toBe("Zoe played");
    await r.receive("REC:pause", { id: "ghosty" });
    expect(r.state().playerNotice?.text).toBe("Someone paused");
    const before = r.state().playerNotice;
    await r.receive("REC:pause", { id: r.me, name: "Me" });
    await r.receive("REC:pause");
    expect(r.state().playerNotice).toBe(before);
  });

  it("catches up by playing faster, and seeks when far behind", async () => {
    const r = await openRoom();
    await r.play();
    r.video.at(10);
    await r.receive("REC:tsMap", { [r.me]: 10, bob: 11 });
    expect(r.video.el.playbackRate).toBe(1.05);
    expect(r.state().syncStatus).toEqual({ kind: "catching-up", behind: 1 });
    await r.receive("REC:tsMap", { [r.me]: 11, bob: 11 });
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.state().syncStatus).toEqual({ kind: "in-sync" });
    await r.receive("REC:tsMap", { [r.me]: 11, bob: 20 });
    expect(r.video.el.currentTime).toBe(20);
  });

  it("reports the position and duration only once it has loaded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await openRoom();
    await r.receive("REC:host", host({ video: MOVIE, paused: true }));
    await act(async () => vi.advanceTimersByTime(3000));
    expect(r.sent("CMD:ts")).toEqual([]);
    await act(async () => r.video.ready(3600));
    r.video.at(12);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(r.sent("CMD:duration")).toEqual([[3600]]);
    expect(r.sent("CMD:ts").at(-1)).toEqual([12]);
  });

  it("what I press goes to the room and plays here at once", async () => {
    const r = await openRoom();
    await r.play({ paused: true });
    r.clearSent();
    await r.does((room) => room.player.roomPlay());
    await r.does((room) => room.player.roomSeek(77));
    await r.does((room) => room.player.roomSetPlaybackRate(2));
    await r.does((room) => room.player.roomSetLoop(true));
    await r.does((room) => room.player.roomPause());
    expect(r.socket().emitted.filter(([e]) => e !== "CMD:readyState")).toEqual([
      ["CMD:play"],
      ["CMD:seek", 77],
      ["CMD:playbackRate", 2],
      ["CMD:loop", true],
      ["CMD:pause"],
    ]);
    expect(r.video.el.currentTime).toBe(77);
  });

  it("a ghost follows the room but can't change it, here or there", async () => {
    const r = await openRoom({ role: "ghost" });
    await r.play();
    r.video.at(30);
    r.clearSent();
    await r.does(({ player, cmd }) => {
      player.roomPause();
      player.roomSeek(500);
      player.roomSeekBy(10);
      player.roomSetPlaybackRate(2);
      player.roomSetLoop(true);
      cmd.setMedia("https://h/x.mp4");
      cmd.sendChat("boo");
    });
    expect(r.socket().emitted).toEqual([]);
    expect(r.video.el).toMatchObject({ paused: false, playbackRate: 1 });
    expect(r.video.el.currentTime).toBe(30);
    await r.receive("REC:pause", { id: "bob" });
    expect(r.video.el.paused).toBe(true);
  });
});

describe("the end of a video", () => {
  const queued = [
    { url: NEXT, name: "Next", channel: "", duration: 0, type: "file" },
  ];

  it("asks for the next queue item, naming the one that ended", async () => {
    const r = await openRoom();
    await r.play({}, 60);
    await r.receive("playlist", queued);
    await act(async () => r.video.end());
    await r.does((room) => room.player.onVideoEnded(MOVIE));
    expect(r.sent("CMD:playlistNext")).toEqual([[MOVIE]]);
  });

  it("a start past the end of a short video (skipped intro) isn't its end, until someone seeks", async () => {
    const r = await openRoom();
    await r.receive("playlist", queued);
    await r.receive("REC:host", host({ video: MOVIE, videoTS: 90 }));
    // The notice hides, the start stays known
    await r.receive("REC:introSkip", { seconds: 90 });
    await r.receive("REC:introSkip", null);
    await act(async () => r.video.ready(60));
    expect(r.state().introSkip).toBeNull();
    await act(async () => r.video.end());
    await r.does((room) => room.player.onVideoEnded(MOVIE));
    expect(r.sent("CMD:playlistNext")).toEqual([]);
    await r.receive("REC:seek", 0);
    await act(async () => r.video.end());
    await r.does((room) => room.player.onVideoEnded(MOVIE));
    expect(r.sent("CMD:playlistNext")).toEqual([[MOVIE]]);
  });

  describe("on the page, whatever its <video> really plays", () => {
    const FILE = "https://media.example.com/my film.mp4";
    const AC3 = "https://media.example.com/ac3.mkv";
    const DASH = "https://media.example.com/a.mpd";
    const native = () => delete (window as any).MediaSource;
    const converted = () =>
      probeMedia.mockResolvedValue({
        ...{ container: "matroska", containerNative: false, video: null },
        ...{ transcodeSupported: true, encodeVideo: true, encodeAudio: true },
        audio: [
          {
            ...{ id: 2, codec: "ac3", language: "eng", name: null },
            ...{ channels: 6, default: true, original: false },
            ...{ commentary: false, native: false, copy: false, decode: true },
          },
        ],
      });
    const ways: [string, string, string, (() => unknown)?][] = [
      ["a file", FILE, FILE],
      ["a converted file", AC3, "blob:converted", converted],
      ["HLS", LIVE, "blob:hls"],
      ["HLS on iPhones", LIVE, LIVE, native],
      ["DASH", DASH, "blob:dash"],
    ];

    async function openPage() {
      const r = await openRoomPage({
        http: { "GET /addon/subtitles/*": [] },
      });
      const video = fakeVideo(
        document.getElementById("leftVideo") as HTMLVideoElement,
      );
      return { ...r, video };
    }
    /** The room's video has loaded, and a moment of it played */
    async function watching(url: string, src: string) {
      const r = await openPage();
      await r.receive("REC:host", host({ video: url }));
      await waitFor(() => expect(r.video.el.src).toBe(src));
      await act(async () => r.video.ready(100));
      r.video.at(50);
      r.clearSent();
      return r;
    }

    it.each(ways)("%s: the queue moves on", async (_, url, src, before) => {
      before?.();
      const r = await watching(url, src);
      await r.receive("playlist", queued);
      await act(async () => r.video.end());
      expect(r.sent("CMD:playlistNext")).toEqual([[url]]);
    });

    it.each(ways)("%s: the next episode", async (_, url, src, before) => {
      before?.();
      const r = await watching(url, src);
      await r.receive("REC:videoMeta", { type: "series", id: "tt1:1:1" });
      await act(async () => r.video.end());
      expect(r.sent("CMD:nextEpisode")).toEqual([[{ action: "ended", url }]]);
    });

    it.each(ways)(
      "%s: an end that comes late, while the next video loads or plays, doesn't skip that one",
      async (_, url, src, before) => {
        before?.();
        const r = await watching(url, src);
        await r.receive("playlist", queued);
        const late = () =>
          act(async () => r.video.el.dispatchEvent(new Event("ended")));
        await r.receive("REC:host", host({ video: url + "?2" }));
        await late();
        await waitFor(() => expect(r.video.el.src).toMatch(/2$|^blob:/));
        await act(async () => r.video.ready(100));
        r.video.at(50);
        await late();
        expect(r.sent("CMD:playlistNext")).toEqual([]);
        expect(r.video.el.paused).toBe(false);
      },
    );

    it("a file I share: the queue moves on once the room shows it", async () => {
      const r = await watching(MOVIE, MOVIE);
      await r.receive("playlist", queued);
      const { picked } = pickFile(r.video.el);
      fireEvent.keyDown(document.body, { key: "/" });
      fireEvent.click(await screen.findByText("Share a file"));
      fireEvent.click(await screen.findByRole("button", { name: /^Choose/ }));
      await act(async () => picked());
      await waitFor(() =>
        expect(r.sent("CMD:joinScreenShare")).toEqual([[{ file: true }]]),
      );
      await act(async () => r.video.ready(100));
      // The film isn't over because a very short file is
      await act(async () => r.video.end());
      expect(r.sent("CMD:playlistNext")).toEqual([]);

      const mine = `fileshare://${r.me}`;
      await r.receive("REC:host", host({ video: mine }));
      await act(async () => r.video.end());
      expect(r.sent("CMD:playlistNext")).toEqual([[mine]]);
    });

    it("someone else's file: only their player gets to its end", async () => {
      const r = await openPage();
      await r.receive("playlist", queued);
      await r.receive("REC:host", host({ video: "fileshare://bob" }));
      r.video.el.srcObject = new MediaStream();
      await act(async () => r.video.ready(Infinity));
      await act(async () => r.video.end());
      expect(r.sent("CMD:playlistNext")).toEqual([]);
      expect(r.sent("CMD:nextEpisode")).toEqual([]);
    });
  });

  it("only positive intro skips are announced", async () => {
    const r = await openRoom();
    await r.receive("REC:introSkip", { seconds: 90 });
    expect(r.state().introSkip).toMatchObject({ seconds: 90 });
    await r.receive("REC:introSkip", { seconds: 0 });
    expect(r.state().introSkip).toBeNull();
  });
});

it("fullscreen changes are noticed and keep the chat at its newest line", async () => {
  const r = await openRoom();
  vi.useFakeTimers();
  const scrollToBottom = vi.fn();
  (r.room().chatRef as any).current = { scrollToBottom };
  const fullscreen = (el: Element | null) => {
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: el,
    });
    act(() => void document.dispatchEvent(new Event("fullscreenchange")));
    act(() => (document.onfullscreenchange as any)?.());
  };
  fullscreen(document.body);
  expect(r.state().fullScreen).toBe(true);
  act(() => vi.advanceTimersByTime(100));
  expect(scrollToBottom).toHaveBeenCalled();
  fullscreen(null);
  expect(r.state().fullScreen).toBe(false);
  r.unmount();
  expect(document.onfullscreenchange).toBeNull();
  expect(sockets[0].disconnected).toBe(true);
});

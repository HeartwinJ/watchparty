// useConvert: direct / convert / fail per device from the probe, the decode-error fallbacks, conversion failures,
// stale probes after a media change, audio tracks and the per-device setting. The transcoder and probe are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const probeMedia = vi.fn(async (_url: string): Promise<unknown> => {
  throw new Error("not readable");
});
const transcoders: FakeTranscoder[] = [];
class FakeTranscoder {
  /** The next transcoder's start() rejects with this */
  static nextStartError: unknown = null;
  opts: any;
  start = vi.fn(async () => {});
  stop = vi.fn();
  setSkips = vi.fn();
  selectAudioTrack = vi.fn(async (_id: number) => {});
  constructor(opts: any) {
    this.opts = opts;
    transcoders.push(this);
    const err = FakeTranscoder.nextStartError;
    if (err) {
      FakeTranscoder.nextStartError = null;
      this.start = vi.fn(async () => {
        throw err;
      });
    }
  }
}
vi.mock("../../../utils/clientTranscode", async (importActual) => ({
  describeAudioTracks: (
    await importActual<typeof import("../../../utils/clientTranscode")>()
  ).describeAudioTracks,
  ClientTranscoder: FakeTranscoder,
  probeMedia: (url: string) => probeMedia(url),
}));

const hasLacedAudio = vi.fn(async (_read: unknown) => false);
vi.mock("../../../utils/matroskaLacing", () => ({
  hasLacedAudio: (read: unknown) => hasLacedAudio(read),
  urlRangeReader: (url: string) => `reader:${url}`,
}));
const firefox = vi.fn(() => false);
vi.mock("../audioBoost", async (importActual) => ({
  ...(await importActual<typeof import("../audioBoost")>()),
  stuttersOnLacedAudio: () => firefox(),
}));

const { useConvert, getConvertStatus, REPACK_REASON, SWITCH_TRACK_REASON } =
  await import("./useConvert");
const { useStore } = await import("./useStore");
const { createInitialRoomState, AUTO_CONVERT_KEY } =
  await import("../roomState");

const SRC = "https://cdn.example.com/movie.mkv";
const ALL = { native: true, copy: true, decode: true };
const probe = (p: Record<string, unknown> = {}) => ({
  container: "mp4",
  containerNative: true,
  video: { id: 1, codec: "avc", height: 1080, ...ALL },
  audio: [
    {
      id: 2,
      codec: "aac",
      language: "eng",
      name: null,
      channels: 2,
      default: true,
      original: false,
      commentary: false,
      ...ALL,
    },
  ],
  transcodeSupported: true,
  encodeVideo: true,
  encodeAudio: true,
  ...p,
});
const ac3Only = () =>
  probe({
    containerNative: false,
    audio: [
      {
        id: 3,
        codec: "ac3",
        language: "eng",
        name: null,
        channels: 6,
        default: true,
        original: false,
        commentary: false,
        native: false,
        copy: false,
        decode: true,
      },
    ],
  });

let video: HTMLVideoElement;

function setup() {
  const setSrcAndTime = vi.fn(async (_s: string, _t: number) => {});
  const playVideo = vi.fn(async () => {});
  const player = {
    html: () => ({ getVideoEl: () => video, playVideo }),
    current: () => ({ setSrcAndTime }),
  };
  const showError = vi.fn();
  const reportIssue = vi.fn();
  const onConvertStart = vi.fn();
  const hook = renderHook(() => {
    const [state, store] = useStore(createInitialRoomState);
    const convert = useConvert({
      store,
      player: player as any,
      showError,
      reportIssue,
      onConvertStart,
    });
    return { state, store, convert };
  });
  const c = () => hook.result.current.convert;
  const get = () => hook.result.current.store.get();
  const decodeError = (code: number) => {
    Object.defineProperty(video, "error", {
      configurable: true,
      value: { code },
    });
    video.dispatchEvent(new Event("error"));
  };
  return {
    ...hook,
    c,
    get,
    setSrcAndTime,
    playVideo,
    showError,
    reportIssue,
    onConvertStart,
    decodeError,
  };
}

beforeEach(() => {
  transcoders.length = 0;
  probeMedia.mockReset();
  hasLacedAudio.mockReset();
  hasLacedAudio.mockResolvedValue(false);
  firefox.mockReturnValue(false);
  probeMedia.mockRejectedValue(new Error("not readable"));
  window.localStorage.clear();
  document.body.innerHTML = '<video id="leftVideo"></video>';
  video = document.getElementById("leftVideo") as HTMLVideoElement;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("getConvertStatus", () => {
  it("is null unless converting with progress", () => {
    expect(
      getConvertStatus({ playback: undefined, convertProgress: 0.5 }),
    ).toBeNull();
    expect(
      getConvertStatus({
        playback: { mode: "convert", heavy: true, reason: "r" },
        convertProgress: undefined,
      }),
    ).toBeNull();
  });
  it("rounds and clamps the progress", () => {
    expect(
      getConvertStatus({
        playback: { mode: "convert", heavy: true, reason: "HEVC" },
        convertProgress: 1.7,
      }),
    ).toEqual({
      label: "Converting · 100% buffered",
      progress: 1.7,
      heavy: true,
      reason: "HEVC",
    });
    expect(
      getConvertStatus({
        playback: { mode: "convert", heavy: false, reason: "" },
        convertProgress: 0.344,
      })?.label,
    ).toBe("Converting · 34% buffered");
  });
});

describe("useConvert.playUrl", () => {
  it("plays directly without probing when auto-convert is off", async () => {
    const { c, get, setSrcAndTime, reportIssue, decodeError } = setup();
    act(() => c().setConvertEnabled(false));
    expect(window.localStorage.getItem(AUTO_CONVERT_KEY)).toBe("0");
    await act(() => c().playUrl(SRC, 5));
    expect(probeMedia).not.toHaveBeenCalled();
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 5);
    expect(get().playback).toEqual({ mode: "direct" });
    // A decode error is reported to the room
    act(() => decodeError(4));
    expect(get().playback).toEqual({
      mode: "fail",
      reason: "This browser can't play this video format",
    });
    expect(reportIssue).toHaveBeenCalledWith(
      "This browser can't play this video format",
    );
  });

  it("reports decode errors (code 3) and ignores other errors", async () => {
    const { c, get, reportIssue, decodeError } = setup();
    act(() => c().setConvertEnabled(false));
    await act(() => c().playUrl(SRC, 0));
    act(() => decodeError(2));
    expect(reportIssue).not.toHaveBeenCalled();
    await act(() => c().playUrl(SRC, 0));
    act(() => decodeError(3));
    expect(get().playback).toMatchObject({
      reason: "This browser couldn't decode the video",
    });
  });

  it("plays directly when the probe can't read the file", async () => {
    const { c, get, setSrcAndTime } = setup();
    await act(() => c().playUrl(SRC, 7));
    expect(probeMedia).toHaveBeenCalledWith(SRC);
    expect(get().playback).toEqual({ mode: "direct" });
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 7);
  });

  it("plays directly when the probe says it plays, and converts if decoding then fails", async () => {
    probeMedia.mockResolvedValue(probe());
    const { c, get, setSrcAndTime, onConvertStart, decodeError } = setup();
    await act(() => c().playUrl(SRC, 3));
    expect(get().playback).toEqual({ mode: "direct", note: undefined });
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 3);
    await act(async () => decodeError(3));
    expect(get().playback).toEqual({
      mode: "convert",
      heavy: false,
      reason: "This browser couldn't decode the video",
    });
    expect(onConvertStart).toHaveBeenCalledWith(
      "This browser couldn't decode the video",
      false,
    );
    expect(transcoders).toHaveLength(1);
  });

  it("doesn't fall back to converting where conversion isn't supported", async () => {
    probeMedia.mockResolvedValue(probe({ transcodeSupported: false }));
    const { c, get, reportIssue, decodeError } = setup();
    await act(() => c().playUrl(SRC, 0));
    act(() => decodeError(3));
    expect(get().playback?.mode).toBe("fail");
    expect(reportIssue).toHaveBeenCalled();
    expect(transcoders).toHaveLength(0);
  });

  it("converts when the probe says so, reporting progress and audio tracks", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    const { c, get, onConvertStart, setSrcAndTime } = setup();
    await act(() => c().playUrl(SRC, 12));
    expect(get().playback).toMatchObject({ mode: "convert", heavy: false });
    expect(onConvertStart).toHaveBeenCalled();
    expect(setSrcAndTime).not.toHaveBeenCalled();
    const t = transcoders[0];
    expect(t.opts).toMatchObject({
      source: SRC,
      video,
      startTime: 12,
      audioTrackId: 3,
    });
    expect(get().convertProgress).toBe(0);
    act(() => t.opts.onProgress(0.4));
    expect(get().convertProgress).toBe(0.4);
    act(() => t.opts.onAudioTracks([{ id: 3 }], 3));
    expect(get().audioTracks).toEqual([{ id: 3 }]);
    expect(get().audioTrackId).toBe(3);

    // Switching tracks goes to the transcoder; failures show an error
    await act(() => c().setAudioTrack(4));
    expect(t.selectAudioTrack).toHaveBeenCalledWith(4);
  });

  it("ignores progress from a replaced transcoder", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    const { c, get } = setup();
    await act(() => c().playUrl(SRC, 0));
    const old = transcoders[0];
    act(() => c().stopConvert());
    expect(old.stop).toHaveBeenCalled();
    expect(get().playback).toBeUndefined();
    act(() => old.opts.onProgress(0.9));
    act(() => old.opts.onAudioTracks([{ id: 1 }], 1));
    expect(get().convertProgress).toBeUndefined();
    expect(get().audioTracks).toBeUndefined();
  });

  it("shows audio track errors", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    const { c, showError } = setup();
    await act(() => c().playUrl(SRC, 0));
    transcoders[0].selectAudioTrack.mockRejectedValueOnce(
      new Error("bad track"),
    );
    await act(() => c().setAudioTrack(9));
    expect(showError).toHaveBeenCalledWith("bad track");
    transcoders[0].selectAudioTrack.mockRejectedValueOnce("x");
    await act(() => c().setAudioTrack(9));
    expect(showError).toHaveBeenLastCalledWith("Unable to change audio track");
  });

  it("plays without conversion when the converter can't start", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    FakeTranscoder.nextStartError = new Error("CORS blocked");
    const { c, get, setSrcAndTime, showError } = setup();
    await act(() => c().playUrl(SRC, 8));
    expect(showError).toHaveBeenCalledWith(
      "CORS blocked. Playing without conversion.",
    );
    expect(get().playback).toEqual({ mode: "direct" });
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 8);
  });

  it("uses a generic message when the converter fails with a non-Error", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    FakeTranscoder.nextStartError = "weird";
    const { c, showError } = setup();
    await act(() => c().playUrl(SRC, 0));
    expect(showError).toHaveBeenCalledWith(
      "Unable to convert this video. Playing without conversion.",
    );
  });

  it("carries on directly when conversion fails while playing", async () => {
    probeMedia.mockResolvedValue(ac3Only());
    const { c, get, setSrcAndTime, showError } = setup();
    await act(() => c().playUrl(SRC, 0));
    video.currentTime = 33;
    await act(async () =>
      transcoders[0].opts.onError(new Error("decoder died")),
    );
    expect(showError).toHaveBeenCalledWith(
      "Conversion failed: decoder died. Playing without conversion.",
    );
    expect(get().playback).toEqual({ mode: "direct" });
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 33);
  });

  it("fails (and still tries) when the file can't be played or converted", async () => {
    probeMedia.mockResolvedValue(probe({ video: null, audio: [] }));
    const { c, get, reportIssue, setSrcAndTime } = setup();
    await act(() => c().playUrl(SRC, 1));
    expect(get().playback).toEqual({
      mode: "fail",
      reason: "No playable video or audio in this file",
    });
    expect(reportIssue).toHaveBeenCalledWith(
      "No playable video or audio in this file",
    );
    expect(setSrcAndTime).toHaveBeenCalledWith(SRC, 1);
  });

  it("drops a probe result when the media changed meanwhile", async () => {
    let resolve!: (v: unknown) => void;
    probeMedia.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const { c, setSrcAndTime } = setup();
    const first = c().playUrl("https://cdn.example.com/old.mkv", 0);
    act(() => c().stopConvert());
    resolve(ac3Only());
    await act(() => first);
    expect(transcoders).toHaveLength(0);
    expect(setSrcAndTime).not.toHaveBeenCalled();
  });

  it("drops a failed probe when the media changed meanwhile", async () => {
    let reject!: (e: unknown) => void;
    probeMedia.mockImplementationOnce(
      () => new Promise((_r, j) => (reject = j)),
    );
    const { c, setSrcAndTime } = setup();
    const first = c().playUrl("https://cdn.example.com/old.mkv", 0);
    act(() => c().stopConvert());
    reject("nope");
    await act(() => first);
    expect(setSrcAndTime).not.toHaveBeenCalled();
  });

  it("ignores decode errors from a previous video", async () => {
    const { c, get, reportIssue, decodeError } = setup();
    act(() => c().setConvertEnabled(false));
    await act(() => c().playUrl(SRC, 0));
    act(() => c().stopConvert());
    act(() => decodeError(4));
    expect(reportIssue).not.toHaveBeenCalled();
    expect(get().playback).toBeUndefined();
  });

  it("keeps working when localStorage throws", () => {
    const { c, get } = setup();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("private mode");
    });
    act(() => c().setConvertEnabled(true));
    expect(get().convertEnabled).toBe(true);
  });
});

describe("remembering the audio language for the next episode", () => {
  const track = (id: number, language: string, d = false) => ({
    id,
    codec: "aac",
    language,
    name: null,
    channels: 2,
    default: d,
    original: false,
    commentary: false,
    ...ALL,
  });
  // Russian is the default; the browser can't open the container, so it converts
  const twoLangs = (ids = [2, 3]) =>
    probe({
      containerNative: false,
      audio: [track(ids[0], "rus", true), track(ids[1], "chi")],
    });
  const ep = (n: number, show = "tt9"): VideoMeta => ({
    source: "aiostreams",
    type: "series",
    id: `${show}:1:${n}`,
    imdbId: show,
    season: 1,
    episode: n,
    title: "Show",
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  });
  const pickChinese = async (
    h: ReturnType<typeof setup>,
    meta: VideoMeta | null,
  ) => {
    act(() => h.result.current.store.set({ videoMeta: meta }));
    await act(() => h.c().playUrl(SRC, 0));
    const t = transcoders.at(-1)!;
    expect(t.opts.audioTrackId).toBe(2);
    act(() =>
      t.opts.onAudioTracks(
        [
          { id: 2, label: "Russian", languageCode: "rus" },
          { id: 3, label: "Chinese", languageCode: "chi" },
        ],
        2,
      ),
    );
    await act(() => h.c().setAudioTrack(3));
  };

  it("starts the show's next episode in the picked language, also after a reload", async () => {
    probeMedia.mockResolvedValue(twoLangs());
    const h = setup();
    await pickChinese(h, ep(1));
    expect(JSON.parse(window.localStorage.getItem("wp-audio-lang")!)).toEqual({
      tt9: { lang: "zho", at: expect.any(Number) },
    });

    probeMedia.mockResolvedValue(twoLangs([7, 8]));
    act(() => h.result.current.store.set({ videoMeta: ep(2) }));
    await act(() => h.c().playUrl(SRC, 0));
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(8);

    // A new page (another room, tomorrow) still knows it
    h.unmount();
    const fresh = setup();
    act(() => fresh.result.current.store.set({ videoMeta: ep(3) }));
    await act(() => fresh.c().playUrl(SRC, 0));
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(8);

    // Another show keeps the file's default
    act(() => fresh.result.current.store.set({ videoMeta: ep(1, "tt1") }));
    await act(() => fresh.c().playUrl(SRC, 0));
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(7);
  });

  it("converts a file that would play directly when its default isn't the picked language", async () => {
    probeMedia.mockResolvedValue(twoLangs());
    const h = setup();
    await pickChinese(h, ep(1));
    probeMedia.mockResolvedValue(
      probe({ audio: [track(5, "rus", true), track(6, "zho")] }),
    );
    act(() => h.result.current.store.set({ videoMeta: ep(2) }));
    await act(() => h.c().playUrl(SRC, 0));
    expect(h.get().playback).toMatchObject({
      mode: "convert",
      reason: "The default audio track isn't the language you picked",
    });
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(6);
  });

  it("carries plain links only within the page, and never movies", async () => {
    probeMedia.mockResolvedValue(twoLangs());
    const h = setup();
    await pickChinese(h, null);
    expect(window.localStorage.getItem("wp-audio-lang")).toBeNull();
    await act(() => h.c().playUrl(SRC, 0));
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(3);

    const movie = { ...ep(1), type: "movie", id: "tt5" } as VideoMeta;
    await pickChinese(h, movie);
    expect(window.localStorage.getItem("wp-audio-lang")).toBeNull();
    // The plain link choice from before still stands
    act(() => h.result.current.store.set({ videoMeta: null }));
    await act(() => h.c().playUrl(SRC, 0));
    expect(transcoders.at(-1)!.opts.audioTrackId).toBe(3);
  });

  it("doesn't remember a pick on a file share", async () => {
    const h = setup();
    act(() => {
      h.c().createTranscoder(new File([], "a.mkv"), video, 0, () => {});
    });
    const t = transcoders[0];
    act(() => t.opts.onAudioTracks([{ id: 1, languageCode: "chi" }], 1));
    await act(() => h.c().setAudioTrack(1));
    expect(window.localStorage.getItem("wp-audio-lang")).toBeNull();
  });
});

describe("switching audio tracks while playing directly", () => {
  const track = (id: number, language: string, d = false) => ({
    id,
    codec: "aac",
    language,
    name: null,
    channels: 2,
    default: d,
    original: false,
    commentary: false,
    ...ALL,
  });
  const engHin = (p: Record<string, unknown> = {}) =>
    probe({ audio: [track(2, "eng", true), track(3, "hin")], ...p });
  const show: VideoMeta = {
    source: "aiostreams",
    type: "series",
    id: "tt7:1:1",
    imdbId: "tt7",
    season: 1,
    episode: 1,
    title: "Show",
    episodeTitle: null,
    poster: null,
    bingeGroup: null,
  };

  it("lists the file's tracks and converts on the picked one", async () => {
    probeMedia.mockResolvedValue(engHin());
    const h = setup();
    act(() => h.result.current.store.set({ videoMeta: show }));
    await act(() => h.c().playUrl(SRC, 0));
    expect(h.get().playback).toEqual({ mode: "direct" });
    expect(h.get().audioTracks?.map((t) => [t.id, t.label])).toEqual([
      [2, "English · AAC Stereo"],
      [3, "Hindi · AAC Stereo"],
    ]);
    expect(h.get().audioTrackId).toBe(2);

    // The one already playing changes nothing
    await act(() => h.c().setAudioTrack(2));
    expect(transcoders).toHaveLength(0);

    video.currentTime = 42;
    await act(() => h.c().setAudioTrack(3));
    expect(h.get().playback).toEqual({
      mode: "convert",
      heavy: false,
      reason: SWITCH_TRACK_REASON,
    });
    expect(h.onConvertStart).toHaveBeenCalledWith(SWITCH_TRACK_REASON, false);
    expect(transcoders[0].opts).toMatchObject({
      source: SRC,
      startTime: 42,
      audioTrackId: 3,
    });
    expect(h.playVideo).toHaveBeenCalled();
    // Remembered for the show's next episode
    expect(JSON.parse(window.localStorage.getItem("wp-audio-lang")!)).toEqual({
      tt7: { lang: "hin", at: expect.any(Number) },
    });
    // Further picks go to the converter
    await act(() => h.c().setAudioTrack(2));
    expect(transcoders).toHaveLength(1);
    expect(transcoders[0].selectAudioTrack).toHaveBeenCalledWith(2);
  });

  it("stays paused when the room is paused", async () => {
    probeMedia.mockResolvedValue(engHin());
    const h = setup();
    act(() => h.result.current.store.set({ roomPaused: true }));
    await act(() => h.c().playUrl(SRC, 0));
    await act(() => h.c().setAudioTrack(3));
    expect(transcoders).toHaveLength(1);
    expect(h.playVideo).not.toHaveBeenCalled();
  });

  it("lists nothing when there's nothing to switch to", async () => {
    probeMedia.mockResolvedValue(engHin({ transcodeSupported: false }));
    const h = setup();
    await act(() => h.c().playUrl(SRC, 0));
    expect(h.get().playback).toEqual({ mode: "direct" });
    expect(h.get().audioTracks).toBeUndefined();
  });

  it("ignores a pick from a link that's no longer playing", async () => {
    probeMedia.mockResolvedValue(engHin());
    const h = setup();
    await act(() => h.c().playUrl(SRC, 0));
    const { audioTracks } = h.get();
    act(() => h.c().stopConvert());
    act(() =>
      h.result.current.store.set({ audioTracks, playback: { mode: "direct" } }),
    );
    await act(() => h.c().setAudioTrack(3));
    expect(transcoders).toHaveLength(0);
  });
});

describe("re-packing laced Matroska for Volume boost in Firefox", () => {
  const mkv = (p: Record<string, unknown> = {}) =>
    probe({ container: "matroska", ...p });
  const boostOn = (store: { set: (p: any) => void }) =>
    act(() => store.set({ audioBoost: { level: 2, night: false } }));

  it("converts (a copy) instead of playing directly when the boost is on and the audio is laced", async () => {
    const r = setup();
    firefox.mockReturnValue(true);
    hasLacedAudio.mockResolvedValue(true);
    probeMedia.mockResolvedValue(mkv());
    boostOn(r.result.current.store);
    await act(() => r.c().playUrl(SRC, 4));
    expect(hasLacedAudio).toHaveBeenCalledWith(`reader:${SRC}`);
    expect(r.get().playback).toEqual({
      mode: "convert",
      heavy: false,
      reason: REPACK_REASON,
    });
    expect(r.onConvertStart).toHaveBeenCalledWith(REPACK_REASON, false);
    expect(transcoders[0].opts).toMatchObject({
      source: SRC,
      startTime: 4,
      audioTrackId: 2,
    });
    expect(r.setSrcAndTime).not.toHaveBeenCalled();
  });

  it("probes for it even with auto-convert off", async () => {
    const r = setup();
    act(() => r.c().setConvertEnabled(false));
    firefox.mockReturnValue(true);
    hasLacedAudio.mockResolvedValue(true);
    probeMedia.mockResolvedValue(mkv());
    boostOn(r.result.current.store);
    await act(() => r.c().playUrl(SRC, 0));
    expect(r.get().playback).toMatchObject({ reason: REPACK_REASON });
  });

  it("plays directly otherwise", async () => {
    const cases: {
      ff: boolean;
      boost: boolean;
      laced: boolean;
      p: ReturnType<typeof probe>;
    }[] = [
      { ff: false, boost: true, laced: true, p: mkv() }, // not Firefox
      { ff: true, boost: false, laced: true, p: mkv() }, // boost off
      { ff: true, boost: true, laced: false, p: mkv() }, // not laced
      { ff: true, boost: true, laced: true, p: probe() }, // MP4
      {
        ff: true,
        boost: true,
        laced: true,
        p: mkv({ transcodeSupported: false }),
      },
      {
        ff: true,
        boost: true,
        laced: true,
        p: mkv({
          video: {
            id: 1,
            codec: "avc",
            height: 1080,
            native: true,
            copy: false,
            decode: true,
          },
        }),
      },
      {
        ff: true,
        boost: true,
        laced: true,
        p: mkv({ audio: [{ ...ac3Only().audio[0], native: true }] }),
      },
      { ff: true, boost: true, laced: true, p: mkv({ audio: [] }) },
    ];
    for (const { ff, boost, laced, p } of cases) {
      const r = setup();
      firefox.mockReturnValue(ff);
      hasLacedAudio.mockResolvedValue(laced);
      probeMedia.mockResolvedValue(p);
      if (boost) {
        boostOn(r.result.current.store);
      }
      await act(() => r.c().playUrl(SRC, 0));
      expect(r.get().playback?.mode).toBe("direct");
      expect(transcoders).toHaveLength(0);
      r.unmount();
    }
  });

  it("re-packs the direct video from where it is when the boost is turned on", async () => {
    const r = setup();
    probeMedia.mockResolvedValue(mkv());
    await act(() => r.c().playUrl(SRC, 0));
    expect(r.get().playback?.mode).toBe("direct");
    // Nothing to do while it's off, or outside Firefox
    await act(() => r.c().repackForBoost());
    firefox.mockReturnValue(true);
    await act(() => r.c().repackForBoost());
    expect(transcoders).toHaveLength(0);

    boostOn(r.result.current.store);
    hasLacedAudio.mockResolvedValue(true);
    video.currentTime = 42;
    act(() => r.result.current.store.set({ roomPaused: false }));
    await act(() => r.c().repackForBoost());
    expect(r.get().playback).toEqual({
      mode: "convert",
      heavy: false,
      reason: REPACK_REASON,
    });
    expect(transcoders[0].opts).toMatchObject({ source: SRC, startTime: 42 });
    expect(r.playVideo).toHaveBeenCalled();
    // Already converting: nothing more
    await act(() => r.c().repackForBoost());
    expect(transcoders).toHaveLength(1);
  });

  it("stays paused, and gives up quietly when the file can't be read or isn't laced", async () => {
    const r = setup();
    firefox.mockReturnValue(true);
    probeMedia.mockResolvedValue(mkv());
    await act(() => r.c().playUrl(SRC, 0));
    boostOn(r.result.current.store);

    probeMedia.mockRejectedValueOnce(new Error("gone"));
    await act(() => r.c().repackForBoost());
    await act(() => r.c().repackForBoost()); // not laced
    expect(transcoders).toHaveLength(0);

    hasLacedAudio.mockResolvedValue(true);
    act(() => r.result.current.store.set({ roomPaused: true }));
    await act(() => r.c().repackForBoost());
    expect(transcoders).toHaveLength(1);
    expect(r.playVideo).not.toHaveBeenCalled();
  });

  it("drops the re-pack when the video changes meanwhile", async () => {
    const r = setup();
    firefox.mockReturnValue(true);
    probeMedia.mockResolvedValue(mkv());
    await act(() => r.c().playUrl(SRC, 0));
    boostOn(r.result.current.store);
    hasLacedAudio.mockResolvedValue(true);
    let release!: () => void;
    hasLacedAudio.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => resolve(true);
        }),
    );
    const pending = r.c().repackForBoost();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => r.c().stopConvert());
    await act(async () => {
      release();
      await pending;
    });
    expect(transcoders).toHaveLength(0);
  });

  it("does nothing before any direct video", async () => {
    const r = setup();
    firefox.mockReturnValue(true);
    boostOn(r.result.current.store);
    await act(() => r.c().repackForBoost());
    expect(probeMedia).not.toHaveBeenCalled();
  });
});

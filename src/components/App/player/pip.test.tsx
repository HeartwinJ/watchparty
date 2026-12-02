// Picture-in-picture with subtitles in the player: Document PiP (a faked documentPictureInPicture whose window is a
// second document) moves the <video> and the cue overlay into the window and back, and the native PiP switches the
// subtitle track to the browser's own rendering while it lasts.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerArea } from "./PlayerArea";
import {
  renderWithPlayerRoom,
  type RenderPlayerOptions,
} from "../../../test/playerRoom";

const MEDIA = "https://example.com/movie.mp4";

type FakePipWindow = Window & { close: ReturnType<typeof vi.fn> };

/** A PiP window: its own document; close() fires pagehide like the browser does */
function fakePipWindow(): FakePipWindow {
  const doc = document.implementation.createHTMLDocument("pip");
  // testing-library builds events from the node's window; the page's will do
  Object.defineProperty(doc, "defaultView", { value: window });
  const win = new EventTarget() as FakePipWindow;
  Object.assign(win, {
    document: doc,
    close: vi.fn(() => win.dispatchEvent(new Event("pagehide"))),
  });
  return win;
}

let pipWin: FakePipWindow;
let requestWindow: ReturnType<typeof vi.fn>;

function installDocumentPip() {
  pipWin = fakePipWindow();
  requestWindow = vi.fn(async () => pipWin);
  vi.stubGlobal("documentPictureInPicture", { requestWindow });
}

function setup(opts: RenderPlayerOptions = {}) {
  return renderWithPlayerRoom((room) => <PlayerArea room={room} />, {
    ...opts,
    state: { roomMedia: MEDIA, ...opts.state },
  });
}

const mainVideo = () => document.getElementById("leftVideo");
const pipVideo = () => pipWin.document.getElementById("leftVideo");
const pip = () => within(pipWin.document.body as HTMLElement);
const playerEl = () =>
  document.querySelector("[data-fullscreen]") as HTMLElement;
const mainCues = () => playerEl().querySelector('[aria-live="off"]');

async function openPip() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Picture in picture" }));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 1280,
    bottom: 720,
    width: 1280,
    height: 720,
    toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head
    .querySelectorAll("[data-test-style]")
    .forEach((n) => n.remove());
});

describe("Document Picture-in-Picture", () => {
  it("moves the video and the subtitles into the window, and back on Back to tab", async () => {
    installDocumentPip();
    const style = document.createElement("style");
    style.setAttribute("data-test-style", "");
    style.textContent = ".wp-test-rule { color: red; }";
    document.head.append(style);
    const r = setup();
    const video = mainVideo()!;
    const home = video.parentElement!;
    const before = Array.from(home.children).indexOf(video);
    const btn = screen.getByRole("button", { name: "Picture in picture" });
    expect(btn.getAttribute("aria-pressed")).toBe("false");

    await openPip();
    expect(requestWindow).toHaveBeenCalledWith({ width: 480, height: 270 });
    // The same element, now in the window, with our cue overlay; the page shows a placeholder
    expect(pipVideo()).toBe(video);
    expect(mainVideo()).toBeNull();
    expect(pipWin.document.querySelector('[aria-live="off"]')).toBeTruthy();
    expect(mainCues()).toBeNull();
    expect(screen.getByText("Playing in picture-in-picture")).toBeTruthy();
    expect(pipWin.document.head.textContent).toContain(".wp-test-rule");
    expect(btn.getAttribute("aria-pressed")).toBe("true");

    // Controls in the window act for the room
    fireEvent.click(pip().getByRole("button", { name: "Pause" }));
    expect(r.player.roomTogglePlay).toHaveBeenCalledTimes(1);
    fireEvent.click(pip().getByRole("button", { name: "Forward 10 seconds" }));
    expect(r.player.roomSeekBy).toHaveBeenLastCalledWith(10);
    fireEvent.click(pip().getByRole("button", { name: "Back 10 seconds" }));
    expect(r.player.roomSeekBy).toHaveBeenLastCalledWith(-10);
    expect(
      pip().getByRole("status", { name: "Playback sync: In sync" }),
    ).toBeTruthy();
    // Keys pressed in the window reach the page's shortcuts
    act(() => {
      pipWin.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", cancelable: true }),
      );
    });
    expect(r.player.roomTogglePlay).toHaveBeenCalledTimes(2);

    await act(async () => {
      fireEvent.click(pip().getByRole("button", { name: "Back to tab" }));
    });
    expect(pipWin.close).toHaveBeenCalled();
    expect(mainVideo()).toBe(video);
    expect(Array.from(home.children).indexOf(video)).toBe(before);
    expect(pipVideo()).toBeNull();
    expect(pipWin.document.body.childNodes).toHaveLength(0);
    expect(mainCues()).toBeTruthy();
    expect(screen.queryByText("Playing in picture-in-picture")).toBeNull();
    // Keys in the closed window are no longer forwarded
    pipWin.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
    expect(r.player.roomTogglePlay).toHaveBeenCalledTimes(2);
  });

  it("the window's own close, the page's Back to tab and the button all bring it back", async () => {
    installDocumentPip();
    setup();
    await openPip();
    act(() => {
      pipWin.dispatchEvent(new Event("pagehide"));
    });
    expect(mainVideo()).toBeTruthy();

    installDocumentPip();
    await openPip();
    expect(pipVideo()).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Back to tab" }));
    });
    expect(mainVideo()).toBeTruthy();

    installDocumentPip();
    await openPip();
    await openPip();
    expect(mainVideo()).toBeTruthy();
    expect(requestWindow).toHaveBeenCalledTimes(1);
  });

  it("leaves fullscreen first, and closes when the page goes fullscreen", async () => {
    installDocumentPip();
    const r = setup({ media: { fullscreen: true } });
    await openPip();
    expect(r.player.toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(requestWindow).toHaveBeenCalled();
    expect(pipVideo()).toBeTruthy();
    await act(async () => {
      r.player.toggleFullscreen();
    });
    expect(pipWin.close).toHaveBeenCalled();
    expect(mainVideo()).toBeTruthy();
  });

  it("closes when the video stops or YouTube takes over", async () => {
    installDocumentPip();
    const r = setup();
    await openPip();
    r.setState({ roomMedia: "" });
    expect(pipWin.close).toHaveBeenCalled();
    expect(mainVideo()).toBeTruthy();

    installDocumentPip();
    r.setState({ roomMedia: MEDIA });
    await openPip();
    r.media.youtube = true;
    r.media.native = false;
    r.setState({ roomMedia: "https://www.youtube.com/watch?v=abc" });
    expect(pipWin.close).toHaveBeenCalled();
    expect(mainVideo()).toBeTruthy();
  });

  it("closes and puts the video back when the player goes away", async () => {
    installDocumentPip();
    setup();
    await openPip();
    const video = pipVideo()!;
    cleanup();
    expect(pipWin.close).toHaveBeenCalled();
    expect(video.ownerDocument).toBe(document);
  });

  it("a second click while the window is opening is ignored", async () => {
    installDocumentPip();
    let resolve: (w: Window) => void = () => {};
    requestWindow.mockImplementation(
      () => new Promise<Window>((r) => (resolve = r)),
    );
    setup();
    const btn = screen.getByRole("button", { name: "Picture in picture" });
    await act(async () => {
      fireEvent.click(btn);
      fireEvent.click(btn);
    });
    await act(async () => resolve(pipWin));
    expect(requestWindow).toHaveBeenCalledTimes(1);
    expect(pipVideo()).toBeTruthy();
  });

  it("a refused window is only logged; the video stays", async () => {
    vi.stubGlobal("documentPictureInPicture", {
      requestWindow: vi.fn(async () => {
        throw new DOMException("no activation", "NotAllowedError");
      }),
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setup();
    await openPip();
    expect(warn).toHaveBeenCalled();
    expect(mainVideo()).toBeTruthy();
    expect(screen.queryByText("Playing in picture-in-picture")).toBeNull();
  });

  it("the volume boost still sees the video's media events in the window", async () => {
    installDocumentPip();
    const r = setup();
    await openPip();
    const boost = (r.player.html() as any).boost.refresh;
    boost.mockClear();
    pipVideo()!.dispatchEvent(new Event("play"));
    expect(boost).toHaveBeenCalledTimes(1);
  });

  it("subtitle list in the window: pick a track or turn them off", async () => {
    installDocumentPip();
    const r = setup({
      media: {
        tracks: [
          { index: 0, label: "English", language: "en", fromRoom: true },
          { index: 1, label: "Deutsch", language: "de", fromRoom: false },
        ],
        selectedTrack: 0,
      },
    });
    await openPip();
    const cc = pip().getByRole("button", { name: "Subtitles" });
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(cc);
    expect(cc.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(pip().getByRole("menuitemradio", { name: /Deutsch/ }));
    expect(r.player.html().selectSubtitleTrack).toHaveBeenLastCalledWith(1);
    expect(r.subsync.evaluate).toHaveBeenCalled();
    expect(pip().queryByRole("dialog", { name: "Subtitles" })).toBeNull();

    fireEvent.click(cc);
    fireEvent.click(pip().getByRole("menuitemradio", { name: "Off" }));
    expect(r.player.html().selectSubtitleTrack).toHaveBeenLastCalledWith(-1);

    // Esc and a click on the video close the list (the click doesn't pause)
    fireEvent.click(cc);
    fireEvent.keyDown(pip().getByRole("dialog", { name: "Subtitles" }), {
      key: "Escape",
    });
    expect(pip().queryByRole("dialog", { name: "Subtitles" })).toBeNull();
    fireEvent.click(cc);
    const gestures = pipWin.document.querySelector(
      '[aria-hidden="true"]',
    ) as HTMLElement;
    fireEvent.click(gestures);
    expect(pip().queryByRole("dialog", { name: "Subtitles" })).toBeNull();
    expect(r.player.roomTogglePlay).not.toHaveBeenCalled();
    fireEvent.click(gestures);
    expect(r.player.roomTogglePlay).toHaveBeenCalledTimes(1);
  });

  it("controls hide after a while without the pointer, unless paused", async () => {
    installDocumentPip();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = setup();
    await openPip();
    const root = pipWin.document.body.firstElementChild as HTMLElement;
    expect(root.getAttribute("data-idle")).toBe("false");
    fireEvent.pointerMove(root);
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(root.getAttribute("data-idle")).toBe("true");
    fireEvent.pointerMove(root);
    expect(root.getAttribute("data-idle")).toBe("false");
    fireEvent.pointerLeave(root);
    expect(root.getAttribute("data-idle")).toBe("true");
    r.media.paused = true;
    r.setState({ roomPaused: true });
    expect(root.getAttribute("data-idle")).toBe("false");
  });

  it("a ghost gets no play/pause or seeking in the window", async () => {
    installDocumentPip();
    setup({ state: { ghost: true } });
    await openPip();
    expect(pip().queryByRole("button", { name: "Pause" })).toBeNull();
    expect(pip().queryByRole("button", { name: "Back 10 seconds" })).toBeNull();
    expect(pip().getByRole("button", { name: "Back to tab" })).toBeTruthy();
  });
});

describe("native picture-in-picture", () => {
  afterEach(() => {
    delete (document as any).pictureInPictureElement;
    delete (document as any).pictureInPictureEnabled;
  });

  it("the browser draws the subtitles while the video is in its PiP window", () => {
    Object.defineProperty(document, "pictureInPictureEnabled", {
      configurable: true,
      value: true,
    });
    const r = setup();
    const video = mainVideo() as HTMLVideoElement;
    const setNativeCues = r.player.html().setNativeCues;
    expect(setNativeCues).toHaveBeenLastCalledWith(false);
    expect(mainCues()).toBeTruthy();

    Object.defineProperty(document, "pictureInPictureElement", {
      configurable: true,
      value: video,
    });
    act(() => {
      video.dispatchEvent(new Event("enterpictureinpicture"));
    });
    expect(setNativeCues).toHaveBeenLastCalledWith(true);
    // Not drawn twice in the page
    expect(mainCues()).toBeNull();

    Object.defineProperty(document, "pictureInPictureElement", {
      configurable: true,
      value: null,
    });
    act(() => {
      video.dispatchEvent(new Event("leavepictureinpicture"));
    });
    expect(setNativeCues).toHaveBeenLastCalledWith(false);
    expect(mainCues()).toBeTruthy();
  });

  it("iOS native fullscreen works the same way", () => {
    const r = setup();
    const video = mainVideo() as HTMLVideoElement & {
      webkitDisplayingFullscreen?: boolean;
    };
    video.webkitDisplayingFullscreen = true;
    act(() => {
      video.dispatchEvent(new Event("webkitbeginfullscreen"));
    });
    expect(r.player.html().setNativeCues).toHaveBeenLastCalledWith(true);
    video.webkitDisplayingFullscreen = false;
    act(() => {
      video.dispatchEvent(new Event("webkitendfullscreen"));
    });
    expect(r.player.html().setNativeCues).toHaveBeenLastCalledWith(false);
  });

  it("Firefox: always the browser's cues (for its own PiP), hidden in the page", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
    );
    const r = setup();
    expect(r.player.html().setNativeCues).toHaveBeenLastCalledWith(true);
    expect(mainVideo()!.getAttribute("data-native-cues")).toBe("hidden");
    // Our overlay still draws them in the page
    expect(mainCues()).toBeTruthy();
  });

  it("without Document PiP the button uses the video's own PiP", async () => {
    Object.defineProperty(document, "pictureInPictureEnabled", {
      configurable: true,
      value: true,
    });
    const request = vi.fn(async () => {});
    (HTMLVideoElement.prototype as any).requestPictureInPicture = request;
    setup();
    const btn = screen.getByRole("button", { name: "Picture in picture" });
    expect(btn.getAttribute("aria-pressed")).toBeNull();
    await openPip();
    expect(request).toHaveBeenCalled();
    delete (HTMLVideoElement.prototype as any).requestPictureInPicture;
  });
});

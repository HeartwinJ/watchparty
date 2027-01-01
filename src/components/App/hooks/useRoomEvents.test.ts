// useRoom's REC:* handlers beyond the basics in useRoom.test.ts: connection messages, kicks for owners, deleted
// rooms, REC:host for shares / HLS / DASH / YouTube / plain links, the canplay join seek, intro skip, next episode,
// room settings, fullscreen changes and the heartbeat.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

vi.mock(
  "socket.io-client",
  async () => (await import("../../../test/fakeSocket")).socketIoModule,
);
const generateName = vi.fn(async () => "Random Name");
vi.mock("../../../utils/generateName", () => ({
  generateName: () => generateName(),
}));
const apiFetch = vi.fn(async (_url: string) => new Response(""));
vi.mock("../../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/api")>()),
  notifyUnauthorized: () => {},
  apiFetch: (url: string) => apiFetch(url),
}));
let autoplay: Promise<boolean> | boolean = true;
vi.mock("../../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/utils")>()),
  testAutoplay: async () => autoplay,
}));
vi.mock("../../../utils/clientTranscode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/clientTranscode")>()),
  probeMedia: async () => {
    throw new Error("not readable in tests");
  },
}));
const navigate = vi.fn();
vi.mock("../../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../router")>()),
  navigate: (to: string) => navigate(to),
}));
const toast = vi.fn();
vi.mock("../ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/toast")>()),
  toast: (...args: unknown[]) => toast(...args),
}));

// Lazy players: fakes that record what they were given
const hlsInstances: any[] = [];
vi.mock("hls.js", () => {
  class FakeHls {
    static Events = { LEVEL_LOADED: "hlsLevelLoaded" };
    handlers: Record<string, (e: unknown, d: any) => void> = {};
    loadSource = vi.fn();
    attachMedia = vi.fn();
    destroy = vi.fn();
    constructor() {
      hlsInstances.push(this);
    }
    on(ev: string, fn: (e: unknown, d: any) => void) {
      this.handlers[ev] = fn;
    }
  }
  return { default: FakeHls };
});
const dashPlayer = {
  handlers: {} as Record<string, () => void>,
  on: vi.fn((ev: string, fn: () => void) => {
    dashPlayer.handlers[ev] = fn;
  }),
  initialize: vi.fn(),
  destroy: vi.fn(),
  isDynamic: vi.fn(() => true),
};
vi.mock("dashjs", () => ({
  MediaPlayer: () => ({ create: () => dashPlayer }),
}));

const { sockets, resetSockets } = await import("../../../test/fakeSocket");
const { installMediaDevices } = await import("../../../test/browserFakes");
const { useRoom } = await import("./useRoom");
const { AuthContext } = await import("../../AuthGate/AuthGate");
const React = await import("react");

const roomAccessLost = vi.fn();
const host = (patch: Record<string, unknown> = {}) => ({
  video: "",
  videoTS: 0,
  subtitle: "",
  paused: true,
  playbackRate: 0,
  loop: false,
  ...patch,
});

async function setup(role: "account" | "guest" = "account") {
  const hook = renderHook(() => useRoom("event-room"), {
    wrapper: ({ children }: { children: React.ReactNode }) =>
      React.createElement(
        AuthContext.Provider,
        {
          value: {
            authRequired: true,
            role,
            user:
              role === "account"
                ? { id: "u1", username: "sam", platformOwner: false }
                : null,
            logout: async () => {},
            login: () => {},
            roomAccessLost,
          },
        },
        children,
      ),
  });
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  const state = () => hook.result.current.state;
  return { ...hook, socket, state };
}

let video: HTMLVideoElement;
beforeEach(() => {
  resetSockets();
  autoplay = true;
  hlsInstances.length = 0;
  dashPlayer.destroy.mockClear();
  dashPlayer.initialize.mockClear();
  roomAccessLost.mockClear();
  navigate.mockClear();
  toast.mockClear();
  apiFetch.mockClear();
  window.localStorage.clear();
  document.body.innerHTML = '<video id="leftVideo"></video>';
  video = document.getElementById("leftVideo") as HTMLVideoElement;
  video.play = vi.fn(async () => {});
  video.pause = vi.fn();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useRoom connection messages", () => {
  it("explains password and unknown connect errors", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("connect_error", new Error("password")));
    expect(state().overlayMsg).toBe(
      "This room has a password, which isn't supported.",
    );
    act(() => socket.receive("connect_error", new Error("boom")));
    expect(state().overlayMsg).toBe("boom");
  });

  it("says so when the server refuses the address the page was opened at", async () => {
    const { socket, state } = await setup();
    act(() => socket.refuse("wrong_origin"));
    expect(state().overlayMsg).toContain("This page's address isn't the one");
  });

  it("a server disconnect shows the overlay", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("disconnect", "io server disconnect"));
    expect(state().overlayMsg).toBe("Disconnected from server.");
    expect(state().syncStatus).toEqual({ kind: "reconnecting" });
  });

  it("keeps a stored name on connect", async () => {
    window.localStorage.setItem("watchparty-username", "Kim");
    const { socket } = await setup();
    await act(async () => socket.receive("connect"));
    expect(socket.emits("CMD:name")).toEqual([["Kim"]]);
  });

  it("a guest's typed name survives the random one that arrives late", async () => {
    let arrive!: (name: string) => void;
    generateName.mockImplementationOnce(
      () => new Promise((resolve) => (arrive = resolve)),
    );
    const { socket, state, result } = await setup("guest");
    await act(async () => socket.receive("connect"));
    act(() => result.current.updateName("Popcorn Pat"));
    await act(async () => arrive("Icky Kite"));
    expect(state().myName).toBe("Popcorn Pat");
    expect(window.localStorage.getItem("watchparty-username")).toBe(
      "Popcorn Pat",
    );
    expect(socket.emits("CMD:name")).toEqual([["Popcorn Pat"]]);
  });

  it("a later message isn't cleared by an earlier one's timer, and the same one twice counts twice", async () => {
    const { socket, state } = await setup();
    vi.useFakeTimers();
    act(() => socket.receive("errorMessage", "First"));
    const count = state().errorMessageCount;
    act(() => vi.advanceTimersByTime(2000));
    act(() => socket.receive("errorMessage", "Second"));
    act(() => vi.advanceTimersByTime(2000));
    expect(state().errorMessage).toBe("Second");
    act(() => socket.receive("errorMessage", "Second"));
    expect(state().errorMessageCount).toBe(count + 2);
    act(() => vi.advanceTimersByTime(2000));
    expect(state().errorMessage).toBe("Second");
    act(() => vi.advanceTimersByTime(1000));
    expect(state().errorMessage).toBe("");
  });

  it("error and success messages disappear after 3 s", async () => {
    const { socket, state } = await setup();
    vi.useFakeTimers();
    act(() => socket.receive("errorMessage", "Nope"));
    act(() => socket.receive("successMessage", "Saved"));
    expect(state().errorMessage).toBe("Nope");
    expect(state().successMessage).toBe("Saved");
    act(() => vi.advanceTimersByTime(3000));
    expect(state().errorMessage).toBe("");
    expect(state().successMessage).toBe("");
  });

  it("sends a kicked account Home with a toast", async () => {
    const { socket } = await setup("account");
    act(() => socket.receive("kicked"));
    expect(toast).toHaveBeenCalledWith("You were removed from this room.", {
      tone: "warning",
    });
    expect(navigate).toHaveBeenCalledWith("/");
    expect(roomAccessLost).not.toHaveBeenCalled();
  });

  it("treats a 'kicked' connect error like a kick", async () => {
    const { socket } = await setup("guest");
    act(() => socket.receive("connect_error", new Error("kicked")));
    expect(roomAccessLost).toHaveBeenCalledWith("event-room", "kicked");
  });

  it("stores the host info from REC:roomHost", async () => {
    const { socket, state } = await setup();
    act(() =>
      socket.receive("REC:roomHost", { isHost: true, canControl: true }),
    );
    expect(state().roomHost).toEqual({ isHost: true, canControl: true });
  });
});

describe("useRoom with the connection gone", () => {
  const names = (socket: { emitted: [string, ...unknown[]][] }) =>
    socket.emitted.map(([event]) => event);
  async function setupPlaying() {
    const room = await setup();
    await act(async () => {
      room.socket.receive("connect");
      room.socket.receive(
        "REC:host",
        host({ video: "https://h/movie.mp4", paused: false }),
      );
    });
    room.socket.emitted.length = 0;
    return room;
  }
  const notices = () =>
    toast.mock.calls.filter(([text]) => /You're offline/.test(String(text)));

  it("sends what was pressed before the very first connection", async () => {
    const { socket, result } = await setup();
    act(() => {
      result.current.cmd.setMedia("https://h/first.mp4");
      result.current.cmd.sendChat("hi");
    });
    expect(socket.emitted).toEqual([]);
    await act(async () => socket.receive("connect"));
    expect(socket.emitted.slice(0, 2)).toEqual([
      ["CMD:host", "https://h/first.mp4"],
      ["CMD:chat", "hi"],
    ]);
    expect(notices()).toEqual([]);
  });

  it("drops room commands with a notice, and sends the chat message after reconnecting", async () => {
    const { socket, result, state } = await setupPlaying();
    act(() => socket.receive("disconnect", "transport close"));
    act(() => result.current.player.roomPause());
    expect(state().roomPaused).toBe(true);
    expect(notices()).toHaveLength(1);
    expect(state().playerNotice?.text).toMatch(/You're offline/);
    act(() => {
      const { cmd, player, playlist } = result.current;
      player.roomSeek(300);
      player.roomSetPlaybackRate(2);
      player.roomSetLoop(true);
      cmd.setMedia("https://h/other.mp4");
      playlist.add("https://h/queued.mp4");
      cmd.setSubtitle("/subtitle/x");
      cmd.setSubtitleOffset(1);
      cmd.skipReadyCheck();
      cmd.episodeSkipNow("intro");
      cmd.nextEpisode({ action: "playNow" });
      cmd.kickUser("bob");
      cmd.sendChat("typed in a tunnel");
      cmd.sendChatV2({
        msg: "a reply",
        replyToId: "bob",
        replyToTimestamp: "1",
      });
    });
    expect(notices()).toHaveLength(12);
    await act(async () => {
      socket.receive("connect");
      socket.receive(
        "REC:host",
        host({ video: "https://h/movie.mp4", paused: false, videoTS: 50 }),
      );
    });
    expect(socket.emitted).toEqual([
      ["CMD:chat", "typed in a tunnel"],
      [
        "CMD:chatV2",
        { msg: "a reply", replyToId: "bob", replyToTimestamp: "1" },
      ],
      ["CMD:name", "sam"],
    ]);
    // Back to what the room does
    expect(state().roomPaused).toBe(false);
    act(() => result.current.cmd.pause());
    expect(names(socket).at(-1)).toBe("CMD:pause");
  });

  it("letting go of Space offline puts this player back to normal speed", async () => {
    const { socket, result, state } = await setupPlaying();
    act(() => socket.receive("REC:playbackRate", 2));
    act(() => socket.receive("disconnect", "transport close"));
    act(() =>
      result.current.player.roomSetPlaybackRate(1, { hold: true, end: true }),
    );
    expect(video.playbackRate).toBe(1);
    expect(state().roomPlaybackRate).toBe(1);
  });

  it("also drops what socket.io buffered itself just before it noticed (an overdue ping)", async () => {
    const { socket } = await setupPlaying();
    socket.sendBuffer.push(
      { data: ["CMD:pause"] },
      { data: ["CMD:chat", "still here"] },
    );
    act(() => socket.receive("disconnect", "ping timeout"));
    await act(async () => socket.receive("connect"));
    expect(socket.emitted).toEqual([
      ["CMD:chat", "still here"],
      ["CMD:name", "sam"],
    ]);
  });

  it("drops the page's own reports without a notice", async () => {
    const { socket, result } = await setupPlaying();
    act(() => socket.receive("disconnect", "transport close"));
    act(() => {
      const { cmd } = result.current;
      cmd.setName("Kim");
      cmd.reportTime(5);
      cmd.reportDuration(100);
      cmd.reportReadyState({ ready: true });
      cmd.askHost();
      cmd.playlistNext("https://h/movie.mp4");
      cmd.sponsorSkip("s1");
      cmd.episodeSkip("i1");
      cmd.nextEpisode({ action: "ended", url: "https://h/movie.mp4" });
      cmd.watchlist({ action: "list" });
      cmd.call({ action: "leave" });
      // The History tab opened offline: a read, so it may wait
      cmd.historyList();
    });
    expect(notices()).toEqual([]);
    await act(async () => socket.receive("connect"));
    expect(names(socket)).toEqual(["CMD:historyList", "CMD:name"]);
  });

  it("a shared file follows the room after a reconnect", async () => {
    const { socket, result, state } = await setup();
    const share = (paused: boolean) =>
      socket.receive("REC:host", host({ video: "fileshare://bob", paused }));
    await act(async () => {
      socket.receive("connect");
      share(false);
    });
    await act(async () => socket.receive("REC:play"));
    act(() => socket.receive("disconnect", "transport close"));
    act(() => result.current.player.roomPause());
    expect(state().roomPaused).toBe(true);
    vi.mocked(video.play).mockClear();
    await act(async () => {
      socket.receive("connect");
      share(false);
    });
    expect(state().roomPaused).toBe(false);
    expect(video.play).toHaveBeenCalled();
    // And the other way round: paused by someone else meanwhile
    await act(async () => share(true));
    expect(state().roomPaused).toBe(true);
  });
  it("shows only the reconnecting notice while the server is away, and the card when it refuses us", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { socket, state } = await setupPlaying();
    act(() => socket.receive("disconnect", "transport close"));
    act(() => socket.receive("connect_error", new Error("websocket error")));
    act(() => socket.receive("connect_error", new Error("timeout")));
    expect(state().overlayMsg).toBe("");
    expect(state().warningMessage).toBe("Reconnecting...");
    await act(async () => socket.receive("connect"));
    expect(state().warningMessage).toBe("");

    // The room is gone: socket.io doesn't retry
    act(() => socket.receive("disconnect", "transport close"));
    act(() => socket.refuse("Invalid namespace"));
    expect(state().overlayMsg).toBe("Couldn't load this room.");
  });

  it("keeps the card when the first connection fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { socket, state } = await setup();
    act(() => socket.receive("connect_error", new Error("websocket error")));
    expect(state().overlayMsg).toBe("websocket error");
    await act(async () => socket.receive("connect"));
    expect(state().overlayMsg).toBe("");
  });
});

describe("useRoom REC:roomDeleted", () => {
  it("the owner who deleted it goes Home", async () => {
    window.localStorage.setItem(
      "wp-recent-rooms",
      JSON.stringify([{ roomId: "event-room", lastVisited: 1 }]),
    );
    const { socket, result, state } = await setup();
    act(() =>
      socket.receive("REC:roomDeleted", {
        by: { id: result.current.clientId, name: "Me" },
      }),
    );
    expect(toast).toHaveBeenCalledWith("Room deleted.");
    expect(navigate).toHaveBeenCalledWith("/");
    expect(state().roomDeleted).toBeNull();
    expect(window.localStorage.getItem("wp-recent-rooms")).not.toContain(
      "event-room",
    );
  });

  it("everyone else sees who deleted it", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("REC:nameMap", { alex: "Alex" }));
    act(() =>
      socket.receive("REC:roomDeleted", { by: { id: "alex", name: "A" } }),
    );
    expect(state().roomDeleted).toEqual({ by: "Alex" });
    act(() =>
      socket.receive("REC:roomDeleted", { by: { id: "zed", name: "Zed" } }),
    );
    expect(state().roomDeleted).toEqual({ by: "Zed" });
    act(() => socket.receive("REC:roomDeleted", { by: null }));
    expect(state().roomDeleted).toEqual({ by: null });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("useRoom room events", () => {
  it("stores intro skip (only positive seconds) and clears it on REC:host", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("REC:introSkip", { seconds: 90 }));
    expect(state().introSkip).toMatchObject({ seconds: 90 });
    act(() => socket.receive("REC:introSkip", { seconds: 0 }));
    expect(state().introSkip).toBeNull();
    act(() => socket.receive("REC:introSkip", { seconds: 30 }));
    await act(async () => socket.receive("REC:host", host()));
    expect(state().introSkip).toBeNull();
    act(() => socket.receive("REC:introSkip", null));
    expect(state().introSkip).toBeNull();
  });

  it("stores SponsorBlock segments and skips, and clears them on REC:host", async () => {
    const { socket, state } = await setup();
    const info = {
      video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      segments: [
        { uuid: "s1", category: "sponsor" as const, start: 10, end: 40 },
      ],
      unskipped: [],
    };
    act(() => socket.receive("REC:sponsorSegments", info));
    expect(state().sponsorSegments).toEqual(info);
    act(() => socket.receive("REC:sponsorSkip", info.segments[0]));
    expect(state().sponsorSkip).toMatchObject({ uuid: "s1" });
    expect(state().sponsorSkip?.at).toBeGreaterThan(0);
    act(() => socket.receive("REC:sponsorSkip", null));
    expect(state().sponsorSkip).toBeNull();
    act(() => socket.receive("REC:sponsorSkip", info.segments[0]));
    await act(async () => socket.receive("REC:host", host()));
    expect(state().sponsorSegments).toBeNull();
    expect(state().sponsorSkip).toBeNull();
  });

  it("stores episode segments and skips, and clears them on REC:host", async () => {
    const { socket, state } = await setup();
    const info: EpisodeSegmentsInfo = {
      video: "https://example.com/ep.mkv",
      segments: [{ id: "i", kind: "intro", start: 60, end: 120 }],
      unskipped: [],
    };
    act(() => socket.receive("REC:episodeSegments", info));
    expect(state().episodeSegments).toEqual(info);
    act(() =>
      socket.receive("REC:episodeSkip", { ...info.segments[0], manual: false }),
    );
    expect(state().episodeSkip).toMatchObject({ id: "i" });
    expect(state().episodeSkip?.at).toBeGreaterThan(0);
    act(() => socket.receive("REC:episodeSkip", null));
    expect(state().episodeSkip).toBeNull();
    act(() =>
      socket.receive("REC:episodeSkip", { ...info.segments[0], manual: true }),
    );
    await act(async () => socket.receive("REC:host", host()));
    expect(state().episodeSegments).toBeNull();
    expect(state().episodeSkip).toBeNull();
  });

  it("stores the next episode card with the time it arrived", async () => {
    const { socket, state } = await setup();
    act(() =>
      socket.receive("REC:nextEpisode", { state: "cancelled", by: null }),
    );
    expect(state().nextEpisode).toMatchObject({ state: "cancelled" });
    expect(state().nextEpisode.at).toBeGreaterThan(0);
  });

  it("ignores malformed subtitle offsets and stores pictures", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("REC:subtitleOffset", null));
    act(() => socket.receive("REC:subtitleOffset", { offset: "x" }));
    expect(state().roomSubtitleOffset).toBe(0);
    act(() => socket.receive("REC:pictureMap", { a: "https://x/p.png" }));
    expect(state().pictureMap).toEqual({ a: "https://x/p.png" });
    // A rate of 0 is stored but not applied
    act(() => socket.receive("REC:playbackRate", 0));
    expect(state().roomPlaybackRate).toBe(0);
  });

  it("turning auto-sync on re-evaluates the subtitles", async () => {
    const { socket, state } = await setup();
    act(() =>
      socket.receive("REC:roomSettings", {
        ...state().roomSettings,
        autoSyncSubtitles: true,
      }),
    );
    expect(state().roomSettings.autoSyncSubtitles).toBe(true);
  });

  it("tracks fullscreen changes", async () => {
    const { result, state } = await setup();
    vi.useFakeTimers();
    const scrollToBottom = vi.fn();
    (result.current.chatRef as any).current = { scrollToBottom };
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: document.body,
    });
    act(() => (document.onfullscreenchange as any)());
    expect(state().fullScreen).toBe(true);
    vi.advanceTimersByTime(100);
    expect(scrollToBottom).toHaveBeenCalled();
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: null,
    });
    act(() => (document.onfullscreenchange as any)());
    expect(state().fullScreen).toBe(false);
  });

  it("sends a heartbeat every 10 minutes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await setup();
    expect(apiFetch).not.toHaveBeenCalledWith("/ping");
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(apiFetch).toHaveBeenCalledWith("/ping");
  });

  it("doesn't connect when unmounted before the autoplay check finishes", async () => {
    let resolve!: (v: boolean) => void;
    autoplay = new Promise((r) => (resolve = r));
    const hook = renderHook(() => useRoom("event-room"));
    hook.unmount();
    resolve(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(sockets).toHaveLength(0);
  });
});

describe("useRoom REC:host", () => {
  it("plays a plain non-direct link through the player and seeks on canplay", async () => {
    const { socket, state } = await setup();
    act(() => socket.receive("roster", [{ id: "a" }, { id: "b" }]));
    act(() => socket.receive("REC:tsMap", { a: 40, b: 40 }));
    // A reddit link isn't a direct video URL
    const url = "https://www.reddit.com/r/videos/comments/abc";
    await act(async () =>
      socket.receive(
        "REC:host",
        host({ video: url, videoTS: 10, paused: false, playbackRate: 1.5 }),
      ),
    );
    expect(state().loading).toBe(true);
    expect(video.playbackRate).toBe(1.5);
    expect(video.play).toHaveBeenCalled();
    act(() => {
      video.dispatchEvent(new Event("canplay"));
    });
    expect(state().loading).toBe(false);
    // Joins the other viewers
    expect(video.currentTime).toBe(40);
  });

  it("loads the room subtitle with the video", async () => {
    apiFetch.mockResolvedValue(new Response("WEBVTT\n"));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    const { socket, state } = await setup();
    await act(async () =>
      socket.receive(
        "REC:host",
        host({
          video: "https://www.reddit.com/r/v",
          subtitle: "/subtitle/abc",
          subtitleOffset: 2,
        }),
      ),
    );
    expect(state().roomSubtitle).toBe("/subtitle/abc");
    expect(state().roomSubtitleOffset).toBe(2);
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/subtitle/abc"));
  });

  it("uses hls.js for .m3u8 and learns whether it's live", async () => {
    (window as any).MediaSource = class {};
    const { socket, state } = await setup();
    const url = "https://cdn.example.com/live.m3u8";
    await act(async () =>
      socket.receive("REC:host", host({ video: url, videoTS: 50 })),
    );
    const hls = hlsInstances[0];
    expect(hls.loadSource).toHaveBeenCalledWith(url);
    expect(hls.attachMedia).toHaveBeenCalledWith(video);
    act(() => hls.handlers.hlsLevelLoaded({}, { details: { live: true } }));
    expect(state().isLiveStream).toBe(true);
    // HLS resets the position, so canplay seeks back to the host time (live: relative to the edge)
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 200,
    });
    act(() => {
      video.dispatchEvent(new Event("canplay"));
    });
    expect(video.currentTime).toBe(250);
    // The next video gets its own player
    await act(async () =>
      socket.receive("REC:host", host({ video: url + "?2" })),
    );
    expect(hlsInstances).toHaveLength(2);
    expect(hls.destroy).toHaveBeenCalledTimes(1);
    delete (window as any).MediaSource;
  });

  it("stops a live stream before the next video, which isn't live", async () => {
    (window as any).MediaSource = class {};
    const { socket, state, unmount } = await setup();
    const live = "https://cdn.example.com/live.m3u8";
    await act(async () => socket.receive("REC:host", host({ video: live })));
    const [hls] = hlsInstances;
    act(() => hls.handlers.hlsLevelLoaded({}, { details: { live: true } }));
    expect(state().isLiveStream).toBe(true);
    await act(async () =>
      socket.receive(
        "REC:host",
        host({ video: "https://www.youtube.com/watch?v=abc" }),
      ),
    );
    expect(hls.destroy).toHaveBeenCalledTimes(1);
    // A playlist refresh that was still on its way
    act(() => hls.handlers.hlsLevelLoaded({}, { details: { live: true } }));
    expect(state().isLiveStream).toBe(false);

    // Leaving the room stops it too, and the next room starts its own player
    await act(async () => socket.receive("REC:host", host({ video: live })));
    unmount();
    expect(hlsInstances[1].destroy).toHaveBeenCalledTimes(1);
    resetSockets();
    const next = await setup();
    await act(async () =>
      next.socket.receive("REC:host", host({ video: live })),
    );
    expect(hlsInstances).toHaveLength(3);
    act(() =>
      hlsInstances[2].handlers.hlsLevelLoaded({}, { details: { live: true } }),
    );
    expect(next.state().isLiveStream).toBe(true);
    delete (window as any).MediaSource;
  });

  it("drops a stream whose player was still loading when the video changed", async () => {
    (window as any).MediaSource = class {};
    const { socket } = await setup();
    await act(async () => {
      socket.receive("REC:host", host({ video: "https://a.example/1.m3u8" }));
      socket.receive("REC:host", host({ video: "https://a.example/2.m3u8" }));
    });
    await waitFor(() => expect(hlsInstances.length).toBeGreaterThan(0));
    expect(hlsInstances).toHaveLength(1);
    expect(hlsInstances[0].loadSource).toHaveBeenCalledWith(
      "https://a.example/2.m3u8",
    );
    delete (window as any).MediaSource;
  });

  it("uses dash.js for .mpd", async () => {
    const { socket, state } = await setup();
    const url = "https://cdn.example.com/a.mpd";
    await act(async () => socket.receive("REC:host", host({ video: url })));
    expect(dashPlayer.initialize).toHaveBeenCalledWith(video, url);
    act(() => dashPlayer.handlers.streamInitialized());
    expect(state().isLiveStream).toBe(true);
    await act(async () => socket.receive("REC:host", host()));
    expect(dashPlayer.destroy).toHaveBeenCalledTimes(1);
  });

  it("waits for the YouTube player when it isn't ready", async () => {
    const { socket, state } = await setup();
    await act(async () =>
      socket.receive(
        "REC:host",
        host({ video: "https://www.youtube.com/watch?v=abc" }),
      ),
    );
    // Still loading: onReady asks for the video again
    expect(state().loading).toBe(true);
  });

  it("joining a screen share stops loading; a reconnect to the same share is ignored", async () => {
    const { socket, state } = await setup();
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://alex" })),
    );
    expect(state().roomMedia).toBe("screenshare://alex");
    expect(state().loading).toBe(false);
    const stream = new MediaStream();
    video.srcObject = stream;
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://alex" })),
    );
    expect(video.srcObject).toBe(stream);
  });

  it("someone else's share takes the place of one that was left behind", async () => {
    const { socket, state } = await setup();
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://alex" })),
    );
    video.srcObject = new MediaStream();
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://bob" })),
    );
    expect(state().roomMedia).toBe("screenshare://bob");
    expect(video.srcObject).toBeNull();
  });

  it("leaving a share for a normal video stops publishing", async () => {
    const { socket, result, state } = await setup();
    await act(async () =>
      socket.receive("REC:host", host({ video: "fileshare://x" })),
    );
    act(() => result.current.store.set({ isPublishing: true }));
    await act(async () => socket.receive("REC:host", host({ video: "" })));
    expect(state().roomMedia).toBe("");
    expect(state().loading).toBe(false);
    expect(state().isPublishing).toBe(false);
  });
});

describe("useRoom and our own share", () => {
  const sharing = async () => {
    installMediaDevices();
    const room = await setup();
    const mine = `screenshare://${room.result.current.clientId}`;
    await act(async () => room.socket.receive("connect"));
    return { ...room, mine };
  };
  const leaves = (socket: { emits: (e: string) => unknown[] }) =>
    socket.emits("CMD:leaveScreenShare").length;

  it("a reloaded page, which lost the stream, ends its share at once", async () => {
    const { socket, state, mine } = await sharing();
    await act(async () => socket.receive("REC:host", host({ video: mine })));
    expect(leaves(socket)).toBe(1);
    expect(state().isPublishing).toBe(false);
  });

  it("a short drop keeps it: the page still has the stream", async () => {
    const { socket, state, mine, result } = await sharing();
    await act(() => result.current.share.startScreenShare());
    await act(async () => socket.receive("REC:host", host({ video: mine })));
    act(() => socket.receive("disconnect", "transport close"));
    await act(async () => {
      socket.receive("connect");
      socket.receive("REC:host", host({ video: mine }));
    });
    expect(leaves(socket)).toBe(0);
    expect(state().isPublishing).toBe(true);
  });

  it("stopped while offline, it ends once the connection is back", async () => {
    const { socket, state, mine, result } = await sharing();
    await act(() => result.current.share.startScreenShare());
    await act(async () => socket.receive("REC:host", host({ video: mine })));
    act(() => socket.receive("disconnect", "transport close"));
    toast.mockClear();
    await act(() => result.current.share.stopPublishing());
    expect(state().isPublishing).toBe(false);
    expect(toast).not.toHaveBeenCalled();
    await act(async () => {
      socket.receive("connect");
      socket.receive("REC:host", host({ video: mine }));
    });
    expect(leaves(socket)).toBe(1);
  });

  it("gives the screen back when the room moved on meanwhile, without ending the new share", async () => {
    const { socket, state, mine, result } = await sharing();
    await act(() => result.current.share.startScreenShare());
    await act(async () => socket.receive("REC:host", host({ video: mine })));
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://bob" })),
    );
    expect(state().roomMedia).toBe("screenshare://bob");
    expect(state().isPublishing).toBe(false);
    expect(leaves(socket)).toBe(0);
  });

  it("starting one over a share that was left behind keeps the new stream", async () => {
    const { socket, state, mine, result } = await sharing();
    await act(async () =>
      socket.receive("REC:host", host({ video: "screenshare://gone" })),
    );
    await act(() => result.current.share.startScreenShare());
    await act(async () => socket.receive("REC:host", host({ video: mine })));
    expect(state().roomMedia).toBe(mine);
    expect(state().isPublishing).toBe(true);
    expect(leaves(socket)).toBe(0);
  });
});

// What the room page keeps and sends besides playback, through the real useRoom: the room's state, commands,
// subtitles, sharing, and the microphone and screen being given back in time.
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeStream,
  FakeTrack,
  installAudioContext,
  installRTCPeerConnection,
  peers,
  pickFile,
  resetPeers,
} from "../../../test/browserFakes";
import { status } from "../../../test/fakeHttp";
import { resetIceServersCache } from "../../../utils/iceServers";
import {
  hostState,
  MOVIE,
  openRoom,
  type OpenRoom,
} from "../../../test/roomHarness";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPeers();
  installRTCPeerConnection();
  installAudioContext();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the room's state", () => {
  it("who's here, their names and pictures, the queue and the chat", async () => {
    const r = await openRoom();
    await r.receive("roster", [{ id: r.me }, { id: "a" }]);
    await r.receive("REC:nameMap", { a: "Alex" });
    await r.receive("REC:pictureMap", { a: "https://x/p.png" });
    await r.receive("playlist", [
      { url: MOVIE, name: "Film", channel: "", duration: 0, type: "file" },
    ]);
    const message = { id: "a", timestamp: "2027-01-01T20:00:00Z", msg: "hi" };
    await r.receive("REC:chat", message);
    const heart = {
      user: "b",
      value: "❤️",
      msgId: "a",
      msgTimestamp: message.timestamp,
    };
    await r.receive("REC:addReaction", heart);
    expect(r.state().participants.map((p) => p.id)).toEqual([r.me, "a"]);
    expect(r.state().nameMap).toEqual({ a: "Alex" });
    expect(r.state().pictureMap).toEqual({ a: "https://x/p.png" });
    expect(r.state().playlist).toMatchObject([{ url: MOVIE, name: "Film" }]);
    expect(r.state().chat).toMatchObject([
      { msg: "hi", reactions: { "❤️": ["b"] } },
    ]);
    await r.receive("REC:removeReaction", heart);
    expect(r.state().chat[0].reactions?.["❤️"] ?? []).toEqual([]);
  });

  it("the History tab keeps its list, and asks again after a reconnect", async () => {
    const r = await openRoom();
    expect(r.sent("CMD:historyList")).toEqual([]);
    const items = [{ id: 1, title: "Example" }];
    await r.receive("REC:history", { items });
    expect(r.state().history).toEqual(items);
    await r.drop();
    await r.connect();
    expect(r.sent("CMD:historyList")).toHaveLength(1);
  });

  it.each(["host", "platformOwner", "open"] as const)(
    "the %s gets the controls and the password",
    async (role) => {
      const r = await openRoom({ role });
      expect(r.state().roomHost?.canControl).toBe(true);
      expect(r.state().roomAccess?.password).toBe("otter-maple-42");
    },
  );
  it.each(["member", "guest"] as const)(
    "a %s gets neither, until made host",
    async (role) => {
      const r = await openRoom({ role });
      expect(r.state().roomHost?.canControl).toBe(false);
      expect(r.state().roomAccess).toEqual({ enabled: true });
      await r.receive("REC:roomHost", { isHost: true, canControl: true });
      expect(r.state().roomHost?.canControl).toBe(true);
    },
  );

  it("what's known about the video, problems playing it, the ready check, and the next episode", async () => {
    const r = await openRoom();
    const meta = { source: "aiostreams", type: "movie", id: "tt1", title: "X" };
    await r.receive("REC:videoMeta", meta);
    expect(r.state().videoMeta).toEqual(meta);
    await r.receive("REC:playbackIssue", { name: "Alex", reason: "HEVC" });
    expect(r.state().playbackIssue).toMatchObject({
      name: "Alex",
      reason: "HEVC",
    });
    await r.receive("REC:readyCheck", { active: true, waitingFor: ["x"] });
    expect(r.state().readyCheck).toMatchObject({
      active: true,
      waitingFor: ["x"],
    });
    const before = Date.now();
    await r.receive("REC:nextEpisode", { state: "cancelled", by: null });
    expect(r.state().nextEpisode.state).toBe("cancelled");
    expect(r.state().nextEpisode.at).toBeGreaterThanOrEqual(before);
    await r.receive("REC:videoMeta", null);
    expect(r.state().videoMeta).toBeNull();
  });

  it("Watch later: a broken list is an empty one", async () => {
    const r = await openRoom();
    const item = { id: "tt1", type: "movie", title: "X" };
    await r.receive("REC:watchlist", [item]);
    expect(r.state().watchlist).toEqual([item]);
    await r.receive("REC:watchlist", { nope: 1 });
    expect(r.state().watchlist).toEqual([]);
  });
});

describe("commands", () => {
  it("room password and removing someone", async () => {
    const r = await openRoom();
    await r.does(({ cmd }) => {
      cmd.setRoomPassword({ action: "regenerate" });
      cmd.setRoomPassword({ action: "set", password: "popcorn" });
      cmd.setRoomPassword({ action: "enable", enabled: false });
      cmd.kickUser("someone");
    });
    expect(r.sent("CMD:roomPassword")).toEqual([
      [{ action: "regenerate" }],
      [{ action: "set", password: "popcorn" }],
      [{ action: "enable", enabled: false }],
    ]);
    expect(r.sent("CMD:kickUser")).toEqual([[{ userToBeKicked: "someone" }]]);
  });

  it("playing a queue item leaves its details to the server", async () => {
    const r = await openRoom();
    const url = "https://h/1.mkv#wp-name=X";
    await r.receive("playlist", [
      { url, name: "X", channel: "", duration: 0, type: "file" },
    ]);
    r.clearSent();
    await r.does((room) => room.playlist.play(0));
    expect(r.socket().emitted).toEqual([
      ["CMD:playlistPlay", { index: 0, url }],
    ]);
  });
});

describe("subtitles", () => {
  it("load with the video, with the room's timing, and change with REC:subtitle", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(console, "error").mockReturnValue();
    const r = await openRoom({
      http: { "GET /subtitle/*": () => status(404) },
    });
    await r.receive(
      "REC:host",
      hostState({
        video: MOVIE,
        subtitle: "/subtitle/abc",
        subtitleOffset: 2,
        subtitleScale: 1.04,
      }),
    );
    expect(r.state().roomSubtitle).toBe("/subtitle/abc");
    expect(r.room().subtitles.getTiming()).toEqual({ offset: 2, scale: 1.04 });
    await waitFor(() => expect(r.http.to("GET /subtitle/abc")).toHaveLength(1));
    await r.receive("REC:subtitle", "/subtitle/def");
    expect(r.state().roomSubtitle).toBe("/subtitle/def");
    await waitFor(() => expect(r.http.to("GET /subtitle/def")).toHaveLength(1));
  });

  it("a nudge is for everyone, or with 'Just me' stays here", async () => {
    const r = await openRoom();
    await r.does(({ subtitles }) => {
      subtitles.nudgeOffset(0.1);
      subtitles.nudgeOffset(0.1);
    });
    expect(r.sent("CMD:subtitleOffset")).toEqual([[0.1], [0.2]]);
    expect(r.state().roomSubtitleOffset).toBe(0.2);
    await r.does(({ subtitles }) => {
      subtitles.setScope("me");
      subtitles.nudgeOffset(-0.5);
    });
    expect(r.room().subtitles.getOffset()).toBeCloseTo(-0.3);
    // The room's changes don't touch mine
    await r.receive("REC:subtitleOffset", { offset: 4, actor: { id: "bob" } });
    expect(r.room().subtitles.getOffset()).toBeCloseTo(-0.3);
    expect(r.sent("CMD:subtitleOffset")).toHaveLength(2);
    await r.does((room) => room.subtitles.resetOffset());
    expect(r.room().subtitles.getOffset()).toBe(4);
  });

  it("'Just me' is for one video: on the next one a nudge is for everyone again", async () => {
    const r = await openRoom();
    await r.does(({ subtitles }) => {
      subtitles.setScope("me");
      subtitles.nudgeOffset(-0.5);
    });
    expect(r.sent("CMD:subtitleOffset")).toEqual([]);
    await r.receive("REC:host", hostState({ video: MOVIE, subtitleOffset: 2 }));
    expect(r.state().subtitleScope).toBe("everyone");
    expect(r.room().subtitles.getOffset()).toBe(2);
    await r.does((room) => room.subtitles.nudgeOffset(0.5));
    expect(r.sent("CMD:subtitleOffset")).toEqual([[2.5]]);
  });

  it("nudges keep the time scale; setting the timing and Reset change both", async () => {
    const r = await openRoom({
      host: { subtitleOffset: 1, subtitleScale: 1.041667 },
    });
    const timing = () => r.room().subtitles.getTiming();
    await r.does((room) => room.subtitles.nudgeOffset(0.1));
    expect(r.sent("CMD:subtitleOffset")).toEqual([[1.1]]);
    expect(timing()).toEqual({ offset: 1.1, scale: 1.041667 });
    await r.does((room) => {
      room.subtitles.setTiming(-2.35, 24000 / 1001 / 25);
    });
    expect(r.sent("CMD:subtitleTiming")).toEqual([
      [{ offset: -2.35, scale: 0.959041 }],
    ]);
    await r.receive("REC:subtitleOffset", { offset: 0.5, scale: 1.001 });
    expect(timing()).toEqual({ offset: 0.5, scale: 1.001 });
    await r.receive("REC:subtitleOffset", { offset: 0.7 });
    expect(timing()).toEqual({ offset: 0.7, scale: 1.001 });
    await r.does(({ subtitles }) => {
      subtitles.setScope("me");
      subtitles.setTiming(3, 0.96);
    });
    expect(timing()).toEqual({ offset: 3, scale: 0.96 });
    expect(r.sent("CMD:subtitleTiming")).toHaveLength(1);
    await r.does((room) => room.subtitles.resetOffset());
    expect(timing()).toEqual({ offset: 0.7, scale: 1.001 });
    await r.does(({ subtitles }) => {
      subtitles.setScope("everyone");
      subtitles.resetOffset();
    });
    expect(r.sent("CMD:subtitleTiming").at(-1)).toEqual([
      { offset: 0, scale: 1 },
    ]);
    expect(timing()).toEqual({ offset: 0, scale: 1 });
  });

  it("malformed timings are ignored", async () => {
    const r = await openRoom({ host: { subtitleOffset: 1 } });
    await r.receive("REC:subtitleOffset", null);
    await r.receive("REC:subtitleOffset", { offset: "x" });
    expect(r.state().roomSubtitleOffset).toBe(1);
  });

  it("turning on auto-sync syncs subtitles that already show; other setting changes don't", async () => {
    const r = await openRoom();
    const evaluate = vi.spyOn(r.room().subsync, "evaluate");
    const settings = r.state().roomSettings;
    await r.receive("REC:roomSettings", { ...settings, title: "Movie night" });
    expect(r.state().roomSettings.title).toBe("Movie night");
    expect(evaluate).not.toHaveBeenCalled();
    const on = { ...settings, autoSyncSubtitles: true };
    await r.receive("REC:roomSettings", on);
    expect(evaluate).toHaveBeenCalledTimes(1);
    await r.receive("REC:roomSettings", { ...on, title: "Again" });
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});

const shared = (sharer: string, patch: Partial<HostState> = {}) =>
  hostState({ video: `screenshare://${sharer}`, ...patch });

describe("sharing", () => {
  it("someone's screen isn't loading, and a reconnect keeps their picture", async () => {
    const r = await openRoom();
    await r.receive("REC:host", shared("alex"));
    expect(r.state()).toMatchObject({
      roomMedia: "screenshare://alex",
      loading: false,
    });
    const picture = new MediaStream();
    r.video.el.srcObject = picture;
    await r.receive("REC:host", shared("alex"));
    expect(r.video.el.srcObject).toBe(picture);
    await r.receive("REC:host", shared("bob"));
    expect(r.state().roomMedia).toBe("screenshare://bob");
    expect(r.video.el.srcObject).toBeNull();
  });

  it("a shared file follows what was paused or played while we were gone", async () => {
    const r = await openRoom();
    const file = { video: "fileshare://bob" };
    await r.receive("REC:host", hostState(file));
    r.video.el.srcObject = new MediaStream();
    await r.receive("REC:play");
    await r.drop();
    await r.does((room) => room.player.roomPause());
    expect(r.video.el.paused).toBe(true);
    await r.connect(file);
    expect(r.state().roomPaused).toBe(false);
    expect(r.video.el.paused).toBe(false);
    await r.receive("REC:host", hostState({ ...file, paused: true }));
    expect(r.state().roomPaused).toBe(true);
    expect(r.video.el.paused).toBe(true);
  });

  async function sharing() {
    const r = await openRoom();
    await r.does((room) => room.share.startScreenShare());
    await r.receive("REC:host", shared(r.me));
    expect(r.sent("CMD:joinScreenShare")).toHaveLength(1);
    expect(r.state().isPublishing).toBe(true);
    const captured = [...r.devices.tracks];
    expect(captured.length).toBeGreaterThan(0);
    return { ...r, live: () => captured.map((t) => t.readyState) };
  }

  it.each([
    ["a normal video", hostState({ video: MOVIE })],
    ["nothing", hostState()],
    ["someone else's screen", shared("bob")],
  ])(
    "the capture stops when the room moves on to %s, without ending that",
    async (_what, next) => {
      const r = await sharing();
      await r.receive("REC:host", next);
      expect(new Set(r.live())).toEqual(new Set(["ended"]));
      expect(r.state().isPublishing).toBe(false);
      expect(r.sent("CMD:leaveScreenShare")).toEqual([]);
    },
  );

  it.each([
    ["in the room", (r: OpenRoom) => r.room().share.stopPublishing()],
    [
      "in the browser's own bar",
      // The browser ends every track, and only says so once
      (r: OpenRoom) => r.devices.tracks.forEach((t) => t.dispatch("ended")),
    ],
  ])(
    "stopped %s before the room knew of it: no share without a picture",
    async (_where, stop) => {
      resetIceServersCache();
      let answer!: (list: unknown) => void;
      const r = await openRoom({
        http: {
          "GET /iceServers": () => new Promise((resolve) => (answer = resolve)),
        },
      });
      let starting!: Promise<void>;
      await act(
        async () => void (starting = r.room().share.startScreenShare()),
      );
      await waitFor(() => expect(answer).toBeDefined());
      expect(r.state().isPublishing).toBe(true);
      await act(async () => void stop(r));
      await act(async () => {
        answer([{ urls: "stun:stun.example.com:3478" }]);
        await starting;
      });
      expect(r.sent("CMD:joinScreenShare")).toEqual([]);
      expect(r.state().isPublishing).toBe(false);
      expect(new Set(r.devices.tracks.map((t) => t.readyState))).toEqual(
        new Set(["ended"]),
      );
      resetIceServersCache();
    },
  );

  it("stopped in the browser's own bar right after the room heard of it: it ends for everyone", async () => {
    const r = await openRoom();
    await r.does((room) => room.share.startScreenShare());
    expect(r.sent("CMD:joinScreenShare")).toHaveLength(1);
    await act(async () => r.devices.tracks.forEach((t) => t.dispatch("ended")));
    expect(r.sent("CMD:leaveScreenShare")).toHaveLength(1);
    expect(r.state().isPublishing).toBe(false);
  });

  it("leaving the page ends the share and the capture, while still connected", async () => {
    const r = await sharing();
    r.unmount();
    expect(new Set(r.live())).toEqual(new Set(["ended"]));
    expect(r.sent("CMD:leaveScreenShare")).toHaveLength(1);
  });

  it("a short drop keeps it", async () => {
    const r = await sharing();
    await r.drop();
    await r.connect(shared(r.me));
    expect(r.sent("CMD:leaveScreenShare")).toEqual([]);
    expect(r.state().isPublishing).toBe(true);
    expect(new Set(r.live())).toEqual(new Set(["live"]));
  });

  it("stopped while offline, it ends once the connection is back", async () => {
    const r = await sharing();
    await r.drop();
    await r.does((room) => room.share.stopPublishing());
    expect(r.state().isPublishing).toBe(false);
    await r.connect(shared(r.me));
    expect(r.sent("CMD:leaveScreenShare")).toHaveLength(1);
  });

  it("a reloaded page, which lost the stream, ends its share", async () => {
    const r = await openRoom();
    await r.receive("REC:host", shared(r.me));
    expect(r.sent("CMD:leaveScreenShare")).toHaveLength(1);
    expect(r.state().isPublishing).toBe(false);
  });

  it("starting one over a share that was left behind keeps the new capture", async () => {
    const r = await openRoom({ host: shared("gone") });
    await r.does((room) => room.share.startScreenShare());
    await r.receive("REC:host", shared(r.me));
    expect(r.state().isPublishing).toBe(true);
    expect(r.devices.tracks[0].readyState).toBe("live");
    expect(r.sent("CMD:leaveScreenShare")).toEqual([]);
  });
});

describe("the microphone", () => {
  async function inCall(role: "platformOwner" | "host" = "host") {
    const r = await openRoom({ role });
    await r.does((room) => room.call.join());
    const sent = r.sent("CMD:call").map(([m]) => m as { action: string });
    expect(sent.map((m) => m.action)).toContain("join");
    const mics = () =>
      r.devices.tracks
        .filter((t) => t.kind === "audio")
        .map((t) => t.readyState);
    expect(mics()).toContain("live");
    return { ...r, mics };
  }

  it("is given back when the page is left", async () => {
    const r = await inCall();
    r.unmount();
    expect(r.mics()).not.toContain("live");
  });

  it("is given back when we turn out to be a ghost, who never opens it again", async () => {
    const r = await inCall("platformOwner");
    await r.drop();
    await r.connect({}, "ghost");
    expect(r.mics()).not.toContain("live");
    const asked = r.devices.getUserMedia.mock.calls.length;
    r.clearSent();
    await r.does((room) => room.call.join());
    expect(r.devices.getUserMedia.mock.calls).toHaveLength(asked);
    expect(r.sent("CMD:call")).toEqual([]);
  });
});

it("actions bound to the last render still work after the state changed", async () => {
  const r = await openRoom();
  const { updateName } = r.room();
  await r.receive("REC:nameMap", { bob: "Bobby" });
  await act(async () => updateName("Kim"));
  expect(r.sent("CMD:name").at(-1)).toEqual(["Kim"]);
});

describe("a share the server refuses", () => {
  const BUSY = "There is already an active share in this room";
  const refuse = (r: OpenRoom, message = BUSY) =>
    r.receive("REC:shareRefused", { message });
  const live = (r: OpenRoom) =>
    r.devices.tracks.filter((t) => t.readyState === "live");

  it("the screen capture stops, the person hears why, and the video plays on", async () => {
    const r = await openRoom();
    await r.play();
    r.video.at(50);
    await r.does((room) => room.share.startScreenShare());
    // Someone presses play meanwhile: a screen sharer's own player goes silent
    await r.receive("REC:play");
    expect(r.video.el.muted).toBe(true);
    expect(live(r)).toHaveLength(2);
    r.clearSent();
    await refuse(r, "You're changing the video too fast.");
    expect(live(r)).toEqual([]);
    expect(r.state()).toMatchObject({
      isPublishing: false,
      errorMessage: "You're changing the video too fast.",
    });
    expect(r.video.el.muted).toBe(false);
    expect(r.video.el.src).toBe(MOVIE);
    expect(r.video.el.currentTime).toBe(50);
    expect(r.video.el.paused).toBe(false);
    // There's no share to end, and nothing to load again
    expect(r.socket().emitted).toEqual([]);
  });

  it("someone who had muted the player stays muted", async () => {
    const r = await openRoom();
    await r.play();
    await r.does((room) => room.player.localSetMute(true));
    await r.does((room) => room.share.startScreenShare());
    await refuse(r);
    expect(r.video.el.muted).toBe(true);
  });

  it("a file gives the player back to the room's video", async () => {
    const r = await openRoom();
    await r.play({ videoTS: 50 });
    const { stream, picked } = pickFile(r.video.el);
    await r.does((room) => {
      const sharing = room.share.startFileShare();
      picked();
      return sharing;
    });
    expect(r.video.el.src).toBe("blob:file");
    await refuse(r);
    expect(stream.tracks[0].readyState).toBe("ended");
    expect(r.state().isPublishing).toBe(false);
    expect(r.sent("CMD:askHost")).toHaveLength(1);
    await r.receive("REC:host", hostState({ video: MOVIE, videoTS: 60 }));
    await act(async () => r.video.ready());
    expect(r.video.el.src).toBe(MOVIE);
    expect(r.video.el.currentTime).toBeGreaterThanOrEqual(60);
  });

  it.each(["screen", "file"])(
    "two people start at once: whoever's second (a %s) watches the other",
    async (kind) => {
      const r = await openRoom();
      await r.play();
      if (kind === "screen") {
        await r.does((room) => room.share.startScreenShare());
      } else {
        const { stream, picked } = pickFile(r.video.el);
        r.devices.tracks.push(...stream.tracks);
        await r.does((room) => {
          const sharing = room.share.startFileShare();
          picked();
          return sharing;
        });
      }
      expect(r.sent("CMD:joinScreenShare")).toHaveLength(1);
      // Bob's got there first
      await r.receive("REC:host", hostState({ video: "screenshare://bob" }));
      expect(live(r)).toEqual([]);
      await r.receive("roster", [
        { id: r.me },
        { id: "bob", isScreenShare: true },
      ]);
      await refuse(r);
      expect(r.state()).toMatchObject({
        isPublishing: false,
        errorMessage: BUSY,
        roomMedia: "screenshare://bob",
      });
      expect(peers).toHaveLength(1);
      expect(peers[0].closed).toBe(false);
      const picture = new FakeStream([new FakeTrack("video")]);
      await act(async () => peers[0].emitTrack(picture.tracks[0], picture));
      expect(r.video.el.srcObject).toBe(picture);
      expect(r.video.el.muted).toBe(false);
    },
  );

  it("someone else's share that started while the screen was being chosen: nothing is captured for the room", async () => {
    const r = await openRoom();
    let choose!: (s: FakeStream) => void;
    r.devices.getDisplayMedia.mockReturnValueOnce(
      new Promise((resolve) => (choose = resolve)),
    );
    const starting = r.does((room) => room.share.startScreenShare());
    await r.receive("REC:host", shared("bob"));
    await r.receive("roster", [
      { id: r.me },
      { id: "bob", isScreenShare: true },
    ]);
    const track = new FakeTrack("video");
    choose(new FakeStream([track]));
    await starting;
    expect(track.readyState).toBe("ended");
    expect(r.sent("CMD:joinScreenShare")).toEqual([]);
    expect(r.state()).toMatchObject({
      isPublishing: false,
      errorMessage: BUSY,
    });
  });

  it("a late refusal of an earlier try doesn't end the one that's just starting, nor a share that's on", async () => {
    const r = await openRoom();
    await r.does((room) => room.share.startScreenShare());
    await r.does((room) => room.share.stopPublishing());
    const { stream, picked } = pickFile(r.video.el);
    const tracks = stream.tracks;
    stream.tracks = [];
    await r.does((room) => {
      void room.share.startFileShare();
      picked();
    });
    expect(r.state().isPublishing).toBe(true);
    await refuse(r);
    expect(r.state().isPublishing).toBe(true);
    stream.tracks = tracks;
    await act(async () => r.video.ready());
    expect(r.sent("CMD:joinScreenShare")).toHaveLength(2);
    await r.receive("REC:host", hostState({ video: `fileshare://${r.me}` }));
    await refuse(r);
    expect(r.state().isPublishing).toBe(true);
    expect(tracks[0].readyState).toBe("live");
  });
});

it("a file this browser can't play gives the player back to the room's video, where the room is by now", async () => {
  const r = await openRoom();
  await r.play({ videoTS: 50 });
  const { stream, picked } = pickFile(r.video.el);
  stream.tracks = [];
  await r.does((room) => {
    void room.share.startFileShare();
    picked();
  });
  expect(r.video.el.src).toBe("blob:file");
  await act(async () => void r.video.el.dispatchEvent(new Event("error")));
  expect(r.state()).toMatchObject({
    isPublishing: false,
    errorMessage:
      "This browser can't play that file. Try converting it while sharing.",
  });
  expect(r.sent("CMD:joinScreenShare")).toEqual([]);
  expect(r.sent("CMD:leaveScreenShare")).toEqual([]);
  expect(r.sent("CMD:askHost")).toHaveLength(1);
  await r.receive("REC:host", hostState({ video: MOVIE, videoTS: 60 }));
  await act(async () => r.video.ready());
  expect(r.video.el.src).toBe(MOVIE);
  expect(r.video.el.currentTime).toBeGreaterThanOrEqual(60);
});

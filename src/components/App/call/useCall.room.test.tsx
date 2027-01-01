// The voice call through the real room page logic and real transports: I'm in the room, Bob is another client on the
// same (fake) network. Who hears whom, when the microphone and camera are opened and given back, and who can't join.
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAudioContext,
  FakeStream,
  FakeTrack,
  installAudioContext,
} from "../../../test/browserFakes";
import { installNetwork, network } from "../../../test/fakeNetwork";
import {
  openRoom,
  type OpenOptions,
  type OpenRoom,
} from "../../../test/roomHarness";
import { CallAudio } from "./audio";
import { createMeshTransport, type CallTransport } from "./transport";

let bob: CallTransport | undefined;
const bobsMic = new FakeTrack("audio", "bob's mic");
/** What of ours Bob gets: our track, or null */
let bobGets: () => { audio: FakeTrack | null; video: FakeTrack | null };

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("wp-auto-convert", "0");
  window.sessionStorage.clear();
  installNetwork();
  installAudioContext();
  // The elements that play the others' voices
  vi.stubGlobal(
    "Audio",
    class {
      srcObject: unknown = null;
      play = async () => {};
      pause = () => {};
    },
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  // Hangs up while the fakes are still there
  cleanup();
  bob?.close();
  bob = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const calls = (r: OpenRoom) =>
  r.sent("CMD:call").map(([m]) => m as Record<string, unknown>);
const joinOf = (r: OpenRoom) =>
  calls(r).findLast((m) => m.action === "join") as {
    session: string;
    muted: boolean;
    camera: boolean;
  };
const member = (clientId: string, session: string, extra = {}) => ({
  clientId,
  session,
  muted: false,
  camera: false,
  joinedAt: 1,
  reconnecting: false,
  wantsVideo: true,
  ...extra,
});

/** The server lists us and Bob, whose client connects to ours */
async function listed(r: OpenRoom) {
  const mine = joinOf(r);
  const members = [member(r.me, mine.session), member("bob", "bob-1")];
  const before = network.all.length;
  bob ??= createMeshTransport({
    selfId: "bob",
    session: "bob-1",
    iceServers: [],
    send: (_to, toSession, payload) =>
      // Not in act(): these arrive while others are running
      r.socket().receive("REC:callSignal", {
        from: "bob",
        session: "bob-1",
        toSession,
        ...payload,
      }),
    events: { onTrack() {}, onPeerClosed() {}, onPeerStatus() {} },
  });
  bob.setLocalTrack("audio", bobsMic as never);
  bob.setPeers(members);
  const pc = network.all[before];
  bobGets = () => ({ audio: pc.hears("audio"), video: pc.hears("video") });
  const { socket } = r;
  const emit = socket().emit.bind(socket());
  socket().emit = ((event: string, arg: any) => {
    if (event === "CMD:callSignal") {
      const { to: _to, ...payload } = arg;
      queueMicrotask(() =>
        bob?.handleSignal({
          from: r.me,
          session: mine.session,
          ...payload,
        }),
      );
    }
    return emit(event, arg);
  }) as never;
  await r.receive("REC:callState", { members });
  await waitFor(() => expect(pc.connectionState).toBe("connected"));
  expect(r.state().call).toMatchObject({ status: "joined" });
}

async function inCall(opts: OpenOptions = {}) {
  const r = await openRoom(opts);
  await r.does((room) => room.call.join());
  await listed(r);
  return r;
}
const states = (r: OpenRoom, kind?: string) =>
  r.devices.tracks
    .filter((t) => !kind || t.kind === kind)
    .map((t) => t.readyState);

describe("talking", () => {
  it("Bob hears us, but silence while muted, and never stops hearing for a new video", async () => {
    const r = await inCall();
    const mic = r.devices.tracks[0];
    expect(bobGets().audio).toBe(mic);
    expect(mic.enabled).toBe(true);
    await r.does((room) => room.call.toggleMute());
    expect(mic.enabled).toBe(false);
    await r.does((room) => room.call.toggleMute());
    expect(mic.enabled).toBe(true);
    await r.play();
    await r.receive("REC:host", {
      ...{ video: "", videoTS: 0, subtitle: "", paused: false },
      ...{ playbackRate: 1, loop: false },
    });
    expect(bobGets().audio).toBe(mic);
    expect(mic).toMatchObject({ enabled: true, readyState: "live" });
    expect(calls(r).filter((m) => m.action === "join")).toHaveLength(1);
  });

  it("joins muted while the film plays", async () => {
    const r = await openRoom();
    await r.play();
    await r.does((room) => room.call.join());
    expect(joinOf(r).muted).toBe(true);
    expect(r.devices.tracks[0].enabled).toBe(false);
  });

  it("with push to talk joins silent, and the others see it that way", async () => {
    const r = await openRoom();
    await r.does((room) => room.call.setPushToTalk(true));
    await r.does((room) => room.call.join());
    expect(joinOf(r).muted).toBe(true);
    expect(r.devices.tracks[0].enabled).toBe(false);
  });

  it("the camera reaches Bob while it's on, and is given back when off", async () => {
    const r = await inCall();
    await r.does((room) => room.call.setCamera(true));
    const camera = r.devices.tracks.find((t) => t.kind === "video")!;
    await waitFor(() => expect(bobGets().video).toBe(camera));
    await r.does((room) => room.call.setCamera(false));
    expect(camera.readyState).toBe("ended");
    expect(bobGets().video).toBeNull();
    expect(states(r, "audio")).toEqual(["live"]);
  });

  it("a microphone plugged out is replaced for Bob too", async () => {
    const r = await inCall();
    const [old] = r.devices.tracks;
    old.readyState = "ended";
    await act(async () =>
      r.devices.change([
        { kind: "audioinput", deviceId: "mic-2", label: "Laptop mic" },
      ]),
    );
    await waitFor(() => expect(r.devices.tracks).toHaveLength(2));
    expect(bobGets().audio).toBe(r.devices.tracks[1]);
  });

  describe("a microphone that changes while nobody should hear us", () => {
    const silenced: [string, (r: OpenRoom) => unknown, string][] = [
      ["muted", (r) => r.does((room) => room.call.setMuted(true)), "m"],
      [
        "push to talk not held",
        (r) => r.does((room) => room.call.setPushToTalk(true)),
        "t",
      ],
    ];
    const changes: [string, (r: OpenRoom) => unknown][] = [
      [
        "another one picked",
        (r) => r.does((room) => room.call.setDevice("mic-2")),
      ],
      [
        "the headset unplugged",
        (r) => act(async () => r.devices.tracks[0].dispatch("ended")),
      ],
    ];
    it.each(
      silenced.flatMap(([how, silence, key]) =>
        changes.map(
          ([what, change]) => [how, what, silence, change, key] as const,
        ),
      ),
    )("%s, %s: still silent", async (_how, _what, silence, change, key) => {
      const r = await inCall();
      await silence(r);
      await change(r);
      await waitFor(() => expect(r.devices.tracks).toHaveLength(2));
      const [old, mic] = r.devices.tracks;
      expect(bobGets().audio).toBe(mic);
      expect(old.readyState).toBe("ended");
      expect(mic.enabled).toBe(false);
      // And it does work once we want it to
      await r.does((room) =>
        key === "m" ? room.call.setMuted(false) : room.call.pttDown(),
      );
      expect(mic.enabled).toBe(true);
    });
  });

  it("the film gets quieter while Bob talks, and is back to normal after hanging up", async () => {
    const r = await inCall();
    await r.play();
    await r.does((room) => room.player.localSetVolume(0.8));
    await r.does((room) => room.call.setDucking(true));
    FakeAudioContext.instances.forEach((ctx) => (ctx.level = 0.5));
    await waitFor(() => expect(r.video.el.volume).toBeLessThan(0.8));
    await r.does((room) => room.call.leave());
    expect(r.video.el.volume).toBe(0.8);
  });
});

describe("hanging up", () => {
  const ways: [string, (r: OpenRoom) => unknown][] = [
    ["Leave", (r) => r.does((room) => room.call.leave())],
    ["leaving the page", (r) => r.unmount()],
    [
      "the host removing us",
      (r) => r.receive("REC:callModerated", { action: "remove", by: "bob" }),
    ],
    ["another tab taking over", (r) => r.drop("io server disconnect")],
    [
      "the server not listing us any more",
      (r) => r.receive("REC:callState", { members: [member("bob", "bob-1")] }),
    ],
    [
      "opening another room",
      (r) => act(async () => r.rerender({ roomId: "calm-heron" })),
    ],
  ];
  it.each(ways)(
    "%s closes the microphone, the camera and the connections",
    async (_how, end) => {
      const r = await inCall();
      await r.does((room) => room.call.setCamera(true));
      expect(new Set(states(r))).toEqual(new Set(["live"]));
      await end(r);
      expect(new Set(states(r))).toEqual(new Set(["ended"]));
      expect(bobGets()).toEqual({ audio: null, video: null });
    },
  );

  it.each([ways[0], ways[1]])("%s tells the server", async (_how, end) => {
    const r = await inCall();
    await end(r);
    expect(calls(r).at(-1)).toEqual({ action: "leave" });
  });

  it("a short drop of the connection keeps the call, and joins again with the same session", async () => {
    const r = await inCall();
    await r.drop();
    expect(bobGets().audio).toBe(r.devices.tracks[0]);
    await r.connect();
    const joins = calls(r).filter((m) => m.action === "join");
    expect(joins).toHaveLength(2);
    expect(joins[1].session).toBe(joins[0].session);
    expect(states(r)).toEqual(["live"]);
  });

  it("muted before the connection dropped: still muted when it's back, for everyone", async () => {
    const r = await inCall();
    await r.does((room) => room.call.toggleMute());
    await r.drop();
    await r.connect();
    expect(joinOf(r).muted).toBe(true);
    expect(r.devices.tracks[0].enabled).toBe(false);
    expect(r.state().call.muted).toBe(true);
    await r.does((room) => room.call.toggleMute());
    expect(r.devices.tracks[0].enabled).toBe(true);
  });

  it.each([ways[0], ways[1], ways[2]])(
    "%s while the browser still asks about the camera: allowing it then keeps it off",
    async (_how, end) => {
      const r = await inCall();
      let allow!: (s: FakeStream) => void;
      r.devices.getUserMedia.mockReturnValueOnce(
        new Promise((resolve) => (allow = resolve)),
      );
      await act(async () => void r.room().call.setCamera(true));
      await waitFor(() => expect(allow).toBeDefined());
      await end(r);
      const camera = new FakeTrack("video");
      await act(async () => allow(new FakeStream([camera])));
      expect(camera.readyState).toBe("ended");
      expect(calls(r).filter((m) => m.camera === true)).toEqual([]);
    },
  );
});

describe("joining", () => {
  /** getUserMedia that waits until told */
  function slowMic(r: OpenRoom) {
    const open = r.devices.getUserMedia.getMockImplementation()!;
    let go!: () => void;
    const wait = new Promise<void>((resolve) => (go = resolve));
    r.devices.getUserMedia.mockImplementation(async (c) => {
      await wait;
      return open(c);
    });
    return () => act(async () => go());
  }

  it("pressing Join twice joins once, with one microphone", async () => {
    const r = await openRoom();
    const go = slowMic(r);
    await act(async () => {
      void r.room().call.join();
      void r.room().call.join();
    });
    await go();
    expect(calls(r).filter((m) => m.action === "join")).toHaveLength(1);
    expect(states(r)).toEqual(["live"]);
    await r.does((room) => room.call.join());
    expect(calls(r).filter((m) => m.action === "join")).toHaveLength(1);
  });

  it.each([
    ["the page is left", (r: OpenRoom) => r.unmount()],
    [
      "it turns out we're spectating",
      (r: OpenRoom) => r.receive("REC:ghost", { active: true }),
    ],
  ])("a microphone that opens after %s is closed", async (_why, happen) => {
    const r = await openRoom({ role: "platformOwner" });
    const go = slowMic(r);
    await act(async () => void r.room().call.join());
    await waitFor(() => expect(r.devices.getUserMedia).toHaveBeenCalled());
    await happen(r);
    await go();
    expect(states(r)).toEqual(["ended"]);
    expect(calls(r).filter((m) => m.action === "join")).toEqual([]);
    expect(network.all).toHaveLength(0);
  });

  it("a ghost never opens the microphone", async () => {
    const r = await openRoom({ role: "ghost" });
    await r.does((room) => room.call.join());
    expect(r.devices.getUserMedia).not.toHaveBeenCalled();
    expect(calls(r)).toEqual([]);
  });

  it("nor for the preview before joining, also when it turns out to be a ghost while that opens", async () => {
    const r = await openRoom({ role: "ghost" });
    await r.does((room) => room.call.startPreview());
    expect(r.devices.getUserMedia).not.toHaveBeenCalled();

    await r.connect({}, "platformOwner");
    let opened!: (s: FakeStream) => void;
    r.devices.getUserMedia.mockReturnValueOnce(
      new Promise((resolve) => (opened = resolve)),
    );
    const preview = r.room().call.startPreview();
    await waitFor(() => expect(opened).toBeDefined());
    await r.receive("REC:ghost", { active: true });
    const mic = new FakeTrack("audio");
    await act(async () => {
      opened(new FakeStream([mic]));
      await preview;
    });
    expect(mic.readyState).toBe("ended");
    expect(calls(r)).toEqual([]);
  });

  it("nor when it turns out to be a ghost before the microphone was even asked for", async () => {
    const r = await openRoom({ role: "platformOwner" });
    let started!: () => void;
    const starting = vi
      .spyOn(CallAudio.prototype, "start")
      .mockReturnValueOnce(new Promise((resolve) => (started = resolve)));
    let preview!: Promise<void>;
    await act(async () => void (preview = r.room().call.startPreview()));
    await r.receive("REC:ghost", { active: true });
    await act(async () => {
      started();
      await preview;
    });
    starting.mockRestore();
    expect(r.devices.tracks.filter((t) => t.readyState === "live")).toEqual([]);
  });

  it("nor the camera, also when it turns out to be a ghost while that opens", async () => {
    const r = await openRoom({ role: "ghost" });
    await r.does((room) => room.call.setCamera(true));
    await r.does((room) => room.call.toggleCamera());
    expect(r.devices.getUserMedia).not.toHaveBeenCalled();
    expect(r.state().call.cameraBusy).toBe(false);

    await r.connect({}, "platformOwner");
    let opened!: (s: FakeStream) => void;
    r.devices.getUserMedia.mockReturnValueOnce(
      new Promise((resolve) => (opened = resolve)),
    );
    let turningOn!: Promise<boolean>;
    await act(async () => void (turningOn = r.room().call.setCamera(true)));
    await waitFor(() => expect(opened).toBeDefined());
    await r.receive("REC:ghost", { active: true });
    const camera = new FakeTrack("video");
    await act(async () => opened(new FakeStream([camera])));
    expect(await turningOn).toBe(false);
    expect(camera.readyState).toBe("ended");
    expect(r.state().call).toMatchObject({ camera: false, cameraBusy: false });
    expect(calls(r)).toEqual([]);
  });

  it("isn't done until the server lists this tab: another tab of ours doesn't count", async () => {
    const r = await openRoom();
    await r.does((room) => room.call.join());
    await r.receive("REC:callState", { members: [member(r.me, "other-tab")] });
    expect(r.state().call.status).toBe("joining");
    await listed(r);
  });

  it("without a microphone nothing is joined and it says why", async () => {
    const r = await openRoom();
    r.devices.getUserMedia.mockRejectedValue(
      new DOMException("denied", "NotAllowedError"),
    );
    await r.does((room) => room.call.join());
    expect(calls(r)).toEqual([]);
    expect(r.state().call).toMatchObject({ status: "idle", busy: false });
    expect(r.state().call.micError).toBeTruthy();
  });

  it("with the camera already on in the preview, Bob sees us from the start", async () => {
    const r = await openRoom();
    await r.does((room) => room.call.setCamera(true));
    // Only on our screen until we join
    expect(calls(r)).toEqual([]);
    await r.does((room) => room.call.join());
    expect(joinOf(r).camera).toBe(true);
    await listed(r);
    const camera = r.devices.tracks.find((t) => t.kind === "video");
    expect(bobGets().video).toBe(camera);
    // One offer was enough: the camera didn't need another
    expect(
      r.sent("CMD:callSignal").filter(([m]: any) => m.description),
    ).toHaveLength(1);
  });

  it("without a camera joins with the voice, and V in the call changes nothing for the others", async () => {
    const r = await openRoom();
    const open = r.devices.getUserMedia.getMockImplementation()!;
    r.devices.getUserMedia.mockImplementation(async (c) => {
      if (c.video) {
        throw new DOMException("denied", "NotAllowedError");
      }
      return open(c);
    });
    await r.does((room) => room.call.setCamera(true));
    expect(r.state().call).toMatchObject({
      camera: false,
      cameraError: "blocked",
    });
    await r.does((room) => room.call.join());
    expect(joinOf(r).camera).toBe(false);
    await listed(r);
    await r.does((room) => room.call.toggleCamera());
    expect(r.state().call.status).toBe("joined");
    expect(calls(r).filter((m) => m.camera === true)).toEqual([]);
  });

  it("the voice is cleaned up by the browser, and the chosen camera is remembered", async () => {
    const r = await openRoom();
    await r.does((room) => room.call.setCameraDevice("cam-2"));
    await r.does((room) => room.call.setCamera(true));
    expect(r.devices.getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        video: expect.objectContaining({ deviceId: { exact: "cam-2" } }),
      }),
    );
    expect(window.localStorage.getItem("wp-call-camera")).toBe("cam-2");
    await r.does((room) => room.call.join());
    expect(r.devices.getUserMedia).toHaveBeenLastCalledWith(
      expect.objectContaining({
        audio: expect.objectContaining({
          echoCancellation: true,
          noiseSuppression: true,
        }),
      }),
    );
  });

  it("is waited for again when a restarted server has forgotten the call", async () => {
    const r = await inCall();
    await r.drop();
    expect(r.state().call.status).toBe("joined");
    await r.connect();
    await r.receive("REC:callState", { members: [] });
    expect(r.state().call.status).toBe("joining");
    expect(states(r)).toEqual(["live"]);
  });
});

describe("the host", () => {
  const by = { id: "bob", name: "Bob" };

  it("mutes us and turns our camera off; we can turn both on again", async () => {
    const r = await inCall();
    await r.does((room) => room.call.setCamera(true));
    await r.receive("REC:callModerated", { action: "mute", by });
    expect(r.devices.tracks[0].enabled).toBe(false);
    expect(calls(r).at(-1)).toEqual({ action: "state", muted: true });
    await r.receive("REC:callModerated", { action: "camera", by });
    await waitFor(() => expect(states(r, "video")).toEqual(["ended"]));
    expect(calls(r).at(-1)).toEqual({ action: "state", camera: false });
    expect(bobGets().video).toBeNull();
    await r.does((room) => room.call.toggleMute());
    await r.does((room) => room.call.toggleCamera());
    expect(r.devices.tracks[0].enabled).toBe(true);
    expect(states(r, "video")).toEqual(["ended", "live"]);
  });

  it("turns off a camera that's still opening: allowing it then keeps it off", async () => {
    const r = await inCall();
    let opened!: (s: FakeStream) => void;
    r.devices.getUserMedia.mockReturnValueOnce(
      new Promise((resolve) => (opened = resolve)),
    );
    let turningOn!: Promise<boolean>;
    await act(async () => void (turningOn = r.room().call.setCamera(true)));
    await r.receive("REC:callModerated", { action: "camera", by });
    const camera = new FakeTrack("video");
    await act(async () => {
      opened(new FakeStream([camera]));
      await turningOn;
    });
    expect(camera.readyState).toBe("ended");
    expect(bobGets().video).toBeNull();
    expect(r.state().call).toMatchObject({ camera: false, cameraBusy: false });
  });

  it("removing us also forgets the call for the next reload", async () => {
    const r = await inCall();
    const kept = () =>
      Object.keys(window.sessionStorage).filter((k) => k.startsWith("wp-call"));
    expect(kept()).toHaveLength(1);
    await r.receive("REC:callModerated", { action: "remove", by });
    expect(kept()).toEqual([]);
  });

  it("asks the server to mute or remove someone", async () => {
    const r = await openRoom({ role: "host" });
    await r.does((room) => room.call.moderate("bob", "remove"));
    expect(r.sent("CMD:callModerate")).toEqual([
      [{ action: "remove", clientId: "bob" }],
    ]);
  });
});

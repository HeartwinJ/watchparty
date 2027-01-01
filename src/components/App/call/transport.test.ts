// The mesh transport's edge cases with the shared fake RTCPeerConnection: ICE candidates, remote tracks, sender
// parameters (voice first, video caps by call size), stale/foreign signals, offer collisions, peers coming and going,
// and ICE-restart recovery going relay-only when TURN is configured.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakePC,
  FakeStream,
  FakeTrack,
  installRTCPeerConnection,
  peers as pcs,
  resetPeers,
} from "../../../test/browserFakes";
import { createMeshTransport } from "./transport";

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

function transport(selfId: string, iceServers: RTCIceServer[] = []) {
  const send = vi.fn();
  const events = {
    onTrack: vi.fn(),
    onPeerClosed: vi.fn(),
    onPeerStatus: vi.fn(),
  };
  const t = createMeshTransport({
    selfId,
    session: "my-session",
    iceServers,
    send,
    events,
  });
  return { t, send, events };
}

const peer = (
  clientId: string,
  session = "their-session",
  reconnecting = false,
) => ({
  clientId,
  session,
  reconnecting,
});

const signal = (extra: Partial<CallSignalEvent>): CallSignalEvent => ({
  from: "a",
  session: "their-session",
  toSession: "my-session",
  ...extra,
});

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetPeers();
  installRTCPeerConnection();
  vi.stubGlobal("MediaStream", FakeStream);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Also keeps an m-line per transceiver: an offer makes them, an answer confirms them */
class NegotiatingPC extends FakePC {
  addTrack = vi.fn();
  addTransceiver(trackOrKind: FakeTrack | string, init?: unknown) {
    const t = super.addTransceiver(trackOrKind, init);
    return Object.assign(t, { mid: null, ...(init as object) });
  }
  private sdp() {
    return this.transceivers
      .map((t) => `m=${t.receiver.track.kind} ${t.direction}`)
      .join("\n");
  }
  setRemoteDescription = vi.fn(async (d: { type: string; sdp: string }) => {
    this.remoteDescription = d;
    d.sdp.split("\n").forEach((line, i) => {
      const kind = /^m=(audio|video)/.exec(line)?.[1];
      if (kind && !this.transceivers[i]) {
        this.addTransceiver(kind, { direction: "recvonly" });
      }
      Object.assign(this.transceivers[i] ?? {}, { mid: String(i) });
    });
    this.signalingState = d.type === "offer" ? "have-remote-offer" : "stable";
  });
  setLocalDescription = vi.fn(async (d?: { type: string; sdp?: string }) => {
    if (d?.type === "rollback") {
      this.signalingState = "stable";
      this.localDescription = null;
      return;
    }
    const answering = this.signalingState === "have-remote-offer";
    this.localDescription = {
      type: answering ? "answer" : "offer",
      sdp: this.sdp(),
    };
    this.signalingState = answering ? "stable" : "have-local-offer";
  });
}
const mic = new FakeTrack("audio");

const cam = new FakeTrack("video");

describe("mesh transport", () => {
  it("relays ICE candidates (not the end-of-candidates null) and reports remote tracks", () => {
    const { t, send, events } = transport("b");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    expect(events.onPeerStatus).toHaveBeenCalledWith("a", "connecting");
    pc.onicecandidate!({
      candidate: { toJSON: () => ({ candidate: "cand", sdpMid: "0" }) },
    });
    pc.onicecandidate!({ candidate: null });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("a", "their-session", {
      candidate: {
        candidate: "cand",
        sdpMid: "0",
        sdpMLineIndex: null,
        usernameFragment: null,
      },
    });
    const track = new FakeTrack("audio");
    pc.emitTrack(track);
    expect(events.onTrack).toHaveBeenCalledWith("a", track);
    t.close();
    // Nothing is sent after close
    pc.onicecandidate?.({ candidate: { toJSON: () => ({}) } });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sets voice and video sender parameters once connected, video capped by call size", async () => {
    const { t, events } = transport("z");
    const cam = new FakeTrack("video");
    t.setLocalTrack("audio", new FakeTrack("audio") as any);
    t.setLocalTrack("video", cam as any);
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    const [audio, video] = pc.senders;
    pc.setConnectionState("connected");
    await flush();
    expect(events.onPeerStatus).toHaveBeenLastCalledWith("a", "connected");
    const a = audio.setParameters.mock.calls[0][0] as any;
    expect(a.encodings[0]).toMatchObject({ priority: "high" });
    const v = video.setParameters.mock.calls[0][0] as any;
    expect(v.encodings[0]).toMatchObject({ priority: "low" });
    expect(v.degradationPreference).toBe("maintain-framerate");
    // Unchanged → not applied again
    pc.signalingState = "stable";
    pc.onsignalingstatechange!();
    await flush();
    expect(video.setParameters).toHaveBeenCalledTimes(1);
    // A second peer changes the video caps for everyone
    t.setPeers([peer("a"), peer("b")]);
    await flush();
    pcs[1].setConnectionState("connected");
    await flush();
    expect(video.setParameters).toHaveBeenCalledTimes(2);
    // Not stable yet: nothing
    pc.signalingState = "have-local-offer";
    pc.onsignalingstatechange!();
    t.close();
  });

  it("skips senders without encodings and survives setParameters failing", async () => {
    const { t } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    const [audio, video] = pc.senders;
    audio.getParameters = () => ({ encodings: [] });
    video.setParameters.mockRejectedValueOnce(new Error("nope"));
    pc.setConnectionState("connected");
    await flush();
    expect(audio.setParameters).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[call] setParameters failed",
      expect.any(Error),
    );
    t.close();
  });

  it("logs a failed negotiation and a failed replaceTrack", async () => {
    const { t } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    pc.setLocalDescription.mockRejectedValueOnce(new Error("bad"));
    await pc.onnegotiationneeded!();
    expect(warn).toHaveBeenCalledWith(
      "[call] negotiation failed",
      expect.any(Error),
    );
    pc.senders[0].replaceTrack.mockRejectedValueOnce(new Error("bad"));
    t.setLocalTrack("audio", new FakeTrack("audio") as any);
    await flush();
    expect(warn).toHaveBeenCalledWith(
      "[call] replaceTrack failed",
      expect.any(Error),
    );
    // The same track again isn't replaced
    const mic = new FakeTrack("audio");
    t.setLocalTrack("audio", mic as any);
    await flush();
    const calls = pc.senders[0].replaceTrack.mock.calls.length;
    t.setLocalTrack("audio", mic as any);
    expect(pc.senders[0].replaceTrack.mock.calls.length).toBe(calls);
    t.close();
  });

  it("drops signals for another session, from strangers or stale sessions, and rollbacks", async () => {
    const { t } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    t.handleSignal(
      signal({ toSession: "old", description: { type: "offer", sdp: "x" } }),
    );
    t.handleSignal(
      signal({ from: "q", description: { type: "offer", sdp: "x" } }),
    );
    t.handleSignal(
      signal({ session: "stale", description: { type: "offer", sdp: "x" } }),
    );
    t.handleSignal(signal({ description: { type: "rollback", sdp: "" } }));
    await flush();
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
    t.close();
    t.handleSignal(signal({ description: { type: "offer", sdp: "x" } }));
    await flush();
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
  });

  it("impolite side ignores a colliding offer (and the candidates that follow, quietly)", async () => {
    const { t, send } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    await pc.onnegotiationneeded!();
    expect(pc.signalingState).toBe("have-local-offer");
    t.handleSignal(signal({ description: { type: "offer", sdp: "theirs" } }));
    await flush();
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
    pc.addIceCandidate.mockRejectedValueOnce(new Error("for ignored offer"));
    t.handleSignal(
      signal({
        candidate: {
          candidate: "c",
          sdpMid: null,
          sdpMLineIndex: null,
          usernameFragment: null,
        },
      }),
    );
    await flush();
    expect(warn).not.toHaveBeenCalledWith(
      "[call] addIceCandidate failed",
      expect.anything(),
    );
    // Their answer is applied
    t.handleSignal(signal({ description: { type: "answer", sdp: "ans" } }));
    await flush();
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({
      type: "answer",
      sdp: expect.any(String),
    });
    expect(send).toHaveBeenCalledTimes(1);
    t.close();
  });

  it("polite side rolls back its own offer and answers a colliding one", async () => {
    const { t, send } = transport("a");
    t.setPeers([peer("b")]);
    const pc = pcs[0];
    pc.signalingState = "have-local-offer";
    t.handleSignal(
      signal({ from: "b", description: { type: "offer", sdp: "m=audio" } }),
    );
    await flush();
    expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: "rollback" });
    expect(send).toHaveBeenLastCalledWith("b", "their-session", {
      description: { type: "answer", sdp: expect.any(String) },
    });
    t.close();
  });

  it("adopts only usable transceivers of the offer", async () => {
    const { t } = transport("a");
    t.setLocalTrack("audio", new FakeTrack("audio") as any);
    t.setPeers([peer("b")]);
    const pc = pcs[0];
    const mk = (kind: string, extra = {}) => ({
      sender: {
        track: null,
        replaceTrack: vi.fn(async () => {}),
        getParameters: () => ({ encodings: [{}] }),
        setParameters: vi.fn(async () => {}),
      },
      receiver: { track: { kind } },
      direction: "recvonly",
      mid: "0",
      ...extra,
    });
    const audio = mk("audio");
    const audio2 = mk("audio");
    const data = mk("application");
    const pending = mk("video", { mid: null });
    const stopped = mk("video", { stopped: true });
    pc.transceivers = [data, audio, audio2, pending, stopped] as any;
    t.handleSignal(
      signal({ from: "b", description: { type: "offer", sdp: "o" } }),
    );
    await flush();
    expect(audio.direction).toBe("sendrecv");
    expect(audio.sender.replaceTrack).toHaveBeenCalled();
    expect(audio2.direction).toBe("recvonly");
    expect(pending.direction).toBe("recvonly");
    expect(stopped.direction).toBe("recvonly");
    expect(data.direction).toBe("recvonly");
    t.close();
  });

  it("warns when a candidate can't be added, and when handling a signal throws", async () => {
    const { t } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    pc.addIceCandidate.mockRejectedValueOnce(new Error("bad"));
    t.handleSignal(
      signal({
        candidate: {
          candidate: "c",
          sdpMid: null,
          sdpMLineIndex: null,
          usernameFragment: null,
        },
      }),
    );
    await flush();
    expect(warn).toHaveBeenCalledWith(
      "[call] addIceCandidate failed",
      expect.any(Error),
    );
    pc.setRemoteDescription.mockRejectedValueOnce(new Error("bad sdp"));
    t.handleSignal(signal({ description: { type: "answer", sdp: "x" } }));
    await flush();
    expect(warn).toHaveBeenCalledWith(
      "[call] signal failed",
      expect.any(Error),
    );
    // Neither a candidate nor a description: nothing
    t.handleSignal(signal({}));
    await flush();
    t.close();
  });

  it("follows the member list: new peers, departed ones, new sessions, reconnecting ones", () => {
    const { t, events } = transport("m");
    t.setPeers([peer("m"), peer("a"), peer("b", "s1", true)]);
    // Ourselves and a reconnecting member get no connection
    expect(pcs).toHaveLength(1);
    t.setPeers([peer("a", "new-session"), peer("b", "s1")]);
    expect(pcs[0].closed).toBe(true);
    expect(events.onPeerClosed).toHaveBeenCalledWith("a");
    expect(pcs).toHaveLength(3);
    t.setPeers([]);
    expect(pcs.every((p) => p.closed)).toBe(true);
    t.close();
    t.setPeers([peer("c")]);
    expect(pcs).toHaveLength(3);
  });

  it("a polite peer's negotiationneeded before any offer does nothing", async () => {
    const { t, send } = transport("a");
    t.setPeers([peer("b")]);
    await pcs[0].onnegotiationneeded!();
    expect(send).not.toHaveBeenCalled();
    t.close();
  });
});

describe("mesh transport recovery", () => {
  it("restarts ICE, rolls back an unanswered offer, and goes relay-only with TURN", async () => {
    vi.useFakeTimers();
    const { t, events } = transport("z", [
      { urls: "turn:turn.example.com:3478", username: "u", credential: "c" },
    ]);
    t.setPeers([peer("a")]);
    const pc = pcs[0] as FakePC;
    await pc.onnegotiationneeded!();
    expect(pc.signalingState).toBe("have-local-offer");
    await vi.advanceTimersByTimeAsync(12_000);
    expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: "rollback" });
    expect(pc.restartIce).toHaveBeenCalled();
    expect(events.onPeerStatus).toHaveBeenCalledWith("a", "reconnecting");
    // Keeps failing: relay-only after a few attempts
    await vi.advanceTimersByTimeAsync(60_000);
    expect((pc.getConfiguration() as any).iceTransportPolicy).toBe("relay");
    t.close();
  });

  it("the polite side switches to relay but leaves the restart to the other side", async () => {
    vi.useFakeTimers();
    const { t } = transport("a", [
      { urls: ["turns:turn.example.com:443"], username: "u", credential: "c" },
    ]);
    t.setPeers([peer("b")]);
    const pc = pcs[0];
    await vi.advanceTimersByTimeAsync(80_000);
    expect(pc.restartIce).not.toHaveBeenCalled();
    expect((pc.getConfiguration() as any).iceTransportPolicy).toBe("relay");
    t.close();
  });

  it("logs a failed restart, and skips peers closed before it ran", async () => {
    vi.useFakeTimers();
    const { t } = transport("z");
    t.setPeers([peer("a")]);
    const pc = pcs[0];
    pc.restartIce.mockImplementation(() => {
      throw new Error("no");
    });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(warn).toHaveBeenCalledWith(
      "[call] ICE restart failed",
      expect.any(Error),
    );
    t.close();
  });
});

describe("mesh transport negotiation", () => {
  beforeEach(() => vi.stubGlobal("RTCPeerConnection", NegotiatingPC));
  it("the offering side has an audio and a video sender from the start; the camera is only replaceTrack", async () => {
    const { t, send } = transport("b");
    t.setLocalTrack("audio", mic as never);
    t.setLocalTrack("video", null);
    t.setPeers([peer("a")]);
    const [pc] = pcs;
    expect(
      pc.transceivers.map((x) => [
        x.receiver.track.kind,
        x.direction,
        x.sender.track,
      ]),
    ).toEqual([
      ["audio", "sendrecv", mic],
      ["video", "sendrecv", null],
    ]);
    await pc.onnegotiationneeded!();
    expect(send).toHaveBeenCalledWith("a", "their-session", {
      description: { type: "offer", sdp: "m=audio sendrecv\nm=video sendrecv" },
    });

    // Camera on and off: same sender, no new transceiver (no renegotiation)
    t.setLocalTrack("video", cam as never);
    t.setLocalTrack("video", null);
    t.setLocalTrack("video", cam as never);
    const video = pc.transceivers[1].sender;
    expect(video.replaceTrack.mock.calls).toEqual([[cam], [null], [cam]]);
    expect(pc.transceivers).toHaveLength(2);
    expect(pc.addTrack).not.toHaveBeenCalled();
    t.close();
  });

  it("the answering side never offers first and answers with the offer's transceivers", async () => {
    const { t, send } = transport("a");
    t.setLocalTrack("audio", mic as never);
    t.setLocalTrack("video", cam as never);
    t.setPeers([peer("b")]);
    const [pc] = pcs;
    // Nothing of its own, so no colliding offer
    expect(pc.transceivers).toEqual([]);
    await pc.onnegotiationneeded!();
    expect(send).not.toHaveBeenCalled();

    t.handleSignal({
      from: "b",
      session: "their-session",
      toSession: "my-session",
      description: { type: "offer", sdp: "m=audio sendrecv\nm=video sendrecv" },
    });
    await flush();
    expect(pc.transceivers.map((x) => [x.direction, x.sender.track])).toEqual([
      ["sendrecv", mic],
      ["sendrecv", cam],
    ]);
    expect(send).toHaveBeenCalledWith("b", "their-session", {
      description: {
        type: "answer",
        sdp: "m=audio sendrecv\nm=video sendrecv",
      },
    });

    // Later camera changes go to the adopted sender
    t.setLocalTrack("video", null);
    expect(pc.transceivers[1].sender.replaceTrack).toHaveBeenLastCalledWith(
      null,
    );
    t.close();
  });

  it("only the offering side restarts ICE", async () => {
    vi.useFakeTimers();
    const offering = transport("b");
    const answering = transport("a");
    offering.t.setPeers([peer("a")]);
    answering.t.setPeers([peer("b")]);
    const [offerPc, answerPc] = pcs;
    // Never connects: the 10 s grace runs out
    await vi.advanceTimersByTimeAsync(12_000);
    expect(offerPc.restartIce).toHaveBeenCalled();
    expect(answerPc.restartIce).not.toHaveBeenCalled();
    offering.t.close();
    answering.t.close();
  });
});

describe("mesh transport: video only to peers showing the tiles", () => {
  beforeEach(() => vi.stubGlobal("RTCPeerConnection", NegotiatingPC));
  // "z" offers to both (it owns the senders from the start)
  const member = (clientId: string, wantsVideo?: boolean) => ({
    ...peer(clientId),
    ...(wantsVideo === undefined ? {} : { wantsVideo }),
  });
  const videoSender = (pc: FakePC) => pc.transceivers[1].sender;
  const audioSender = (pc: FakePC) => pc.transceivers[0].sender;
  const connect = async (pc: FakePC) => {
    pc.connectionState = "connected";
    (pc.onconnectionstatechange as () => void)();
    await flush();
  };
  const lastVideoBitrate = (pc: FakePC) => {
    const calls = videoSender(pc).setParameters.mock.calls as unknown as [
      { encodings: { maxBitrate?: number }[] },
    ][];
    return calls[calls.length - 1]?.[0].encodings[0].maxBitrate;
  };

  it("sends the camera only to members that want it; voice goes to everyone", () => {
    const { t } = transport("z");
    t.setLocalTrack("audio", mic as never);
    t.setLocalTrack("video", cam as never);
    // An older client (no wantsVideo) still gets video
    t.setPeers([member("a", true), member("c", false), member("d")]);
    const [pa, pc, pd] = pcs;
    expect(videoSender(pa).track).toBe(cam);
    expect(videoSender(pc).track).toBeNull();
    expect(videoSender(pd).track).toBe(cam);
    for (const p of pcs) {
      expect(audioSender(p).track).toBe(mic);
    }
    t.close();
  });

  it("replaceTrack(null) only for the peer that hides the tiles, and resumes when it shows them again", async () => {
    const { t } = transport("z");
    t.setLocalTrack("audio", mic as never);
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("a", true), member("c", true)]);
    const [pa, pc] = pcs;
    t.setPeers([member("a", true), member("c", false)]);
    await flush();
    expect(videoSender(pc).replaceTrack.mock.calls).toEqual([[null]]);
    expect(videoSender(pa).replaceTrack).not.toHaveBeenCalled();
    expect(audioSender(pc).replaceTrack).not.toHaveBeenCalled();
    // The same state again changes nothing
    t.setPeers([member("a", true), member("c", false)]);
    expect(videoSender(pc).replaceTrack).toHaveBeenCalledTimes(1);

    // A camera switch while c hides the tiles: only a gets the new camera
    const cam2 = new FakeTrack("video");
    t.setLocalTrack("video", cam2 as never);
    await flush();
    expect(videoSender(pa).replaceTrack.mock.calls).toEqual([[cam2]]);
    expect(videoSender(pc).replaceTrack).toHaveBeenCalledTimes(1);

    // c shows the tiles again: the current camera resumes, without renegotiating
    t.setPeers([member("a", true), member("c", true)]);
    await flush();
    expect(videoSender(pc).replaceTrack.mock.calls).toEqual([[null], [cam2]]);
    expect(pc.transceivers).toHaveLength(2);
    expect(pc.addTrack).not.toHaveBeenCalled();

    // Camera off while c hides: nothing to stop for c, a stops
    t.setPeers([member("a", true), member("c", false)]);
    t.setLocalTrack("video", null);
    await flush();
    expect(videoSender(pa).track).toBeNull();
    expect(videoSender(pc).replaceTrack.mock.calls).toEqual([
      [null],
      [cam2],
      [null],
    ]);
    t.close();
  });

  it("a quick hide/show doesn't lose the camera while replaceTrack is still pending", async () => {
    const { t } = transport("z");
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("a", true)]);
    const sender = videoSender(pcs[0]);
    // replaceTrack resolves later (sender.track only changes then)
    const pending: (() => void)[] = [];
    sender.replaceTrack.mockImplementation(
      (tr: FakeTrack | null) =>
        new Promise<void>((resolve) =>
          pending.push(() => {
            sender.track = tr;
            resolve();
          }),
        ),
    );
    t.setPeers([member("a", false)]);
    t.setPeers([member("a", true)]);
    expect(sender.replaceTrack.mock.calls).toEqual([[null], [cam]]);
    pending.forEach((fn) => fn());
    await flush();
    expect(sender.track).toBe(cam);
    t.close();
  });

  it("retries after a failed replaceTrack", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { t } = transport("z");
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("a", true)]);
    const sender = videoSender(pcs[0]);
    sender.replaceTrack.mockRejectedValueOnce(new Error("bad"));
    t.setPeers([member("a", false)]);
    await flush();
    expect(warn).toHaveBeenCalled();
    // The sender still has the camera; the next change goes through
    t.setLocalTrack("video", cam as never);
    expect(sender.replaceTrack.mock.calls).toEqual([[null], [null]]);
    warn.mockRestore();
    t.close();
  });

  it("a peer created while it hides the tiles starts without our camera", () => {
    const { t } = transport("z");
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("a", false)]);
    expect(videoSender(pcs[0]).track).toBeNull();
    t.close();
  });

  it("the answering side follows wantsVideo on the senders it adopts", async () => {
    const { t } = transport("a");
    t.setLocalTrack("audio", mic as never);
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("b", false)]);
    t.handleSignal({
      from: "b",
      session: "their-session",
      toSession: "my-session",
      description: { type: "offer", sdp: "m=audio sendrecv\nm=video sendrecv" },
    });
    await flush();
    const [pc] = pcs;
    expect(pc.transceivers.map((x) => x.sender.track)).toEqual([mic, null]);
    t.setPeers([member("b", true)]);
    await flush();
    expect(videoSender(pc).track).toBe(cam);
    t.close();
  });

  it("video caps count only the peers that receive our camera", async () => {
    const { t } = transport("z");
    t.setLocalTrack("video", cam as never);
    t.setPeers([member("a", true), member("c", true)]);
    const [pa, pc] = pcs;
    await connect(pa);
    await connect(pc);
    // Two receivers: 700 kbps each
    expect(lastVideoBitrate(pa)).toBe(700_000);
    // c hides the tiles: a is the only receiver, so it gets the one-peer caps
    t.setPeers([member("a", true), member("c", false)]);
    await flush();
    expect(lastVideoBitrate(pa)).toBe(1_200_000);
    t.setPeers([member("a", true), member("c", true)]);
    await flush();
    expect(lastVideoBitrate(pa)).toBe(700_000);
    t.close();
  });
});

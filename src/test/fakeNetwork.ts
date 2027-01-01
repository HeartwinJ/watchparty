// RTCPeerConnections that really talk to each other: descriptions carry who made them, so two of them that exchange
// offer and answer connect (or fail, when the network between them is down), need a restart to come back, and hand
// over whatever track the other side's sender carries right now. Negotiation follows the browser's rules:
// negotiationneeded once per change and only when stable, wrong-state descriptions rejected, `mid`s set by
// descriptions, encodings only after negotiating.
import { vi } from "vitest";
import { FakeTrack } from "./browserFakes";

export const network = {
  /** Whether connections can be made directly, and through TURN ("relay") */
  direct: true,
  relay: true,
  all: [] as NetPC[],
  reset() {
    network.direct = true;
    network.relay = true;
    network.all.length = 0;
  },
  /** The direct route breaks: connected peers notice and need an ICE restart */
  break() {
    network.direct = false;
    for (const pc of network.all) {
      if (pc.connectionState === "connected" && !pc.relayOnly) {
        pc.go("disconnected");
      }
    }
  },
};

interface Transceiver {
  mid: string | null;
  direction: string;
  sender: NetSender;
  receiver: { track: FakeTrack };
}
interface NetSender {
  track: FakeTrack | null;
  replaceTrack: (t: FakeTrack | null) => Promise<void>;
  getParameters: () => { encodings: Record<string, unknown>[] };
  setParameters: (p: { encodings: Record<string, unknown>[] }) => Promise<void>;
  encodings: Record<string, unknown>[];
}
interface Description {
  type: string;
  sdp: string;
}

const wrongState = (what: string) =>
  new DOMException(`Called in wrong state: ${what}`, "InvalidStateError");

export class NetPC {
  static seq = 0;
  id = `pc${++NetPC.seq}`;
  signalingState = "stable";
  connectionState = "new";
  localDescription: Description | null = null;
  remoteDescription: Description | null = null;
  onnegotiationneeded: (() => void) | null = null;
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: { track: FakeTrack }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onsignalingstatechange: (() => void) | null = null;
  candidates: unknown[] = [];
  private transceivers: Transceiver[] = [];
  private config: RTCConfiguration;
  private needed = false;
  private restarting = false;
  /** Grows with every ICE restart; both sides must be at the same one to connect */
  private ice = 0;
  private stable: { local: Description | null; remote: Description | null } = {
    local: null,
    remote: null,
  };

  constructor(config: RTCConfiguration = {}) {
    this.config = config;
    network.all.push(this);
  }
  get relayOnly() {
    return this.config.iceTransportPolicy === "relay";
  }
  getConfiguration() {
    return this.config;
  }
  setConfiguration(config: RTCConfiguration) {
    this.config = config;
  }
  getTransceivers() {
    return this.transceivers;
  }
  private add(kind: string, track: FakeTrack | null, direction: string) {
    const sender: NetSender = {
      track,
      encodings: [],
      replaceTrack: async (t) => {
        if (this.signalingState === "closed") {
          throw wrongState("closed");
        }
        sender.track = t;
      },
      getParameters: () => ({
        encodings: sender.encodings.map((e) => ({ ...e })),
      }),
      setParameters: async (p) => {
        sender.encodings = p.encodings;
      },
    };
    const t: Transceiver = {
      mid: null,
      direction,
      sender,
      receiver: { track: new FakeTrack(kind) },
    };
    this.transceivers.push(t);
    return t;
  }
  addTransceiver(
    trackOrKind: FakeTrack | string,
    init: { direction?: string } = {},
  ) {
    const track = typeof trackOrKind === "string" ? null : trackOrKind;
    const t = this.add(
      track?.kind ?? (trackOrKind as string),
      track,
      init.direction ?? "sendrecv",
    );
    this.negotiate();
    return t;
  }
  private negotiate() {
    this.needed = true;
    queueMicrotask(() => {
      if (this.needed && this.signalingState === "stable") {
        this.needed = false;
        this.onnegotiationneeded?.();
      }
    });
  }
  restartIce() {
    this.restarting = true;
    this.negotiate();
  }
  private signaling(state: string) {
    if (this.signalingState !== state) {
      this.signalingState = state;
      this.onsignalingstatechange?.();
    }
  }
  private describe(type: string): Description {
    return {
      type,
      sdp: [
        "v=0",
        `s=${this.id} ${this.ice}`,
        ...this.transceivers.map(
          (t) => `m=${t.receiver.track.kind} 9 RTP 0\r\na=${t.direction}`,
        ),
        "",
      ].join("\r\n"),
    };
  }
  async setLocalDescription(d?: { type: string }) {
    await Promise.resolve();
    if (this.signalingState === "closed") {
      throw wrongState("closed");
    }
    if (d?.type === "rollback") {
      if (this.signalingState === "stable") {
        throw wrongState("rollback while stable");
      }
      this.localDescription = this.stable.local;
      this.remoteDescription = this.stable.remote;
      this.signaling("stable");
      return;
    }
    const type =
      this.signalingState === "have-remote-offer" ? "answer" : "offer";
    if (type === "offer" && this.restarting) {
      this.restarting = false;
      this.ice++;
    }
    this.transceivers.forEach((t, i) => (t.mid ??= String(i)));
    this.localDescription = this.describe(type);
    if (type === "answer") {
      this.settle();
    } else {
      this.signaling("have-local-offer");
    }
    // Gathering starts once the description is set, so candidates never overtake it
    setTimeout(() => {
      this.onicecandidate?.({
        candidate: {
          toJSON: () => ({ candidate: `candidate:${this.id}`, sdpMid: "0" }),
        },
      });
      this.onicecandidate?.({ candidate: null });
    });
  }
  async setRemoteDescription(d: Description) {
    await Promise.resolve();
    const right =
      d.type === "offer"
        ? this.signalingState === "stable"
        : this.signalingState === "have-local-offer";
    if (!right) {
      throw wrongState(`${d.type} while ${this.signalingState}`);
    }
    this.remoteDescription = d;
    const kinds = [...d.sdp.matchAll(/^m=(\w+)/gm)].map((m) => m[1]);
    const ice = Number(/^s=\S+ (\d+)/m.exec(d.sdp)?.[1]);
    kinds.forEach((kind, i) => {
      const t = this.transceivers[i] ?? this.add(kind, null, "recvonly");
      const fresh = t.mid === null || !this.stable.remote;
      t.mid = String(i);
      if (fresh) {
        this.ontrack?.({ track: t.receiver.track });
      }
    });
    if (d.type === "offer") {
      this.ice = ice;
      this.signaling("have-remote-offer");
    } else {
      this.settle();
    }
  }
  private settle() {
    this.stable = {
      local: this.localDescription,
      remote: this.remoteDescription,
    };
    for (const t of this.transceivers) {
      if (t.sender.encodings.length === 0) {
        t.sender.encodings = [{}];
      }
    }
    this.signaling("stable");
    if (this.needed) {
      this.negotiate();
    }
    queueMicrotask(() => this.reach());
  }
  /** The connection this one's remote description came from */
  get other(): NetPC | undefined {
    const id = /^s=(\S+)/m.exec(this.remoteDescription?.sdp ?? "")?.[1];
    return network.all.find((pc) => pc.id === id);
  }
  /** Both sides have answered each other: ICE connects, or fails */
  private reach() {
    const { other } = this;
    if (
      !other ||
      other.other !== this ||
      other.ice !== this.ice ||
      [this, other].some((pc) => pc.signalingState !== "stable")
    ) {
      return;
    }
    const relayed = this.relayOnly || other.relayOnly;
    const ok = relayed ? network.relay : network.direct;
    for (const pc of [this, other]) {
      pc.go(ok ? "connected" : "failed");
    }
  }
  go(state: string) {
    if (this.connectionState !== state && this.connectionState !== "closed") {
      this.connectionState = state;
      this.onconnectionstatechange?.();
    }
  }
  async addIceCandidate(candidate: unknown) {
    if (!this.remoteDescription) {
      throw wrongState("no remote description");
    }
    this.candidates.push(candidate);
  }
  /** The track that arrives here as `kind` right now (null: nothing is sent, or not connected) */
  hears(kind: "audio" | "video"): FakeTrack | null {
    if (this.connectionState !== "connected") {
      return null;
    }
    const mid = this.transceivers.find(
      (t) => t.receiver.track.kind === kind,
    )?.mid;
    const theirs = this.other?.transceivers.find((t) => t.mid === mid);
    return theirs && theirs.direction !== "recvonly"
      ? theirs.sender.track
      : null;
  }
  close() {
    this.signalingState = "closed";
    this.connectionState = "closed";
    const { other } = this;
    // The other side finds out by the packets stopping
    if (other?.connectionState === "connected") {
      other.go("disconnected");
    }
  }
}

export function installNetwork() {
  network.reset();
  vi.stubGlobal("RTCPeerConnection", NetPC);
}

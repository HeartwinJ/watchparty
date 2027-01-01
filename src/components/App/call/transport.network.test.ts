// Real transports of several members talking over a relay (the server) and a network, both under the test's control:
// who hears and sees whom after joining, switching the camera, hiding the tiles, leaving, losing the network, and
// signals that collide or arrive late.
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { FakeTrack, installMediaDevices } from "../../../test/browserFakes";
import { installNetwork, NetPC, network } from "../../../test/fakeNetwork";
import {
  createMeshTransport,
  type CallPeerInfo,
  type CallTransportEvents,
} from "./transport";

const TURN = [
  { urls: "turn:turn.example.com", username: "u", credential: "c" },
];

interface Member {
  id: string;
  session: string;
  mic: FakeTrack;
  transport: ReturnType<typeof createMeshTransport>;
  onTrack: Mock<CallTransportEvents["onTrack"]>;
  onPeerClosed: Mock<CallTransportEvents["onPeerClosed"]>;
  status: Record<string, string>;
  wantsVideo: boolean;
}

let members: Member[];
/** Signals the server holds back while true */
let held: (() => void)[] | null;

function member(id: string, iceServers: RTCIceServer[] = []): Member {
  const session = `${id}-session-${members.length}`;
  const status: Record<string, string> = {};
  const m: Member = {
    id,
    session,
    mic: new FakeTrack("audio", `${id}'s mic`),
    onTrack: vi.fn(),
    onPeerClosed: vi.fn(),
    status,
    wantsVideo: true,
    transport: createMeshTransport({
      selfId: id,
      session,
      iceServers,
      send: (to, toSession, payload) => {
        const deliver = () =>
          members
            .find((x) => x.id === to)
            ?.transport.handleSignal({
              from: id,
              session,
              toSession,
              ...payload,
            });
        if (held) {
          held.push(deliver);
        } else {
          queueMicrotask(deliver);
        }
      },
      events: {
        onTrack: (...a) => m.onTrack(...a),
        onPeerClosed: (peer) => {
          delete status[peer];
          m.onPeerClosed(peer);
        },
        onPeerStatus: (peer, s) => void (status[peer] = s),
      },
    }),
  };
  m.transport.setLocalTrack("audio", m.mic as never);
  members.push(m);
  return m;
}
/** REC:callState reaches everyone */
function list() {
  const infos: CallPeerInfo[] = members.map((m) => ({
    clientId: m.id,
    session: m.session,
    reconnecting: false,
    wantsVideo: m.wantsVideo,
  }));
  members.forEach((m) => m.transport.setPeers(infos));
}
const settle = () => vi.advanceTimersByTimeAsync(0);

/** The connection `a` has to `b` now */
function link(a: Member, b: Member) {
  const open = (m: Member) =>
    network.all.filter(
      (pc) => owner.get(pc) === m.id && pc.connectionState !== "closed",
    );
  return open(a).find((pc) => pc.other && owner.get(pc.other) === b.id);
}
const owner = new Map<NetPC, string>();
const hears = (a: Member, b: Member, kind: "audio" | "video" = "audio") =>
  link(a, b)?.hears(kind)?.label ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  installMediaDevices();
  installNetwork();
  members = [];
  held = null;
  owner.clear();
  // Whose connection a NetPC is, by its first description's sender
  vi.stubGlobal(
    "RTCPeerConnection",
    class extends NetPC {
      constructor(c?: RTCConfiguration) {
        super(c);
        owner.set(this, creating!);
      }
    },
  );
});
/** setPeers creates connections synchronously: note for whom */
let creating: string | undefined;
function wrapOwner(m: Member) {
  const { setPeers } = m.transport;
  m.transport.setPeers = (infos) => {
    creating = m.id;
    setPeers(infos);
    creating = undefined;
  };
  return m;
}
const joins = (id: string, ice?: RTCIceServer[]) => wrapOwner(member(id, ice));

afterEach(() => {
  members.forEach((m) => m.transport.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function call(...ids: string[]) {
  const all = ids.map((id) => joins(id));
  list();
  await settle();
  return all;
}

describe("joining", () => {
  it("everyone hears everyone, over one connection per pair", async () => {
    const [ann, bob, cat] = await call("ann", "bob", "cat");
    expect(network.all).toHaveLength(6);
    for (const a of [ann, bob, cat]) {
      for (const b of [ann, bob, cat].filter((x) => x !== a)) {
        expect(hears(a, b)).toBe(`${b.id}'s mic`);
        expect(a.status[b.id]).toBe("connected");
      }
    }
    // One audio and one video track per person, for the whole call
    expect(ann.onTrack.mock.calls.map(([id, t]) => `${id} ${t.kind}`)).toEqual([
      "bob audio",
      "bob video",
      "cat audio",
      "cat video",
    ]);
  });

  it("someone who joins later connects to each, without touching the others", async () => {
    const [ann, bob] = await call("ann", "bob");
    const before = link(ann, bob);
    const cat = joins("cat");
    list();
    await settle();
    expect(link(ann, bob)).toBe(before);
    expect(hears(cat, ann)).toBe("ann's mic");
    expect(hears(bob, cat)).toBe("cat's mic");
  });

  it("someone reconnecting isn't called until they're back", async () => {
    const ann = joins("ann");
    const bob = joins("bob");
    // Bob's connection is down, so he doesn't get this list himself
    ann.transport.setPeers([
      { clientId: "bob", session: bob.session, reconnecting: true },
    ]);
    await settle();
    expect(ann.status).toEqual({});
    list();
    await settle();
    expect(ann.status).toEqual({ bob: "connected" });
  });

  it("the voice gets priority over the camera", async () => {
    const [ann, bob] = await call("ann", "bob");
    const [voice, camera] = link(bob, ann)!
      .getTransceivers()
      .map((t) => t.sender.encodings[0]);
    expect(voice).toMatchObject({ priority: "high", networkPriority: "high" });
    expect(camera).toMatchObject({ priority: "low", networkPriority: "low" });
    expect(Number(voice.maxBitrate)).toBeLessThan(Number(camera.maxBitrate));
  });
});

describe("the camera", () => {
  it("shows to all when on, and is gone when off, without renegotiating", async () => {
    const [ann, bob, cat] = await call("ann", "bob", "cat");
    const offers = network.all.map((pc) => pc.localDescription);
    const camera = new FakeTrack("video", "ann's camera");
    ann.transport.setLocalTrack("video", camera as never);
    await settle();
    expect(hears(bob, ann, "video")).toBe("ann's camera");
    expect(hears(cat, ann, "video")).toBe("ann's camera");
    ann.transport.setLocalTrack("video", null);
    await settle();
    expect(hears(bob, ann, "video")).toBeNull();
    expect(hears(bob, ann)).toBe("ann's mic");
    expect(network.all.map((pc) => pc.localDescription)).toEqual(offers);
  });

  it("isn't sent to whoever hides the tiles, until they show them again", async () => {
    const [ann, bob, cat] = await call("ann", "bob", "cat");
    ann.transport.setLocalTrack(
      "video",
      new FakeTrack("video", "cam") as never,
    );
    bob.wantsVideo = false;
    list();
    await settle();
    expect(hears(bob, ann, "video")).toBeNull();
    expect(hears(bob, ann)).toBe("ann's mic");
    expect(hears(cat, ann, "video")).toBe("cam");
    bob.wantsVideo = true;
    list();
    await settle();
    expect(hears(bob, ann, "video")).toBe("cam");
  });

  it("switching microphones reaches everyone", async () => {
    const [ann, bob] = await call("ann", "bob");
    for (const m of [ann, bob]) {
      m.transport.setLocalTrack(
        "audio",
        new FakeTrack("audio", "new") as never,
      );
    }
    await settle();
    expect(hears(bob, ann)).toBe("new");
    expect(hears(ann, bob)).toBe("new");
  });
});

describe("leaving", () => {
  it("closes their connections and tells the others, who still hear each other", async () => {
    const [ann, bob, cat] = await call("ann", "bob", "cat");
    bob.transport.close();
    members = [ann, cat];
    list();
    await settle();
    expect(ann.onPeerClosed.mock.calls).toEqual([["bob"]]);
    expect(bob.onPeerClosed.mock.calls.flat().sort()).toEqual(["ann", "cat"]);
    expect(hears(ann, cat)).toBe("cat's mic");
    const open = network.all.filter((pc) => pc.connectionState !== "closed");
    expect(open).toHaveLength(2);
  });

  it("nothing runs or connects after close", async () => {
    const [ann, bob] = await call("ann", "bob");
    ann.transport.close();
    const made = network.all.length;
    const restarts = vi.spyOn(NetPC.prototype, "restartIce");
    list();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(network.all).toHaveLength(made);
    bob.transport.close();
    restarts.mockClear();
    // A restart in the last second may still be gathering candidates
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(restarts).not.toHaveBeenCalled();
  });

  it("rejoining (a new session) gets a new connection; signals for the old one are ignored", async () => {
    const [ann, bob] = await call("ann", "bob");
    held = [];
    const camera = new FakeTrack("video", "cam");
    link(bob, ann)!.restartIce();
    await settle();
    const late = held;
    held = null;
    bob.transport.close();
    members = [ann];
    const again = joins("bob");
    again.transport.setLocalTrack("video", camera as never);
    list();
    late.forEach((deliver) => deliver());
    await settle();
    expect(hears(ann, again)).toBe("bob's mic");
    expect(hears(ann, again, "video")).toBe("cam");
    expect(ann.status.bob).toBe("connected");
  });
});

describe("signals at bad moments", () => {
  it("both offering at once still ends with one working connection", async () => {
    const [ann, bob] = await call("ann", "bob");
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    held = [];
    link(ann, bob)!.restartIce();
    link(bob, ann)!.restartIce();
    await settle();
    expect(held.length).toBeGreaterThan(1);
    const crossing = held;
    held = null;
    crossing.forEach((deliver) => deliver());
    await vi.advanceTimersByTimeAsync(0);
    expect(link(ann, bob)!.signalingState).toBe("stable");
    expect(link(bob, ann)!.signalingState).toBe("stable");
    expect(hears(ann, bob)).toBe("bob's mic");
    expect(hears(bob, ann)).toBe("ann's mic");
    expect(warn).not.toHaveBeenCalled();
  });

  it("each side gets the other's ICE candidates", async () => {
    const [ann, bob] = await call("ann", "bob");
    expect(link(ann, bob)!.candidates).toEqual([
      expect.objectContaining({ candidate: `candidate:${link(bob, ann)!.id}` }),
    ]);
  });
});

describe("the network", () => {
  it("a short loss heals by restarting, and says so meanwhile", async () => {
    const [ann, bob] = await call("ann", "bob");
    network.break();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ann.status.bob).toBe("reconnecting");
    expect(hears(ann, bob)).toBeNull();
    network.direct = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ann.status.bob).toBe("connected");
    expect(bob.status.ann).toBe("connected");
    expect(hears(ann, bob)).toBe("bob's mic");
  });

  it("two people who can't connect directly end up on the TURN server", async () => {
    network.direct = false;
    const ann = joins("ann", TURN);
    const bob = joins("bob", TURN);
    list();
    await vi.advanceTimersByTimeAsync(60_000);
    // Whichever side got there first: one relayed end is enough
    const mine = link(ann, bob)!;
    expect(mine.relayOnly || mine.other!.relayOnly).toBe(true);
    expect(hears(ann, bob)).toBe("bob's mic");
    expect(ann.status.bob).toBe("connected");
  });

  it("without TURN it keeps trying, never relay-only, until the network is back", async () => {
    network.direct = false;
    const [ann, bob] = await call("ann", "bob");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ann.status.bob).toBe("reconnecting");
    expect(link(ann, bob)!.relayOnly).toBe(false);
    network.direct = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(hears(ann, bob)).toBe("bob's mic");
  });

  it("an offer the server lost is made again", async () => {
    held = [];
    const ann = joins("ann");
    const bob = joins("bob");
    list();
    await settle();
    held = null;
    expect(ann.status.bob).toBe("connecting");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(hears(ann, bob)).toBe("bob's mic");
    expect(hears(bob, ann)).toBe("ann's mic");
  });
});

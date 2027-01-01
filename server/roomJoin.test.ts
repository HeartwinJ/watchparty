// Joining and leaving: everything a joiner receives (content and order, for each kind of person), who is let in with
// which ids, and what the others see when someone reconnects, opens more tabs or leaves.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimClientId, Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const SHOW = "https://example.com/show.mkv";
const NEXT = "https://example.com/next.mkv";
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0903747:1:2",
  imdbId: "tt0903747",
  season: 1,
  episode: 2,
  title: "The Show",
  episodeTitle: "Two",
  poster: null,
  bingeGroup: null,
};
const NEXT_META = { ...META, id: "tt0903747:1:3", episode: 3 };
const YOUTUBE = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const MOVIE = { type: "movie", catalogId: "tt0113277", title: "Heat" };

let app: TestApp;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true, config: { GHOST_SPECTATE: true } });
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const user = (p: Person, more: Partial<User> = {}): User => ({
  id: p.clientId,
  isScreenShare: false,
  isAccount: false,
  isHost: false,
  ...more,
});
const ids = (p: Person) => ({ clientId: p.clientId, sessionId: p.sessionId });
const roster = (p: Person) => p.last<User[]>("roster")!.map((u) => u.id);

describe("what a joiner receives", () => {
  let hostBrowser: Browser;
  let host: Person;
  let roomId: string;

  beforeEach(async () => {
    hostBrowser = await app.member("sam");
    roomId = await app.createRoom(hostBrowser);
    host = await app.connect(hostBrowser, roomId);
  });

  /** A room with something in every part of its state, paused so nobody's join starts a ready check */
  async function busyRoom() {
    Room.episodeSegments = {
      lookup: async () => ({
        segments: [{ id: "intro1", kind: "intro", start: 30, end: 90 }],
        noIntro: false,
      }),
    } as unknown as NonNullable<typeof Room.episodeSegments>;
    host.emit("CMD:name", "Sam");
    host.emit("CMD:picture", "https://example.com/sam.png");
    host.emit("CMD:roomSettings", { title: "Movie night", readyCheck: false });
    host.emit("CMD:host", SHOW);
    host.emit("CMD:videoMeta", { url: SHOW, meta: META });
    host.emit("CMD:subtitle", "/subtitle/abc");
    host.emit("CMD:subtitleTiming", { offset: 1.5, scale: 1.04 });
    host.emit("CMD:playbackRate", 1.25);
    host.emit("CMD:loop", true);
    host.emit("CMD:seek", 600);
    host.emit("CMD:playlistAdd", NEXT);
    host.emit("CMD:schedule", { at: Date.now() + 3600_000, note: "Pizza" });
    host.emit("CMD:chat", "hello");
    host.emit("CMD:watchlist", { action: "add", item: MOVIE });
    host.emit("CMD:call", {
      action: "join",
      session: host.clientId,
      muted: true,
    });
    await app.advance(3000);
    host.emit("CMD:ts", 605);
    host.emit("CMD:pause");
    await app.settle();
  }

  const expected = (opts: {
    roster: User[];
    password?: string;
    isHost?: boolean;
    canControl?: boolean;
    watchlist?: unknown[];
    ghost?: boolean;
  }) => {
    const room = app.room(roomId);
    const { ghost = false, canControl = false, password } = opts;
    return [
      ...(ghost ? [["REC:ghost", { active: true }]] : []),
      [
        "REC:host",
        {
          video: SHOW,
          videoTS: 605,
          subtitle: "/subtitle/abc",
          playbackRate: 1.25,
          paused: true,
          loop: true,
          subtitleOffset: 1.5,
          subtitleScale: 1.04,
        },
      ],
      ["REC:nameMap", { [host.clientId]: "Sam" }],
      ["REC:pictureMap", { [host.clientId]: "https://example.com/sam.png" }],
      ["REC:tsMap", { [host.clientId]: expect.any(Number) }],
      ["chatinit", room.chat],
      [
        "playlist",
        [
          {
            name: NEXT,
            channel: "Video URL",
            duration: 0,
            url: NEXT,
            type: "file",
          },
        ],
      ],
      ["REC:videoMeta", META],
      [
        "REC:roomSettings",
        {
          ...room.roomSettings,
          title: "Movie night",
          readyCheck: false,
        },
      ],
      ["REC:roomAccess", { enabled: true, ...(password ? { password } : {}) }],
      ["REC:roomHost", { isHost: opts.isHost ?? false, canControl }],
      ["REC:readyCheck", { active: false, waitingFor: [] }],
      ["REC:nextEpisode", { state: "none" }],
      ["REC:pick", room.pick.snapshot()],
      ["REC:sponsorSegments", null],
      [
        "REC:episodeSegments",
        {
          video: SHOW,
          segments: [{ id: "intro1", kind: "intro", start: 30, end: 90 }],
          unskipped: [],
        },
      ],
      ...(opts.watchlist ? [["REC:watchlist", opts.watchlist]] : []),
      ["REC:schedule", { at: room.schedule!.at, note: "Pizza" }],
      ...(ghost
        ? []
        : [
            [
              "REC:callState",
              {
                ...room.call.snapshot(),
                members: [
                  expect.objectContaining({
                    clientId: host.clientId,
                    muted: true,
                  }),
                ],
              },
            ],
            ["roster", opts.roster],
          ]),
    ];
  };
  const received = (p: Person) => p.log.map((e) => [e.event, ...e.args]);

  it("the whole room, in order, before anything else: guest, member, host and platform owner", async () => {
    await busyRoom();
    const { password } = app.room(roomId).access;
    const sam = user(host, { isAccount: true, isHost: true });

    const guest = await app.connect(await app.guest(roomId), roomId);
    expect(received(guest)).toEqual(expected({ roster: [sam, user(guest)] }));

    const alex = await app.connect(await app.member("alex"), roomId);
    const account = user(alex, { isAccount: true });
    expect(received(alex)).toEqual(
      expected({ roster: [sam, user(guest), account], watchlist: [] }),
    );

    // The host's other device: their own list, and the password
    const phone = await app.connect(await app.signIn("sam"), roomId);
    const samsPhone = user(phone, { isAccount: true, isHost: true });
    expect(received(phone)).toEqual(
      expected({
        roster: [sam, user(guest), account, samsPhone],
        password,
        isHost: true,
        canControl: true,
        watchlist: [expect.objectContaining(MOVIE)],
      }),
    );

    const owner = await app.connect(await app.owner(), roomId, {
      query: { visible: "1" },
    });
    expect(received(owner)).toEqual(
      expected({
        roster: [
          sam,
          user(guest),
          account,
          samsPhone,
          user(owner, { isAccount: true }),
        ],
        password,
        canControl: true,
        watchlist: [],
      }),
    );
    // Everyone already there only heard of the new person
    expect(guest.events().slice(-3)).toEqual(["roster", "roster", "roster"]);
    expect(guest.last("roster")).toEqual(owner.last("roster"));
  });

  it("a ghost is told so first, and gets no call, roster or Watch later list", async () => {
    await busyRoom();
    host.clear();
    const ghost = await app.connect(await app.owner(), roomId);
    const { password } = app.room(roomId).access;
    expect(received(ghost)).toEqual(
      expected({ roster: [], password, canControl: true, ghost: true }),
    );
    expect(host.heard()).toEqual([]);
  });

  it("an empty room's state, when nothing was ever set", async () => {
    const guest = await app.connect(await app.guest(roomId), roomId);
    expect(guest.got("REC:host")).toEqual([
      {
        video: "",
        videoTS: 0,
        subtitle: "",
        playbackRate: 1,
        paused: false,
        loop: false,
        subtitleOffset: 0,
        subtitleScale: 1,
      },
    ]);
    expect(guest.got("chatinit")).toEqual([[]]);
    expect(guest.got("playlist")).toEqual([[]]);
    expect(guest.got("REC:videoMeta")).toEqual([null]);
    expect(guest.got("REC:schedule")).toEqual([null]);
    expect(guest.got("REC:episodeSegments")).toEqual([null]);
    expect(guest.got("REC:callState")[0]).toMatchObject({ members: [] });
  });

  it("SponsorBlock segments, and the ones someone chose to watch", async () => {
    const seg = { uuid: "s1", category: "sponsor" as const, start: 5, end: 20 };
    Room.sponsorBlock = { segments: async () => [seg] };
    host.emit("CMD:host", YOUTUBE);
    await app.advance(1000);
    host.emit("CMD:sponsorSkip", { uuid: "s1" });
    host.emit("CMD:sponsorSkip", { action: "undo", uuid: "s1" });
    await app.settle();
    const guest = await app.connect(await app.guest(roomId), roomId);
    expect(guest.got("REC:sponsorSegments")).toEqual([
      { video: YOUTUBE, segments: [seg], unskipped: ["s1"] },
    ]);
  });

  it("the next-episode card that's showing", async () => {
    Room.nextEpisodeResolver = async () => ({
      kind: "found",
      meta: NEXT_META,
      thumbnail: null,
      url: NEXT,
    });
    host.emit("CMD:roomSettings", { readyCheck: false });
    host.emit("CMD:host", SHOW);
    host.emit("CMD:videoMeta", { url: SHOW, meta: META });
    host.emit("CMD:nextEpisode", {
      action: "offer",
      url: SHOW,
      time: 985,
      duration: 1000,
    });
    await app.settle();
    const guest = await app.connect(await app.guest(roomId), roomId);
    expect(guest.got("REC:nextEpisode")).toEqual([
      {
        state: "offered",
        next: { meta: NEXT_META, thumbnail: null },
        startAt: 1000,
      },
    ]);
    // Titles only: the stream is the server's business
    expect(JSON.stringify(guest.log)).not.toContain(NEXT);
  });

  it("their own cards again in a Pick together session, and nobody else's", async () => {
    host.emit("CMD:host", SHOW);
    for (const n of [1, 2, 3, 4]) {
      host.emit("CMD:playlistAdd", `https://example.com/film-${n}.mp4`);
    }
    await app.settle();
    host.emit("CMD:pick", { action: "start", types: ["movie"] });
    await app.settle();
    const guest = await app.connect(await app.guest(roomId), roomId);
    guest.emit("CMD:pick", { action: "join" });
    await app.settle();
    for (const p of [host, guest]) {
      p.emit("CMD:pick", { action: "genres", genres: [], types: ["movie"] });
    }
    await vi.waitFor(async () => {
      await app.settle();
      expect(guest.last("REC:pick")).toMatchObject({ status: "active" });
    });
    const deck = guest.last("REC:pickDeck");
    expect(deck.cards.length).toBeGreaterThan(0);
    host.clear();
    const back = await app.connect(guest.browser, roomId, ids(guest));
    expect(back.got("REC:pickDeck")).toEqual([deck]);
    expect(host.got("REC:pickDeck")).toEqual([]);
  });

  describe("while a video plays", () => {
    beforeEach(async () => {
      host.emit("CMD:host", SHOW);
      host.emit("CMD:readyState", { ready: true, buffering: false });
      await app.advance(1100);
      host.emit("CMD:ts", 40);
      await app.settle();
      host.clear();
    });

    it("pauses the room first, so the joiner never sees it playing", async () => {
      const guest = await app.connect(await app.guest(roomId), roomId);
      expect(guest.events().slice(0, 3)).toEqual([
        "REC:readyCheck",
        "REC:pause",
        "REC:host",
      ]);
      expect(guest.last("REC:host")).toMatchObject({
        paused: true,
        videoTS: 40,
      });
      const waiting = {
        active: true,
        waitingFor: [guest.clientId],
        deadline: Date.now() + 30_000,
        reason: "join",
        trigger: guest.clientId,
      };
      expect(guest.got("REC:readyCheck")).toEqual([waiting, waiting]);
      expect(host.events()).toEqual(["REC:readyCheck", "REC:pause", "roster"]);

      host.clear();
      guest.emit("CMD:readyState", { ready: true, buffering: false });
      await app.settle();
      expect(host.heard()).toEqual([
        {
          event: "REC:readyCheck",
          args: [{ active: false, waitingFor: [], outcome: "ready" }],
        },
        { event: "REC:play", args: [SHOW] },
      ]);
    });

    it("doesn't for a ghost, or with the ready check off", async () => {
      await app.connect(await app.owner(), roomId);
      expect(host.heard()).toEqual([]);
      host.emit("CMD:roomSettings", { readyCheck: false });
      await app.settle();
      host.clear();
      const guest = await app.connect(await app.guest(roomId), roomId);
      expect(guest.last("REC:host")).toMatchObject({ paused: false });
      expect(host.events()).toEqual(["roster"]);
    });
  });
});

describe("who someone is", () => {
  let browser: Browser;
  let roomId: string;
  beforeEach(async () => {
    browser = await app.owner();
    roomId = await app.createRoom(browser);
  });
  const attempt = (opts: Parameters<TestApp["connect"]>[2]) =>
    app.connect(browser, roomId, opts).then(
      () => "in",
      (e: Error) => e.message,
    );

  it("needs a UUID for a clientId", async () => {
    for (const clientId of [
      "",
      "nope",
      "__proto__",
      // Another version, and one with something after it
      "00000000-0000-1000-8000-000000000000",
      randomUUID() + "x",
      "x" + randomUUID(),
    ]) {
      expect(await attempt({ clientId }), clientId).toBe(
        "Invalid clientId format",
      );
    }
    expect(app.room(roomId).roster).toEqual([]);
  });

  it("needs a sessionId of 16 to 200 characters", async () => {
    for (const sessionId of ["", "x".repeat(15), "x".repeat(201)]) {
      expect(await attempt({ sessionId })).toBe("Missing or invalid sessionId");
    }
    expect(await attempt({ sessionId: "x".repeat(16) })).toBe("in");
    expect(await attempt({ sessionId: "x".repeat(200) })).toBe("in");
  });

  it("an error while checking refuses them instead of leaving them waiting", async () => {
    const room = app.room(roomId);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { roster } = room;
    Object.defineProperty(room, "roster", {
      configurable: true,
      get: () => {
        throw new Error("boom");
      },
    });
    const answer = await attempt({});
    Object.defineProperty(room, "roster", {
      configurable: true,
      writable: true,
      value: roster,
    });
    error.mockRestore();
    expect(answer).toBe("Internal error");
    expect(await attempt({})).toBe("in");
  });

  it("who has which clientId is forgotten after a week, not before", () => {
    const now = Date.now();
    const old = now - 8 * 24 * 3600_000;
    for (let i = 0; i < 50_000; i++) {
      claimClientId(`sweep-${i}`, "s", old);
    }
    expect(claimClientId("sweep-new", "s", now)).toBe(true);
    expect(claimClientId("sweep-1", "other", now)).toBe(true);
    expect(claimClientId("sweep-new", "other", now)).toBe(false);
  });

  it("nobody else can connect with a clientId they saw in the room", async () => {
    const owner = await app.connect(browser, roomId);
    const { clientId } = owner;
    expect(await attempt({ clientId })).toBe("Incorrect sessionId");
    expect(owner.socket.connected).toBe(true);
    await app.leave(owner);
    expect(await attempt({ clientId })).toBe("Incorrect sessionId");
    expect(await attempt(ids(owner))).toBe("in");
    // A week after it was last used
    await app.jump(7 * 24 * 3600_000);
    expect(await attempt({ clientId })).toBe("in");
  });
});

describe("coming and going", () => {
  let owner: Person;
  let other: Person;
  let roomId: string;
  beforeEach(async () => {
    const browser = await app.owner();
    roomId = await app.createRoom(browser);
    owner = await app.connect(browser, roomId);
    other = await app.connect(await app.guest(roomId), roomId);
    other.emit("CMD:name", "Kim");
    await app.settle();
  });

  it("a reconnect takes over from the old connection, as the same person", async () => {
    owner.clear();
    const back = await app.connect(other.browser, roomId, ids(other));
    expect(other.socket.connected).toBe(false);
    expect(roster(owner)).toEqual([owner.clientId, other.clientId]);
    expect(app.room(roomId).socketIdMap[other.clientId]).toBe(back.socket.id);
    expect(back.last("REC:nameMap")).toEqual({ [other.clientId]: "Kim" });
    // Messages and signals for them reach the new connection
    owner.emit("signalSS", { to: other.clientId, msg: "hi" });
    await app.settle();
    expect(back.got("signalSS")).toHaveLength(1);
  });

  it("an old connection that only drops later doesn't take the person along", async () => {
    const room = app.room(roomId);
    const old = other;
    // A connection that's slow to close: the server asked, but nothing happened yet
    const slow = room.socketOf(old.clientId)!;
    vi.spyOn(slow, "disconnect").mockReturnValue(slow);
    const current = await app.connect(other.browser, roomId, ids(other));
    expect(old.socket.connected).toBe(true);
    owner.emit("CMD:host", SHOW);
    await app.advance(1100);
    current.emit("CMD:ts", 12);
    await app.settle();
    owner.clear();
    await app.leave(old);
    expect(room.socketIdMap[other.clientId]).toBe(current.socket.id);
    expect(room.getRosterForApp()).toHaveLength(2);
    expect(room.tsMap).toHaveProperty(other.clientId);
    expect(owner.heard()).toEqual([]);
    owner.emit("signalSS", { to: other.clientId, msg: "hi" });
    await app.settle();
    expect(current.got("signalSS")).toHaveLength(1);
    await app.leave(current);
    expect(roster(owner)).toEqual([owner.clientId]);
  });

  it("leaving tells the others, and the name stays for old messages", async () => {
    owner.emit("CMD:host", SHOW);
    await app.advance(1100);
    other.emit("CMD:chat", "bye");
    other.emit("CMD:ts", 5);
    await app.settle();
    owner.clear();
    await app.leave(other);
    expect(owner.events()).toEqual(["roster"]);
    expect(roster(owner)).toEqual([owner.clientId]);
    expect(app.room(roomId).tsMap).not.toHaveProperty(other.clientId);
    const later = await app.connect(await app.guest(roomId), roomId);
    expect(later.last("REC:nameMap")).toEqual({ [other.clientId]: "Kim" });
    expect(later.last("chatinit").at(-1)).toMatchObject({
      id: other.clientId,
      msg: "bye",
    });
  });

  it("tabs and devices of one account are separate people in the room", async () => {
    const tab = await app.connect(owner.browser, roomId);
    const phone = await app.connect(await app.owner(), roomId);
    expect(other.last("roster")).toEqual([
      user(owner, { isAccount: true, isHost: true }),
      user(other),
      user(tab, { isAccount: true, isHost: true }),
      user(phone, { isAccount: true, isHost: true }),
    ]);
    await app.leave(owner);
    expect(roster(other)).toEqual([
      other.clientId,
      tab.clientId,
      phone.clientId,
    ]);
    // The others still control the room
    phone.emit("CMD:roomSettings", { title: "From the phone" });
    await app.settle();
    expect(other.last("REC:roomSettings").title).toBe("From the phone");
  });

  it("the same person in two rooms is in both", async () => {
    const second = await app.createRoom(owner.browser);
    const there = await app.connect(owner.browser, second, ids(owner));
    expect(owner.socket.connected).toBe(true);
    expect(there.last("roster")).toHaveLength(1);
    there.emit("CMD:chat", "only here");
    await app.settle();
    expect(other.got("REC:chat")).toEqual([]);
    await app.leave(there);
    expect(app.room(roomId).roster).toHaveLength(2);
  });
});

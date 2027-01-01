// Who may send every command of a room, and who hears about it, as one table. The commands are read from a connected
// socket, so a new one fails the first test until it has a line here. Every command runs as each kind of person, in a
// room with its host, someone the command is about, two people who look on and a ghost:
// - allowed: exactly the events in the table reach the sender, the target, the others and the ghost;
// - refused: only the sender hears why (or nobody anything), and nothing at all changed.
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Room } from "./room.ts";
import { GHOST_ALLOWED_EVENTS } from "./ghost.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const SENDERS = ["guest", "member", "formerHost", "host", "owner"] as const;
type Sender = (typeof SENDERS)[number];

interface Scene {
  roomId: string;
  sender: Person;
  host: Person;
  /** Who kicks, moderation, signals and host transfers are about (signed in) */
  target: Person;
  /** People who just watch: a guest and someone with an account (the host, when they aren't the sender) */
  otherGuest: Person;
  otherAccount: Person;
  ghost: Person;
}

interface Command {
  /** Anyone in the room, its host and the platform owner, or anyone with an account */
  who: "anyone" | "host" | "accounts";
  args?: (s: Scene) => unknown[];
  /** Gets the room ready for it */
  before?: (s: Scene) => void | Promise<void>;
  /** What the sender hears within two seconds, in order */
  sender: string[];
  /** What everyone else hears */
  others: string[];
  /** Where someone hears something else than the others */
  target?: string[];
  otherGuest?: string[];
  otherAccount?: string[];
  ghost?: string[];
  /** The order depends on who connected first */
  anyOrder?: boolean;
}

const SHOW = "https://example.com/show.mkv";
const YOUTUBE = "https://www.youtube.com/watch?v=aaaaaaaaaaa";
const queued = (n: string) => `https://example.com/${n}.mp4`;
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
const MOVIE = { type: "movie", catalogId: "tt0113277", title: "Heat" };

const HOSTED = ["REC:host", "REC:videoMeta", "REC:chat", "roster"];
const same = (...events: string[]) => ({ sender: events, others: events });

let app: TestApp;

const chatOf = (person: Person) => {
  const { id, timestamp } = app
    .room(person.roomId)
    .chat.find((m) => m.id === person.clientId && !m.cmd)!;
  return { id, timestamp };
};
const reactionTo = (person: Person) => {
  const { id, timestamp } = chatOf(person);
  return { value: "🎉", msgId: id, msgTimestamp: timestamp };
};
async function queueTwo(s: Scene) {
  s.host.emit("CMD:playlistAdd", queued("a"));
  s.host.emit("CMD:playlistAdd", queued("b"));
  await app.settle();
}
const describeShow = (s: Scene) =>
  s.host.emit("CMD:videoMeta", { url: SHOW, meta: META });
function watched(s: Scene) {
  s.host.emit("CMD:seek", 100);
}
const entry = (s: Scene) => ({
  id: app.db.prepare("SELECT id FROM history WHERE roomId = ?").get(s.roomId)!
    .id,
});
async function inCall(...people: Person[]) {
  for (const p of people) {
    p.emit("CMD:call", {
      action: "join",
      session: sessionOf(p),
      muted: true,
    });
    await app.settle();
  }
}
/** A call session id, made from who it belongs to */
const sessionOf = (p: Person) => p.clientId;

const TABLE: Record<string, Command> = {
  // --- Chat and people ---
  "CMD:chat": {
    who: "anyone",
    args: () => ["hello"],
    ...same("REC:chat"),
  },
  "CMD:chatV2": {
    who: "anyone",
    args: () => [{ msg: "hello" }],
    ...same("REC:chat"),
  },
  "CMD:addReaction": {
    who: "anyone",
    args: (s) => [reactionTo(s.target)],
    ...same("REC:addReaction"),
  },
  "CMD:removeReaction": {
    who: "anyone",
    before: (s) => s.sender.emit("CMD:addReaction", reactionTo(s.target)),
    args: (s) => [reactionTo(s.target)],
    ...same("REC:removeReaction"),
  },
  "CMD:name": {
    who: "anyone",
    args: () => ["New name"],
    ...same("REC:nameMap"),
  },
  "CMD:picture": {
    who: "anyone",
    args: () => ["https://example.com/me.png"],
    ...same("REC:pictureMap"),
  },
  "CMD:deleteChatMessages": {
    who: "host",
    args: (s) => {
      const { id, timestamp } = chatOf(s.target);
      return [{ author: id, timestamp }];
    },
    ...same("chatinit"),
  },

  // --- Playback ---
  "CMD:host": {
    who: "anyone",
    args: () => [queued("new")],
    ...same(...HOSTED),
  },
  "CMD:play": {
    who: "anyone",
    before: (s) => s.host.emit("CMD:pause"),
    sender: ["REC:chat"],
    others: ["REC:play", "REC:chat"],
  },
  "CMD:pause": {
    who: "anyone",
    sender: ["REC:chat"],
    others: ["REC:pause", "REC:chat"],
  },
  "CMD:seek": {
    who: "anyone",
    args: () => [60],
    sender: ["REC:chat"],
    others: ["REC:seek", "REC:chat"],
  },
  "CMD:playbackRate": {
    who: "anyone",
    args: () => [1.5],
    ...same("REC:playbackRate", "REC:chat"),
  },
  "CMD:loop": { who: "anyone", args: () => [true], ...same("REC:loop") },
  // Goes out with everyone's position, once a second
  "CMD:ts": { who: "anyone", args: () => [50], ...same() },
  "CMD:duration": { who: "anyone", args: () => [5400], ...same() },
  "CMD:askHost": {
    who: "anyone",
    sender: ["REC:host", "REC:sponsorSegments", "REC:episodeSegments"],
    others: [],
  },
  "CMD:videoMeta": {
    who: "anyone",
    args: () => [{ url: SHOW, meta: NEXT_META }],
    ...same("REC:videoMeta"),
  },
  "CMD:playbackIssue": {
    who: "anyone",
    args: () => [{ reason: "HEVC isn't supported" }],
    ...same("REC:playbackIssue"),
  },
  "CMD:readyState": {
    who: "anyone",
    args: () => [{ ready: false, buffering: true, time: 12 }],
    ...same("REC:readyCheck", "REC:pause", "REC:seek"),
  },
  "CMD:readyCheckSkip": {
    who: "anyone",
    before: (s) =>
      s.target.emit("CMD:readyState", { ready: false, buffering: true }),
    ...same("REC:readyCheck", "REC:play"),
  },

  // --- The queue ---
  "CMD:playlistAdd": {
    who: "anyone",
    args: () => [queued("a")],
    ...same("playlist", "REC:chat"),
  },
  "CMD:playlistDelete": {
    who: "anyone",
    before: queueTwo,
    args: () => [{ index: 0, url: queued("a") }],
    ...same("playlist"),
  },
  "CMD:playlistMove": {
    who: "anyone",
    before: queueTwo,
    args: () => [{ index: 0, toIndex: 1, url: queued("a") }],
    ...same("playlist"),
  },
  "CMD:playlistPlay": {
    who: "anyone",
    before: queueTwo,
    args: () => [{ index: 1, url: queued("b") }],
    ...same("playlist", ...HOSTED),
  },
  "CMD:playlistNext": {
    who: "anyone",
    before: queueTwo,
    args: () => [SHOW],
    ...same("playlist", ...HOSTED),
  },

  // --- Subtitles ---
  "CMD:subtitle": {
    who: "anyone",
    args: () => [`/subtitle/${"a".repeat(64)}`],
    ...same("REC:subtitle"),
  },
  // The chat line follows once it stops changing
  "CMD:subtitleOffset": {
    who: "anyone",
    args: () => [0.5],
    sender: ["REC:chat"],
    others: ["REC:subtitleOffset", "REC:chat"],
  },
  "CMD:subtitleTiming": {
    who: "anyone",
    args: () => [{ offset: 1, scale: 1.04 }],
    sender: ["REC:chat"],
    others: ["REC:subtitleOffset", "REC:chat"],
  },
  "CMD:subtitleSync": {
    who: "anyone",
    before: (s) => s.host.emit("CMD:roomSettings", { autoSyncSubtitles: true }),
    args: () => [{ action: "claim", video: SHOW, key: "a".repeat(64) }],
    ...same("REC:subtitleSync"),
  },

  // --- Skipping, episodes, history ---
  "CMD:sponsorSkip": {
    who: "anyone",
    before: (s) => s.host.emit("CMD:host", YOUTUBE),
    args: () => [{ uuid: "sponsor1" }],
    ...same("REC:seek", "REC:sponsorSkip"),
  },
  "CMD:episodeSkip": {
    who: "anyone",
    before: describeShow,
    args: () => [{ id: "intro1", manual: true }],
    ...same("REC:seek", "REC:episodeSkip", "REC:chat"),
  },
  "CMD:nextEpisode": {
    who: "anyone",
    before: async (s) => {
      describeShow(s);
      s.host.emit("CMD:nextEpisode", {
        action: "offer",
        url: SHOW,
        time: 990,
        duration: 1000,
      });
    },
    args: () => [{ action: "playNow" }],
    // "Starting…", then the card is gone with the new video
    ...same("REC:nextEpisode", "REC:nextEpisode", ...HOSTED),
  },
  "CMD:episodePlay": {
    who: "anyone",
    before: describeShow,
    args: () => [{ id: NEXT_META.id, mode: "play" }],
    sender: [...HOSTED, "REC:episodePlay"],
    others: HOSTED,
  },
  "CMD:historyList": { who: "anyone", sender: ["REC:history"], others: [] },
  "CMD:historyPlay": {
    who: "anyone",
    before: watched,
    args: (s) => [entry(s)],
    ...same(...HOSTED),
  },
  "CMD:historyQueue": {
    who: "anyone",
    before: watched,
    args: (s) => [entry(s)],
    ...same("playlist", "REC:chat"),
  },
  "CMD:historyRemove": {
    who: "host",
    before: async (s) => {
      watched(s);
      await app.advance(1000);
      s.target.emit("CMD:historyList");
    },
    args: (s) => [entry(s)],
    // Only people who opened the list get its changes
    target: ["REC:history"],
    ...same(),
  },

  // --- Together ---
  "CMD:pick": {
    who: "anyone",
    before: queueTwo,
    args: () => [{ action: "start", types: ["movie"] }],
    // Gathering titles, then picking genres
    ...same("REC:chat", "REC:pick", "REC:pick"),
  },
  "CMD:watchlist": {
    who: "accounts",
    args: () => [{ action: "add", item: MOVIE }],
    sender: ["REC:watchlist"],
    others: [],
  },

  // --- Sharing and the call ---
  "CMD:joinScreenShare": {
    who: "anyone",
    args: () => [{ file: false }],
    ...same(...HOSTED, "roster"),
  },
  "CMD:leaveScreenShare": {
    who: "anyone",
    before: (s) => s.sender.emit("CMD:joinScreenShare", { file: false }),
    ...same("REC:host", "REC:videoMeta", "roster", "playlist"),
  },
  signalSS: {
    who: "anyone",
    args: (s) => [{ to: s.target.clientId, msg: "offer" }],
    sender: [],
    target: ["signalSS"],
    others: [],
  },
  "CMD:call": {
    who: "anyone",
    args: (s) => [
      { action: "join", session: sessionOf(s.sender), muted: true },
    ],
    ...same("REC:callState"),
    ghost: [],
  },
  "CMD:callSignal": {
    who: "anyone",
    before: (s) => inCall(s.sender, s.target, s.otherGuest),
    args: (s) => [
      {
        to: s.target.clientId,
        toSession: sessionOf(s.target),
        description: { type: "offer", sdp: "v=0" },
      },
    ],
    sender: [],
    target: ["REC:callSignal"],
    others: [],
  },
  "CMD:callModerate": {
    who: "host",
    before: (s) => inCall(s.sender, s.target, s.otherGuest),
    args: (s) => [{ action: "mute", clientId: s.target.clientId }],
    sender: [],
    target: ["REC:callModerated"],
    others: [],
  },

  // --- Room controls ---
  "CMD:roomSettings": {
    who: "host",
    args: () => [{ title: "Movie night" }],
    ...same("REC:roomSettings", "REC:chat"),
  },
  "CMD:schedule": {
    who: "host",
    args: () => [{ at: Date.now() + 3600_000, note: "Movie night" }],
    ...same("REC:schedule", "REC:chat"),
  },
  "CMD:roomPassword": {
    who: "host",
    args: () => [{ action: "regenerate" }],
    ...same("REC:chat", "REC:roomAccess", "roster"),
    // Their grant was for the old password
    otherGuest: ["REC:accessRevoked"],
    anyOrder: true,
  },
  "CMD:kickUser": {
    who: "host",
    args: (s) => [{ userToBeKicked: s.target.clientId }],
    ...same("roster"),
    target: ["kicked"],
  },
  "CMD:transferHost": {
    who: "host",
    args: (s) => [{ clientId: s.target.clientId }],
    ...same("roster", "REC:roomHost", "REC:roomAccess", "REC:chat"),
  },
  // People hear of each other leaving while everyone is disconnected (see `heard` below)
  "CMD:deleteRoom": { who: "host", ...same("REC:roomDeleted") },
};

/** People stay signed in for the whole file; every test gets its own room */
let browsers: Record<Exclude<Sender, "guest"> | "target", Browser>;
let hostId: string;

function stubLookups() {
  Room.sponsorBlock = {
    segments: async () => [
      { uuid: "sponsor1", category: "sponsor", start: 10, end: 40 },
    ],
  };
  Room.episodeSegments = {
    lookup: async (id: string) => ({
      segments:
        id === META.id
          ? [{ id: "intro1", kind: "intro", start: 30, end: 90 }]
          : [],
      noIntro: false,
    }),
  } as unknown as NonNullable<typeof Room.episodeSegments>;
  const url = queued("next");
  Room.nextEpisodeResolver = async () => ({
    kind: "found",
    meta: NEXT_META,
    thumbnail: null,
    url,
  });
  Room.episodeResolver = async () => ({
    kind: "found",
    meta: NEXT_META,
    name: "The Show",
    url,
  });
}

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({
    clock: true,
    config: { MAX_ROOMS_PER_USER: 0, GHOST_SPECTATE: true },
  });
  stubLookups();
  const host = await app.member("host");
  hostId = host.userId;
  browsers = {
    host,
    member: await app.member("member"),
    formerHost: await app.member("former"),
    target: await app.member("target"),
    owner: await app.owner(),
  };
});
afterAll(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const visible = { query: { visible: "1" } };

/** A room of `host`'s that plays SHOW, with everyone in it */
async function scene(as: Sender): Promise<Scene> {
  const creator = as === "formerHost" ? browsers.formerHost : browsers.host;
  const roomId = await app.createRoom(creator);
  const sender = await app.connect(
    as === "guest" ? await app.guest(roomId) : browsers[as],
    roomId,
    visible,
  );
  if (as === "formerHost") {
    const given = await browsers.owner.post(`/admin/rooms${roomId}/host`, {
      userId: hostId,
    });
    expect(given.status).toBe(200);
  }
  const host =
    as === "host" ? sender : await app.connect(browsers.host, roomId);
  const s: Scene = {
    roomId,
    sender,
    host,
    target: await app.connect(browsers.target, roomId),
    otherGuest: await app.connect(await app.guest(roomId), roomId),
    otherAccount:
      as === "host" ? await app.connect(browsers.member, roomId) : host,
    ghost: await app.connect(browsers.owner, roomId),
  };
  expect(s.ghost.got("REC:ghost")).toEqual([{ active: true }]);
  host.emit("CMD:host", SHOW);
  s.target.emit("CMD:chat", "hi");
  await app.advance(1100);
  return s;
}

const everyone = (s: Scene) => [
  ...new Set([
    s.sender,
    s.host,
    s.target,
    s.otherGuest,
    s.otherAccount,
    s.ghost,
  ]),
];

/** Sends the command; what everyone heard, by who they are in the scene */
async function send(s: Scene, event: string, as: Person = s.sender) {
  const command = TABLE[event];
  await command.before?.(s);
  // Past the chat lines that wait for changes to stop
  await app.advance(2000);
  const args = command.args?.(s) ?? [];
  const before = app.everything();
  everyone(s).forEach((p) => p.clear());
  as.emit(event, ...args);
  await app.advance(2000);
  return { before, args };
}

/** Everything a test may not have changed: watched time goes on by itself */
function unchanged(before: ReturnType<TestApp["everything"]>) {
  const now = app.everything();
  const still = (e: typeof now) => ({
    rooms: e.rooms,
    db: Object.fromEntries(
      Object.entries(e.db).filter(([name]) => !name.startsWith("usage")),
    ),
  });
  expect(still(now)).toEqual(still(before));
}

const allowed = (who: Command["who"], as: Sender) =>
  who === "anyone" ||
  (who === "accounts" ? as !== "guest" : as === "host" || as === "owner");

afterEach(async () => {
  // The room goes, so the next test's clock doesn't run its timers
  for (const room of [...app.ctx.rooms.values()]) {
    room.deleteRoom(null);
  }
  // A saved offset counts as chosen by hand for the same video in another room
  app.db.exec("DELETE FROM subtitle_offsets");
  await app.settle();
  app.people.length = 0;
});

it("every command a socket takes is in the table", async () => {
  for (const as of SENDERS) {
    const s = await scene(as);
    expect(app.commands(s.sender), as).toEqual(Object.keys(TABLE).sort());
    expect(app.commands(s.ghost)).toEqual([...GHOST_ALLOWED_EVENTS].sort());
  }
});

describe.each(Object.entries(TABLE))("%s", (event, command) => {
  it.each(SENDERS.filter((as) => allowed(command.who, as)))(
    "%s may, and the right people hear of it",
    async (as) => {
      const s = await scene(as);
      await send(s, event);
      const { others } = command;
      const heard = (p: Person) => {
        const events = p.events();
        return command.anyOrder
          ? events.sort()
          : events[0] === "REC:roomDeleted"
            ? events.filter((e) => e !== "roster")
            : events;
      };
      expect({
        sender: heard(s.sender),
        target: heard(s.target),
        otherGuest: heard(s.otherGuest),
        otherAccount: heard(s.otherAccount),
        ghost: heard(s.ghost),
      }).toEqual({
        sender: command.sender,
        target: command.target ?? others,
        otherGuest: command.otherGuest ?? others,
        otherAccount: command.otherAccount ?? others,
        ghost: command.ghost ?? others,
      });
    },
  );

  it
    .runIf(command.who !== "anyone")
    .each(SENDERS.filter((as) => !allowed(command.who, as)))(
    "%s may not, and nothing happens",
    async (as) => {
      const s = await scene(as);
      const { before } = await send(s, event);
      unchanged(before);
      expect(s.sender.heard()).toEqual(
        command.who === "host"
          ? [
              {
                event: "errorMessage",
                args: ["Only the room's host can do that."],
              },
            ]
          : [],
      );
      for (const p of everyone(s).filter((x) => x !== s.sender)) {
        expect(p.heard()).toEqual([]);
      }
    },
  );

  it("a ghost changes nothing and nobody notices", async () => {
    const s = await scene("member");
    const { before } = await send(s, event, s.ghost);
    unchanged(before);
    expect(s.ghost.events()).toEqual(
      GHOST_ALLOWED_EVENTS.has(event) ? command.sender : [],
    );
    for (const p of everyone(s).filter((x) => x !== s.ghost)) {
      expect(p.heard()).toEqual([]);
    }
  });
});

/** Junk that one of these commands could really mean something by */
const MEANS_SOMETHING: Record<string, unknown[]> = {
  "CMD:chat": ["junk"],
  "CMD:chatV2": ["junk"],
  "CMD:name": ["junk"],
  "CMD:picture": ["junk", ""],
  "CMD:subtitle": ["junk", ""],
  "CMD:host": ["junk", ""],
  "CMD:playlistAdd": ["junk"],
  // "" moves the queue on, whatever is playing
  "CMD:playlistNext": [""],
  "CMD:seek": [7],
  "CMD:ts": [7],
  "CMD:duration": [7],
  "CMD:playbackRate": [7],
  "CMD:subtitleOffset": [7],
  "CMD:loop": [true],
  // Anything but {file: true} is a screen
  "CMD:joinScreenShare": [7, true, "junk", {}, []],
  // Without an author or time it's the whole chat
  "CMD:deleteChatMessages": [7, true, "junk", {}, []],
};
const JUNK = [undefined, null, 7, true, "", "junk", {}, []];

describe("junk instead of what a command expects", () => {
  it.each(Object.keys(TABLE).filter((event) => TABLE[event].args))(
    "%s ignores it and nobody else hears a thing",
    async (event) => {
      const s = await scene("host");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await TABLE[event].before?.(s);
      await app.advance(2000);
      const before = app.everything();
      everyone(s).forEach((p) => p.clear());
      for (const junk of JUNK) {
        const meant = MEANS_SOMETHING[event] ?? [];
        if (!meant.some((m) => JSON.stringify(m) === JSON.stringify(junk))) {
          s.sender.emit(event, junk);
        }
      }
      await app.advance(2000);
      unchanged(before);
      for (const p of everyone(s).filter((x) => x !== s.sender)) {
        expect(p.heard()).toEqual([]);
      }
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    },
  );
});

it("a command that fails half-way is contained, and the next one works", async () => {
  const s = await scene("guest");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const resolver = Room.episodeResolver;
  Room.episodeResolver = () => Promise.reject(new Error("upstream broke"));
  describeShow(s);
  await app.settle();
  s.sender.emit("CMD:episodePlay", { id: NEXT_META.id, mode: "play" });
  s.sender.emit("CMD:chat", "still here");
  await app.settle();
  Room.episodeResolver = resolver;
  // An unhandled rejection would fail the run
  expect(warn).toHaveBeenCalledWith(
    "[%s] handler failed:",
    "CMD:episodePlay",
    expect.objectContaining({ message: "upstream broke" }),
  );
  warn.mockRestore();
  expect(s.target.got("REC:chat").at(-1)).toMatchObject({ msg: "still here" });
});

it("only a real platform owner or the host's account controls a room", async () => {
  const s = await scene("member");
  const room = app.room(s.roomId);
  const controls = (data: unknown) => room.canControl({ data } as never);
  expect(controls({ platformOwner: true })).toBe(true);
  expect(controls({ userId: hostId })).toBe(true);
  for (const data of [
    undefined,
    {},
    { platformOwner: "true" },
    { platformOwner: 1 },
    { userId: null },
    { userId: "other" },
  ]) {
    expect(controls(data), JSON.stringify(data)).toBe(false);
  }
  // A room without a host belongs to nobody, not to everybody without an account
  room.hostUserId = null;
  expect(controls({ userId: null })).toBe(false);
  expect(controls({})).toBe(false);
});

describe("what reaches one person only", () => {
  it("opening a saved title, on the device that asked", async () => {
    const s = await scene("member");
    const otherDevice = await app.connect(browsers.member, s.roomId);
    s.sender.emit("CMD:watchlist", { action: "add", item: MOVIE });
    await app.settle();
    // The list is the account's: both devices have it, nobody else
    const [item] = s.sender.last("REC:watchlist");
    expect(otherDevice.last("REC:watchlist")).toEqual([item]);
    everyone(s).forEach((p) => p.clear());
    otherDevice.clear();
    s.sender.emit("CMD:watchlist", { action: "open", id: item.id });
    await app.settle();
    expect(s.sender.events()).toEqual(["REC:watchlistOpen"]);
    for (const p of everyone(s).filter((x) => x !== s.sender)) {
      expect(p.heard()).toEqual([]);
    }
    expect(otherDevice.heard()).toEqual([]);
  });

  it("the platform owner's list never reaches their own ghost", async () => {
    const s = await scene("owner");
    expect(s.sender.got("REC:watchlist")).toHaveLength(1);
    s.sender.emit("CMD:watchlist", {
      action: "add",
      item: { ...MOVIE, catalogId: "tt0110912" },
    });
    await app.settle();
    expect(s.sender.got("REC:watchlist")).toHaveLength(2);
    expect(s.ghost.got("REC:watchlist")).toEqual([]);
  });

  it("the room's password, only to whoever controls the room", async () => {
    const s = await scene("member");
    const { password } = app.room(s.roomId).access;
    expect(password).toMatch(/\S{4,}/);
    for (const p of [s.sender, s.target, s.otherGuest]) {
      expect(JSON.stringify(p.log)).not.toContain(password);
      expect(p.got("REC:roomAccess")).toEqual([{ enabled: true }]);
    }
    for (const p of [s.host, s.ghost]) {
      expect(p.got("REC:roomAccess")).toEqual([{ enabled: true, password }]);
    }
  });
});

describe("who may connect", () => {
  const connects = (browser: Browser, roomId: string) =>
    app.connect(browser, roomId).then(
      () => "in",
      (e: Error) => e.message,
    );

  it("to a room, and to the main namespace", async () => {
    const s = await scene("guest");
    const kickedMember = await app.member("kicked");
    const kickedGuest = await app.guest(s.roomId);
    for (const browser of [kickedMember, kickedGuest]) {
      const { clientId } = await app.connect(browser, s.roomId);
      s.host.emit("CMD:kickUser", { userToBeKicked: clientId });
      await app.settle();
    }
    const disabled = await app.member("disabled");
    await browsers.owner.patch(`/admin/users/${disabled.userId}`, {
      disabled: true,
    });
    const loggedOut = await app.signIn("member");
    const cookies = new Map(loggedOut.cookies);
    await loggedOut.post("/logout");
    cookies.forEach((v, k) => loggedOut.cookies.set(k, v));
    const people: Record<string, [Browser, string, string]> = {
      signedOut: [app.browser(), "unauthorized", "unauthorized"],
      loggedOut: [loggedOut, "unauthorized", "unauthorized"],
      disabled: [disabled, "unauthorized", "unauthorized"],
      guest: [s.otherGuest.browser, "in", "unauthorized"],
      otherGuest: [
        await app.guest(await app.createRoom(browsers.host)),
        "unauthorized",
        "unauthorized",
      ],
      kickedGuest: [kickedGuest, "unauthorized", "unauthorized"],
      kickedMember: [kickedMember, "kicked", "in"],
      member: [browsers.member, "in", "in"],
      host: [browsers.host, "in", "in"],
      owner: [browsers.owner, "in", "in"],
    };
    for (const [who, [browser, room, main]] of Object.entries(people)) {
      const got = [
        await connects(browser, s.roomId),
        await connects(browser, ""),
      ];
      expect(got, who).toEqual([room, main]);
    }
  });

  it("in open mode: anyone, as the platform owner, and never as a ghost", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const open = await startApp({
      config: { ADMIN_PASSWORD: "", GHOST_SPECTATE: true },
    });
    const roomId = await open.createRoom(open.browser());
    const a = await open.connect(open.browser(), roomId);
    const b = await open.connect(open.browser(), roomId);
    expect(a.last("roster")).toHaveLength(2);
    expect(b.got("REC:ghost")).toEqual([]);
    expect(open.commands(b)).toEqual(Object.keys(TABLE).sort());
    b.emit("CMD:roomSettings", { title: "Anyone's" });
    await open.settle();
    expect(a.last("REC:roomSettings")).toMatchObject({ title: "Anyone's" });
    await open.close();
  });
});

// The room moves to another video, by every way it can: what starts over, what stays, what everyone hears and who the
// chat says it was.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const SHOW = "https://example.com/show.mkv";
const FILM = "https://example.com/film.mp4";
const QUEUED = "https://example.com/queued.mp4";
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

let app: TestApp;
let roomId: string;
let owner: Person;
let other: Person;
let room: Room;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  other = await app.connect(await app.guest(roomId), roomId);
  room = app.room(roomId);
  Room.nextEpisodeResolver = async () => ({
    kind: "found",
    meta: NEXT_META,
    thumbnail: null,
    url: NEXT,
  });
  Room.episodeResolver = async () => ({
    kind: "found",
    meta: NEXT_META,
    name: "The Show · Three",
    url: NEXT,
  });
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

interface Way {
  /** Gets the room ready for it */
  before?: () => void | Promise<void>;
  go: () => void | Promise<unknown>;
  video: string;
  meta?: VideoMeta;
  /** The chat line's command; `by` whether it has a person */
  line: string | null;
  by?: () => Person | null;
  /** Events besides the usual ones, as [before REC:tsMap/REC:host, after the chat line] */
  first?: string[];
  last?: string[];
  /** What only the person who did it hears at the end */
  reply?: string[];
  start?: number;
  /** What's left of the queue, which had QUEUED in it */
  queue?: string[];
}

const nowPlaying = { line: "nowPlaying", by: () => null };
const WAYS: Record<string, Way> = {
  "someone plays a link": {
    go: () => other.emit("CMD:host", FILM),
    video: FILM,
    line: "host",
  },
  "the queue's next, when the video ends": {
    go: () => other.emit("CMD:playlistNext", SHOW),
    video: QUEUED,
    ...nowPlaying,
    first: ["playlist"],
    queue: [],
  },
  "someone plays a queued video": {
    go: () => other.emit("CMD:playlistPlay", { index: 0, url: QUEUED }),
    video: QUEUED,
    line: "host",
    first: ["playlist"],
    queue: [],
  },
  "the next episode starts by itself": {
    before: async () => {
      owner.emit("CMD:playlistDelete", { index: 0, url: QUEUED });
      owner.emit("CMD:loop", false);
      owner.emit("CMD:nextEpisode", {
        action: "offer",
        url: SHOW,
        time: 985,
        duration: 1000,
      });
    },
    go: () => other.emit("CMD:nextEpisode", { action: "ended", url: SHOW }),
    video: NEXT,
    meta: NEXT_META,
    ...nowPlaying,
    first: ["REC:nextEpisode", "REC:nextEpisode"],
    queue: [],
  },
  "someone starts the next episode now": {
    before: async () => {
      owner.emit("CMD:playlistDelete", { index: 0, url: QUEUED });
      owner.emit("CMD:loop", false);
      owner.emit("CMD:nextEpisode", {
        action: "offer",
        url: SHOW,
        time: 985,
        duration: 1000,
      });
    },
    go: () => other.emit("CMD:nextEpisode", { action: "playNow" }),
    video: NEXT,
    meta: NEXT_META,
    line: "host",
    first: ["REC:nextEpisode", "REC:nextEpisode"],
    queue: [],
  },
  "an episode from the list": {
    go: () => other.emit("CMD:episodePlay", { id: NEXT_META.id, mode: "play" }),
    video: NEXT,
    meta: NEXT_META,
    line: "host",
    reply: ["REC:episodePlay"],
  },
  "something from the history, where it was left": {
    before: async () => {
      owner.emit("CMD:host", FILM);
      owner.emit("CMD:seek", 300);
      owner.emit("CMD:host", SHOW);
      await app.settle();
      await dirty();
    },
    go: () => {
      const { id } = app.db
        .prepare("SELECT id FROM history WHERE url = ?")
        .get(FILM)!;
      other.emit("CMD:historyPlay", { id });
    },
    video: FILM,
    line: "host",
    start: 300,
  },
  "someone's Watch later link": {
    go: async () => {
      owner.emit("CMD:watchlist", { action: "addLink", url: FILM });
      await app.settle();
      const [item] = owner.last("REC:watchlist");
      other.clear();
      owner.emit("CMD:watchlist", { action: "play", id: item.id });
    },
    video: FILM,
    line: "host",
    by: () => owner,
  },
  "the same video again": {
    go: () => other.emit("CMD:host", SHOW),
    video: SHOW,
    line: "host",
  },
  "someone shares their screen": {
    go: () => other.emit("CMD:joinScreenShare", { file: false }),
    get video() {
      return "screenshare://" + other.clientId;
    },
    line: "host",
    last: ["roster"],
  },
  "someone shares a file": {
    go: () => other.emit("CMD:joinScreenShare", { file: true }),
    get video() {
      return "fileshare://" + other.clientId;
    },
    line: "host",
    last: ["roster"],
  },
  "someone stops it": {
    go: () => other.emit("CMD:host", ""),
    video: "",
    line: "host",
  },
  "the sharer stops sharing, and the queue goes on": {
    before: async () => {
      other.emit("CMD:joinScreenShare", { file: false });
      await app.settle();
      await dirty();
    },
    go: () => other.emit("CMD:leaveScreenShare"),
    video: QUEUED,
    ...nowPlaying,
    // The stop, then the queue's next
    first: ["REC:host", "REC:videoMeta", "roster", "playlist"],
    queue: [],
  },
};

/** Everything about the current video set to something else than what a new one starts with */
async function dirty() {
  for (const [event, arg] of [
    ["CMD:videoMeta", { url: SHOW, meta: META }],
    ["CMD:subtitle", "/subtitle/abc"],
    ["CMD:subtitleTiming", { offset: 2, scale: 1.04 }],
    ["CMD:playbackRate", 1.5],
    ["CMD:loop", true],
    ["CMD:seek", 120],
  ] as const) {
    owner.emit(event, arg);
  }
  await app.advance(3000);
  for (const p of [owner, other]) {
    p.emit("CMD:ts", 125);
    p.emit("CMD:readyState", { ready: true, buffering: false });
  }
  owner.emit("CMD:pause");
  await app.settle();
}

describe.each(Object.entries(WAYS))("%s", (_name, way) => {
  beforeEach(async () => {
    owner.emit("CMD:name", "Alex");
    owner.emit("CMD:roomSettings", { title: "Movie night", readyCheck: false });
    owner.emit("CMD:schedule", { at: Date.now() + 3600_000 });
    owner.emit("CMD:host", SHOW);
    owner.emit("CMD:playlistAdd", QUEUED);
    owner.emit("CMD:chat", "hello");
    owner.emit("CMD:call", {
      action: "join",
      session: owner.clientId,
      muted: true,
    });
    await app.settle();
    await dirty();
    await way.before?.();
    await app.settle();
  });

  it("starts the video over and keeps the room", async () => {
    const before = app.everything().rooms[roomId];
    await way.go();
    await app.settle();
    const after = app.everything().rooms[roomId];
    expect(after).toMatchObject({
      video: way.video,
      videoTS: way.start ?? 0,
      videoMeta: way.meta ?? null,
      paused: false,
      subtitle: "",
      playbackRate: 1,
      loop: false,
      // Only the episode that had it keeps its subtitle timing
      subtitleOffset: 0,
      subtitleScale: 1,
      tsMap: {},
      nextEpisode: { state: "none" },
      readyCheck: { active: false },
      duration: null,
    });
    expect(after.playlist.map((v: PlaylistVideo) => v.url)).toEqual(
      way.queue ?? [QUEUED],
    );
    for (const key of [
      "nameMap",
      "roomSettings",
      "access",
      "hostUserId",
      "schedule",
      "names",
      "call",
      "pick",
    ]) {
      expect(after[key], key).toEqual(before[key]);
    }
    expect(after.chat.slice(0, before.chat.length)).toEqual(before.chat);
  });

  it("tells everyone the same, with who it was", async () => {
    owner.clear();
    other.clear();
    await way.go();
    await app.settle();
    const expected = [
      ...(way.first ?? []),
      "REC:host",
      "REC:videoMeta",
      ...(way.line ? ["REC:chat"] : []),
      "roster",
      ...(way.last ?? []),
    ];
    expect(other.events()).toEqual([...expected, ...(way.reply ?? [])]);
    expect(owner.events().filter((e) => e !== "REC:watchlist")).toEqual(
      expected,
    );
    expect(other.last("REC:host")).toEqual(room.getHostState());
    expect(other.last("REC:videoMeta")).toEqual(way.meta ?? null);
    const by = way.by ? way.by() : other;
    expect(other.last("REC:chat")).toMatchObject({
      id: by ? by.clientId : "",
      cmd: way.line,
    });
    // The position reports were about the old video
    expect(other.got("REC:tsMap")[0]).toEqual({});
  });
});

describe("the old video's leftovers", () => {
  it("a late position, or a late end, doesn't move the new one", async () => {
    owner.emit("CMD:host", SHOW);
    await app.advance(1100);
    owner.emit("CMD:playlistAdd", QUEUED);
    owner.emit("CMD:host", FILM);
    other.emit("CMD:ts", 5000);
    other.emit("CMD:playlistNext", SHOW);
    other.emit("CMD:nextEpisode", { action: "ended", url: SHOW });
    await app.settle();
    expect(room).toMatchObject({ video: FILM, videoTS: 0, tsMap: {} });
    expect(room.playlist).toHaveLength(1);
    await app.advance(1100);
    other.emit("CMD:ts", 1);
    await app.settle();
    expect(room.videoTS).toBe(1);
  });

  it("its metadata isn't attached to the new one", async () => {
    owner.emit("CMD:host", SHOW);
    owner.emit("CMD:host", FILM);
    other.emit("CMD:videoMeta", { url: SHOW, meta: META });
    await app.settle();
    expect(room.videoMeta).toBeNull();
    expect(owner.last("REC:videoMeta")).toBeNull();
  });

  it("a subtitle offset that wasn't announced yet stays unsaid", async () => {
    owner.emit("CMD:host", SHOW);
    owner.emit("CMD:subtitleOffset", 3);
    await app.settle();
    owner.emit("CMD:host", FILM);
    await app.advance(3000);
    expect(other.lines().map(([, cmd]) => cmd)).toEqual(["host", "host"]);
  });

  it("a ready check ends without playing the new video twice", async () => {
    owner.emit("CMD:host", SHOW);
    await app.advance(1100);
    other.emit("CMD:readyState", { ready: false, buffering: true });
    await app.settle();
    expect(room.paused).toBe(true);
    other.clear();
    owner.emit("CMD:host", FILM);
    await app.settle();
    expect(other.events()).toEqual([
      "REC:readyCheck",
      "REC:host",
      "REC:videoMeta",
      "REC:chat",
      "roster",
    ]);
    expect(other.last("REC:readyCheck")).toEqual({
      active: false,
      waitingFor: [],
      outcome: "cancelled",
    });
    expect(room.paused).toBe(false);
    // Nobody is in the cooldown of the old video's check
    await app.advance(1100);
    other.emit("CMD:readyState", { ready: false, buffering: true });
    await app.settle();
    expect(room.readyCheck.isActive()).toBe(true);
  });

  it("a link that's far too long changes nothing", async () => {
    owner.emit("CMD:host", SHOW);
    await app.settle();
    other.clear();
    owner.emit("CMD:host", FILM + "?" + "x".repeat(50_000));
    await app.settle();
    expect(room.video).toBe(SHOW);
    expect(other.heard()).toEqual([]);
  });
});

describe("the intro", () => {
  beforeEach(async () => {
    owner.emit("CMD:roomSettings", { skipIntro: true, skipIntroFallback: 85 });
    await app.advance(2000);
    other.clear();
  });

  it("is skipped from the start, for everyone", async () => {
    owner.emit("CMD:host", SHOW);
    await app.settle();
    expect(other.events()).toEqual([
      "REC:host",
      "REC:videoMeta",
      "REC:introSkip",
      "REC:chat",
      "roster",
    ]);
    expect(other.last("REC:host").videoTS).toBe(85);
    expect(other.last("REC:introSkip")).toEqual({ seconds: 85 });
  });

  it("isn't when the video turns out to be too short, or for a share", async () => {
    owner.emit("CMD:host", SHOW);
    await app.settle();
    other.clear();
    owner.emit("CMD:duration", 60);
    await app.settle();
    expect(other.heard()).toEqual([
      { event: "REC:introSkip", args: [null] },
      { event: "REC:seek", args: [0] },
      { event: "REC:play", args: [SHOW] },
    ]);
    expect(room.videoTS).toBe(0);
    other.clear();
    owner.emit("CMD:joinScreenShare", { file: false });
    await app.settle();
    expect(other.last("REC:host").videoTS).toBe(0);
    expect(other.got("REC:introSkip")).toEqual([]);
  });
});

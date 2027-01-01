// What a room keeps: every saved field goes through the real commands, the database and back, both when an idle room
// unloads and when the server restarts. A new field of Room (or of its saved JSON) fails a test until it's listed
// here as saved or as memory only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const SHOW = "https://example.com/show.mkv";
const QUEUED = "https://example.com/queued.mp4";
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt0903747:1:2",
  imdbId: "tt0903747",
  season: 1,
  episode: 2,
  title: "The Show",
  episodeTitle: "Two",
  poster: "https://example.com/poster.jpg",
  bingeGroup: "group",
};

/** Room's fields that are lost when it unloads, on purpose */
const MEMORY_ONLY = [
  // Who is connected right now, and their reports
  "roster",
  "socketIdMap",
  "tsMap",
  "lastTsMap",
  "call",
  "callPeople",
  "callExpiryTimer",
  // A speed held with Space (the saved speed is the one from before), and a share's sharer who dropped out
  "rateHold",
  "sharerGoneSince",
  // Around the current video: looked up again, or about people who are gone
  "readyCheck",
  "introSkip",
  "sponsor",
  "episodes",
  "subtitleSync",
  "nextEpisode",
  "pick",
  "ignoreEnded",
  "ignoreTsUntil",
  "hostChanges",
  "episodePlays",
  "queueTurn",
  // Waiting chat lines and broadcasts
  "subtitleOffsetChatTimer",
  "settingsChat",
  "historyBroadcastTimer",
  // Rate limits
  "floodLimits",
  "issueLimiter",
  "settingsLimiter",
  "scheduleLimiter",
  "historyLimiter",
  "sponsorLimiter",
  "watchlistLimiter",
  "episodeLimiter",
  "callCommandLimiter",
  "callSignalLimiter",
  "episodePlayLimiter",
  // The object itself
  "roomId",
  "io",
  "db",
  "history",
  "usage",
  "tsInterval",
  "loadedAt",
  "destroyed",
  "quiet",
  // A column of its own (see the tests about activity)
  "lastUpdateTime",
];

let app: TestApp;
let roomId: string;
let host: Person;
let guest: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({
    clock: true,
    file: true,
    // So the video counts as an AIOStreams one
    config: {
      AIOSTREAMS_MANIFEST_URL:
        "https://aio.example.com/uuid/blob/manifest.json",
    },
  });
  const sam = await app.member("sam");
  roomId = await app.createRoom(sam);
  host = await app.connect(sam, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  await fill();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** Every saved field gets a value that no new room has */
async function fill() {
  Room.isAioStream = (url) => url === SHOW;
  for (const [event, arg] of [
    ["CMD:name", "Sam"],
    ["CMD:picture", "https://example.com/sam.png"],
    [
      "CMD:roomSettings",
      {
        title: "Movie night",
        readyCheck: false,
        nextEpisodeOffset: 40,
        autoSyncSubtitles: true,
        skipIntro: true,
        skipIntroFallback: 85,
        sponsorBlock: ["intro"],
        notifications: true,
      },
    ],
    ["CMD:host", SHOW],
    ["CMD:videoMeta", { url: SHOW, meta: META }],
    ["CMD:subtitle", "/subtitle/abc"],
    ["CMD:subtitleTiming", { offset: 1.5, scale: 1.04 }],
    ["CMD:playbackRate", 1.25],
    ["CMD:loop", true],
    ["CMD:seek", 600.5],
    ["CMD:playlistAdd", { url: QUEUED, name: "Queued", meta: META }],
    ["CMD:schedule", { at: Date.now() + 48 * 3600_000, note: "Pizza" }],
    ["CMD:chat", "hello"],
    ["CMD:pause", undefined],
    ["CMD:roomPassword", { action: "set", password: "open sesame" }],
  ] as const) {
    host.emit(event, arg);
    await app.advance(10);
  }
  // The new password cut the guest off; this one gets kicked
  guest = await app.connect(await app.guest(roomId), roomId);
  host.emit("CMD:kickUser", { userToBeKicked: guest.clientId });
  const { id, timestamp } = app
    .room(roomId)
    .chat.find((m) => m.msg === "hello")!;
  host.emit("CMD:addReaction", {
    value: "🎉",
    msgId: id,
    msgTimestamp: timestamp,
  });
  await app.advance(2000);
}

/** The saved fields and what each holds in the filled room */
const SAVED: Record<string, () => unknown> = {
  video: () => SHOW,
  videoTS: () => 600.5,
  subtitle: () => "/subtitle/abc",
  playbackRate: () => 1.25,
  paused: () => true,
  loop: () => true,
  subtitleOffset: () => 1.5,
  subtitleScale: () => 1.04,
  videoMeta: () => META,
  videoIsAioStream: () => true,
  playlist: () => [
    {
      name: "Queued",
      channel: "Movies & Shows",
      duration: 0,
      url: QUEUED,
      type: "file",
      meta: META,
    },
  ],
  chat: () =>
    expect.arrayContaining([
      expect.objectContaining({
        id: host.clientId,
        msg: "hello",
        reactions: { "🎉": [host.clientId] },
      }),
    ]),
  nameMap: () => ({ [host.clientId]: "Sam" }),
  pictureMap: () => ({ [host.clientId]: "https://example.com/sam.png" }),
  roomSettings: () => ({
    title: "Movie night",
    readyCheck: false,
    nextEpisodeOffset: 40,
    autoSyncSubtitles: true,
    skipIntro: true,
    skipIntroFallback: 85,
    sponsorBlock: ["intro"],
    notifications: true,
  }),
  access: () => ({
    password: "open sesame",
    enabled: true,
    epoch: 1,
    revoked: [expect.any(String)],
  }),
  hostUserId: () => (host.browser as unknown as { userId: string }).userId,
  schedule: () => ({ at: expect.any(Number), note: "Pizza" }),
};

it("every field of a room is either saved or listed as memory only", () => {
  const room = app.room(roomId);
  const fields = Object.entries(room)
    .filter(([, value]) => typeof value !== "function")
    .map(([name]) => name);
  const missing = fields.filter(
    (f) => !(f in SAVED) && !MEMORY_ONLY.includes(f),
  );
  expect(missing).toEqual([]);
  expect(Object.keys(JSON.parse(room.serialize())).sort()).toEqual(
    Object.keys(SAVED).sort(),
  );
});

it("the filled room has something in every saved field", () => {
  const empty = JSON.parse(
    new Room(app.ctx.io, app.db, "/empty-room").serialize(),
  );
  const filled = JSON.parse(app.room(roomId).serialize());
  for (const [field, value] of Object.entries(SAVED)) {
    expect(filled[field], field).toEqual(value());
    expect(filled[field], field).not.toEqual(empty[field]);
  }
  app.ctx.io._nsps.get("/empty-room")!.removeAllListeners();
});

describe.each(["unloaded after hours without anyone", "restarted"])(
  "%s",
  (how) => {
    const reload = async () => {
      if (how === "restarted") {
        app = await app.restart();
      } else {
        await app.unload(roomId);
      }
    };

    it("the room comes back as it was, and a joiner gets all of it", async () => {
      const before = JSON.parse(app.room(roomId).serialize());
      const sam = host.browser.cookies;
      await reload();
      expect(app.ctx.rooms.has(roomId)).toBe(false);
      const browser = app.browser();
      sam.forEach((v, k) => browser.cookies.set(k, v));
      const back = await app.connect(browser, roomId);
      const room = app.room(roomId);
      expect(JSON.parse(room.serialize())).toEqual(before);
      for (const [field, value] of Object.entries(SAVED)) {
        expect((room as any)[field], field).toEqual(value());
      }
      expect(back.last("REC:host")).toEqual({
        video: SHOW,
        videoTS: 600.5,
        subtitle: "/subtitle/abc",
        playbackRate: 1.25,
        paused: true,
        loop: true,
        subtitleOffset: 1.5,
        subtitleScale: 1.04,
      });
      expect(back.last("chatinit")).toEqual(before.chat);
      expect(back.last("playlist")).toEqual(before.playlist);
      expect(back.last("REC:roomHost")).toEqual({
        isHost: true,
        canControl: true,
      });
      expect(back.last("REC:roomAccess").password).toBe("open sesame");
      expect(back.last("REC:schedule")).toEqual(before.schedule);
    });

    it("guests keep their access, and who was kicked stays out", async () => {
      const friend = await app.guest(roomId);
      const cookies = [friend, guest.browser].map((b) => new Map(b.cookies));
      await reload();
      const [friendAgain, kickedAgain] = cookies.map((c) => {
        const b = app.browser();
        c.forEach((v, k) => b.cookies.set(k, v));
        return b;
      });
      await app.connect(friendAgain, roomId);
      await expect(app.connect(kickedAgain, roomId)).rejects.toThrow(
        "unauthorized",
      );
      expect((await kickedAgain.post(`/rooms${roomId}/join`)).json).toEqual({
        error: "kicked",
      });
    });
  },
);

it("a change just before the last person leaves is kept when the room unloads", async () => {
  app.ctx.persist();
  host.emit("CMD:chat", "last words");
  host.emit("CMD:seek", 777);
  await app.settle();
  await app.leave(host);
  expect(app.saved(roomId).videoTS).toBe(600.5);
  await app.unload(roomId);
  expect(app.saved(roomId).videoTS).toBe(777);
  expect(app.room(roomId).chat.some((m) => m.msg === "last words")).toBe(true);
});

it("a crash loses nothing that was saved within the last second", async () => {
  host.emit("CMD:chat", "saved");
  host.emit("CMD:seek", 700);
  await app.settle();
  app.ctx.persist();
  host.emit("CMD:chat", "too late");
  await app.settle();
  app = await app.restart({ crash: true });
  const room = app.room(roomId);
  expect(room.videoTS).toBe(700);
  const said = room.chat.filter((m) => !m.cmd).map((m) => m.msg);
  expect(said).toEqual(["hello", "saved"]);
});

it("only people with messages in the chat keep their name", async () => {
  const quiet = await app.connect(await app.guest(roomId), roomId);
  quiet.emit("CMD:name", "Quiet");
  quiet.emit("CMD:picture", "https://example.com/quiet.png");
  await app.settle();
  app.ctx.persist();
  expect(app.room(roomId).nameMap[quiet.clientId]).toBe("Quiet");
  expect(app.saved(roomId).nameMap).toEqual({ [host.clientId]: "Sam" });
  expect(Object.keys(app.saved(roomId).pictureMap)).toEqual([host.clientId]);
});

it("a failing save is logged without the room, and the next one works", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  app.db.exec(
    "CREATE TRIGGER full BEFORE UPDATE ON rooms BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  host.emit("CMD:seek", 1);
  await app.settle();
  app.ctx.persist();
  expect(warn).toHaveBeenCalledWith(
    "failed to save room %s:",
    roomId,
    expect.objectContaining({ message: "disk full" }),
  );
  expect(host.socket.connected).toBe(true);
  app.db.exec("DROP TRIGGER full");
  app.ctx.persist();
  expect(app.saved(roomId).videoTS).toBe(1);
});

describe("rooms saved by older versions", () => {
  /** Rewrites the saved JSON, as if an older version had written it, and loads it */
  async function loadOld(change: (data: any) => void) {
    await app.unload(roomId);
    const data = app.saved(roomId);
    change(data);
    app.db
      .prepare("UPDATE rooms SET data = ? WHERE roomId = ?")
      .run(JSON.stringify(data), roomId);
    return app.room(roomId);
  }

  it("with only a video, get today's defaults and a password, saved at once", async () => {
    const room = await loadOld((data) => {
      for (const key of Object.keys(data)) {
        if (key !== "video" && key !== "videoTS") {
          delete data[key];
        }
      }
    });
    const { access, hostUserId, ...rest } = JSON.parse(room.serialize());
    expect(rest).toEqual({
      video: SHOW,
      videoTS: 600.5,
      subtitle: "",
      playbackRate: 1,
      paused: false,
      chat: [],
      nameMap: {},
      pictureMap: {},
      playlist: [],
      loop: false,
      subtitleOffset: 0,
      subtitleScale: 1,
      videoMeta: null,
      // Asked again: AIOStreams handed this URL out
      videoIsAioStream: true,
      roomSettings: new Room(app.ctx.io, app.db, "/fresh").roomSettings,
      schedule: null,
    });
    expect(hostUserId).toBe("owner");
    expect(access).toMatchObject({ enabled: true, epoch: 0, revoked: [] });
    expect(access.password.length).toBeGreaterThan(8);
    expect(app.saved(roomId).access).toEqual(access);
  });

  it("with a password but no on/off switch stay locked", async () => {
    const room = await loadOld((data) => {
      data.access = { password: "old password" };
    });
    expect(room.access.enabled).toBe(true);
    expect((await app.browser().post(`/rooms${roomId}/join`)).status).toBe(401);
    const joined = await app
      .browser()
      .post(`/rooms${roomId}/join`, { password: "old password" });
    expect(joined.status).toBe(200);
  });

  it("with damaged settings, timing or schedule get valid ones", async () => {
    const room = await loadOld((data) => {
      data.roomSettings = { title: 5, readyCheck: "yes", skipIntro: true };
      data.subtitleOffset = "soon";
      data.subtitleScale = 40;
      data.schedule = { at: "tomorrow" };
      data.watchlist = [{ id: "old" }];
    });
    expect(room).toMatchObject({
      subtitleOffset: 0,
      subtitleScale: 1,
      schedule: null,
    });
    expect(room.roomSettings).toMatchObject({ title: "", readyCheck: true });
  });
});

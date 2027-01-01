// A room that plays an AIOStreams link on a fully configured server: what every kind of person can fetch or receives,
// and what is logged, holds none of the server's keys, and shows the link nowhere but to the players.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  MEMBER_PASSWORD,
  OWNER_PASSWORD,
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

/** Never leave the server, for anyone */
const KEYS = {
  manifest: "CONFIGSECRET",
  session: "SESSIONSECRET",
  youtube: "YOUTUBEKEY",
  turn: "TURNTOKEN",
  subtitles: "SUBTITLEKEY",
  ownerPassword: OWNER_PASSWORD,
  memberPassword: MEMBER_PASSWORD,
  hashes: "scrypt$",
};
const STREAM =
  "https://aio.example.com/api/v1/debrid/playback/STREAMSECRET/Big.Movie.2020.mkv#wp-name=Big%20Movie";
const NEXT =
  "https://aio.example.com/api/v1/debrid/playback/STREAMSECRET2/Next.Movie.mkv#wp-name=Next%20Movie";

let app: TestApp;
let roomId: string;
let owner: Browser;
let sam: Browser & { userId: string };
let guest: Browser;
let people: Record<"owner" | "sam" | "guest", Person>;
let logs: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  logs = (["log", "warn", "error", "info"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  // Every integration is down, so its error handling runs too
  vi.stubGlobal("fetch", async (url: unknown) => {
    // Like the real one, which never names the URL; the others mustn't log one even if it did
    throw new TypeError(
      String(url).includes("googleapis.com")
        ? "fetch failed"
        : `connect failed for ${String(url)}`,
    );
  });
  app = await startApp({
    config: {
      AIOSTREAMS_MANIFEST_URL: `https://aio.example.com/stremio/u/${KEYS.manifest}/manifest.json`,
      SESSION_SECRET: KEYS.session,
      YOUTUBE_API_KEY: KEYS.youtube,
      CF_TURN_KEY_ID: "turn-id",
      CF_TURN_API_TOKEN: KEYS.turn,
      OPENSUBTITLES_KEY: KEYS.subtitles,
    },
  });
  // The harness turns YouTube off: on again, with the key
  setYoutubeClient({
    apiKey: KEYS.youtube,
    fetchFn: (url) => fetch(url),
  });
  owner = await app.owner();
  sam = await app.member("sam");
  roomId = await app.createRoom(sam);
  guest = await app.guest(roomId);
  people = {
    sam: await app.connect(sam, roomId),
    guest: await app.connect(guest, roomId),
    owner: await app.connect(owner, roomId),
  };
  people.sam.emit("CMD:host", STREAM);
  people.sam.emit("CMD:playlistAdd", { url: NEXT, name: "Next Movie" });
  await app.settle();
  people.sam.emit("CMD:duration", 5000);
  people.sam.emit("CMD:seek", 600);
  people.guest.emit("CMD:chat", "hello");
  people.guest.emit("CMD:historyList");
  await app.settle();
});
afterEach(async () => {
  await stopApps();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const found = (text: string) =>
  Object.entries(KEYS).flatMap(([name, v]) => (text.includes(v) ? [name] : []));
const logged = () =>
  logs
    .flatMap((l) => l.mock.calls.flat())
    .map((a) => (a instanceof Error ? a.stack : String(a)))
    .join("\n");

const routes = () => [
  "/session",
  "/account",
  `/rooms${roomId}/info`,
  "/rooms/mine",
  "/history",
  "/history/series",
  "/watchlist",
  "/iceServers",
  "/searchSubtitles/status",
  "/searchSubtitles?title=x",
  "/downloadSubtitles?file_id=1",
  "/youtube?q=cats",
  "/youtubePlaylist/PLx",
  "/addon/search?q=matrix",
  "/addon/streams/movie/tt0111161",
  "/explore",
  `/rooms${roomId}/download`,
  "/proxy/a.m3u8?host=cdn.example.com",
  "/admin/overview",
  "/admin/users",
  "/admin/invites",
  "/admin/rooms",
  "/admin/usage?range=7d&by=room",
  "/admin/usage/summary?range=7d&tz=0",
  `/admin/usage/room${roomId}?range=7d&tz=0`,
  "/admin/activity",
  "/admin/health",
];

describe("the server's keys and the stream's link", () => {
  it.each(["nobody", "guest", "sam", "owner"] as const)(
    "aren't in any answer to %s",
    async (who) => {
      const browser = { nobody: app.browser(), guest, sam, owner }[who];
      let ok = 0;
      for (const path of routes()) {
        const r = await browser.get(path);
        const text = JSON.stringify([...r.headers]) + r.text;
        expect([path, found(text)]).toEqual([path, []]);
        expect([path, text.includes("STREAMSECRET")]).toEqual([path, false]);
        ok += r.status === 200 ? 1 : 0;
      }
      expect(ok).toBeGreaterThan(who === "owner" ? 15 : 1);
    },
  );

  it("aren't in an integration's check on the admin page either", async () => {
    const { integrations } = (await owner.get("/admin/health")).json;
    for (const { id } of integrations) {
      const r = await owner.post(`/admin/health/test/${id}`);
      expect([id, found(r.text)]).toEqual([id, []]);
      expect(r.text).not.toMatch(/https?:|example\.com/);
    }
  });

  it("aren't logged, nor kept in usage or the activity log", async () => {
    for (const path of routes()) {
      await owner.get(path);
    }
    await owner.delete(`/rooms${roomId}`);
    expect(logged()).not.toBe("");
    expect(found(logged())).toEqual([]);
    expect(logged()).not.toMatch(/STREAMSECRET|wp-name/);
    for (const table of ["usage_sessions", "usage_plays", "audit_events"]) {
      const rows = app.db.prepare(`SELECT * FROM ${table}`).all();
      expect(rows.length).toBeGreaterThan(0);
      expect(JSON.stringify(rows)).not.toMatch(
        /STREAMSECRET|CONFIGSECRET|https?:/,
      );
    }
  });
});

describe("over the socket", () => {
  it("nobody receives a key", () => {
    for (const [who, person] of Object.entries(people)) {
      expect([who, found(JSON.stringify(person.log))]).toEqual([who, []]);
    }
  });

  it("the room's password goes to the host and the platform owner only", () => {
    const { password } = app.room(roomId).access;
    const has = (p: Person) => JSON.stringify(p.log).includes(password);
    expect(has(people.sam)).toBe(true);
    expect(has(people.owner)).toBe(true);
    expect(has(people.guest)).toBe(false);
    expect(logged()).not.toContain(password);
  });

  it("the link is only in what plays it: lists and titles have the name", () => {
    const withLink = new Set(
      people.guest.log
        .filter((e) => JSON.stringify(e.args).includes("STREAMSECRET"))
        .map((e) => e.event),
    );
    expect([...withLink].sort()).toEqual(["REC:chat", "REC:host", "playlist"]);
    const history = people.guest.last("REC:history");
    expect(JSON.stringify(history)).toContain("Big Movie");
  });
});

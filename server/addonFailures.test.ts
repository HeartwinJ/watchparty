// The source picker's requests (/addon/*) on the real server, for a member and a room's guest, while the add-on servers
// work, fail, hang or answer nonsense: what the browser is told, what it may keep, and that the AIOStreams address with
// its credentials is nowhere. Each route's answers are in addons/routes.test.ts.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  serveShow,
  SHOW_ID,
  SITES,
} from "./test/outside.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Reply,
  type TestApp,
} from "./test/harness.ts";

const STREAMS = `/addon/streams/series/${SHOW_ID}:1:1`;
const META = `/addon/meta/series/${SHOW_ID}`;
const NEXT = `/addon/next/series/${SHOW_ID}:1:1`;
const SEARCH = "/addon/search?q=example";

let app: TestApp;
let outside: Outside;
let member: Browser;
let guest: Browser;
let logs: ReturnType<typeof vi.spyOn>[];

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  outside = outsideWorld();
  app = await startApp({ clock: true, config: OUTSIDE_CONFIG });
  member = await app.member("sam");
  const roomId = await app.createRoom(member);
  guest = await app.guest(roomId);
});
beforeEach(() => {
  logs = (["log", "warn", "error"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  serveShow(outside);
  outside.serve(SITES.kitsu, { metas: [] });
});
afterEach(async () => {
  for (const log of logs) {
    log.mockRestore();
  }
  await app.jump(25 * 3600_000);
  outside.forget();
});
afterAll(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

const logged = () =>
  logs.flatMap((l) =>
    l.mock.calls.map((c: unknown[]) => c.map(String).join(" ")),
  );
const expectFailure = (reply: Reply, status: number, error: string) => {
  expect([reply.status, reply.json]).toEqual([status, { error }]);
  // Or the browser would go on failing for minutes after the server is back
  expect(reply.headers.get("cache-control") ?? "").not.toMatch(/max-age/);
  expect(reply.text + logged().join()).not.toMatch(
    /SECRET|https?:|upstream says no/,
  );
};

describe.each([
  ["streams", STREAMS, SITES.aio, "aiostreams"],
  ["a title's details", META, SITES.cinemeta, "cinemeta meta"],
  ["the next episode", NEXT, SITES.cinemeta, "cinemeta meta"],
])("%s", (_name, path, site, label) => {
  it("unreachable, broken or no JSON: an error, and it works again as soon as the server does", async () => {
    for (const set of [
      () => outside.down(site),
      () => outside.serve(site, 500),
      () => outside.serve(site, () => new Response("<html>") as never),
    ]) {
      set();
      expectFailure(await member.get(path), 502, "upstream_error");
    }
    expect(logged()).toEqual([
      expect.stringContaining(`failed: ${label}: network`),
      expect.stringContaining(`failed: ${label}: http 500`),
      expect.stringContaining(`failed: ${label}: invalid_json`),
    ]);
    serveShow(outside);
    expect((await member.get(path)).status).toBe(200);
  });

  it("hanging: gives up, for everyone who asked, and asked once", async () => {
    outside.hold(site);
    const answers = Promise.all([member.get(path), guest.get(path)]);
    await app.until(() => expect(outside.asked(site)).toHaveLength(1));
    await app.quiet();
    await app.advance(site === SITES.aio ? 29_000 : 9000);
    expect(outside.asked(site)).toHaveLength(1);
    let done = false;
    void answers.then(() => (done = true));
    await app.quiet();
    expect(done).toBe(false);
    await app.advance(1100);
    for (const reply of await answers) {
      expectFailure(reply, 502, "upstream_timeout");
    }
  });

  it("is kept for a while, for members and guests alike", async () => {
    const [first, second] = [await member.get(path), await guest.get(path)];
    expect(first.status).toBe(200);
    expect(second.text).toBe(first.text);
    expect(outside.asked(site)).toHaveLength(1);
    await app.jump(25 * 3600_000);
    await guest.request("GET", path);
    // (the guest's own pass is still good, the title is asked for again)
    expect(outside.asked(site).length).toBe(2);
  });
});

it("an answer without a list of streams is an error, not an empty list", async () => {
  outside.serve(SITES.aio, { streams: "SECRET" });
  expectFailure(await member.get(STREAMS), 502, "upstream_error");
  outside.serve(SITES.aio, { streams: [null, 5, { url: "ftp://x" }] });
  expect((await member.get(STREAMS)).json).toMatchObject({ streams: [] });
});

it("a title nobody knows isn't an error of the server, and isn't kept by the browser", async () => {
  expectFailure(await member.get("/addon/meta/series/tt1"), 404, "not_found");
  expect(logged()).toEqual([]);
});

it("search goes on with what answers, and fails when nothing does", async () => {
  const one = { id: SHOW_ID, type: "series", name: "Example Show" };
  outside.serve(`${SITES.cinemeta}/catalog/series`, { metas: [one] });
  outside.down(`${SITES.cinemeta}/catalog/movie`);
  outside.serve(SITES.kitsu, 503);
  expect((await guest.get(SEARCH)).json).toMatchObject({
    movies: [],
    series: [{ id: SHOW_ID, name: "Example Show" }],
    anime: [],
  });
  outside.down(`${SITES.cinemeta}/catalog/series`);
  expectFailure(
    await guest.get("/addon/search?q=other"),
    502,
    "upstream_error",
  );
});

it("the streams' links come with the list; the address they were asked at doesn't", async () => {
  const reply = await member.get(STREAMS);
  expect(reply.json.streams).toHaveLength(1);
  expect(reply.json.streams[0].url).toContain("STREAMSECRET");
  expect(reply.text).not.toContain("CONFIGSECRET");
  expect(reply.headers.get("cache-control")).toBe("no-store");
  expect(logged()).toEqual([]);
});

it("nobody without a room or an account gets any of it, and nothing is asked", async () => {
  for (const path of [STREAMS, META, NEXT, SEARCH, "/addon/status"]) {
    expect((await app.browser().get(path)).status).toBe(401);
  }
  expect(outside.requests).toEqual([]);
});

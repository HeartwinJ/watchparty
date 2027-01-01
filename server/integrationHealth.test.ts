// The Server tab's live checks with every outside service working, failing, hanging, answering nonsense, or not set up:
// it says which, and never a key, a link or what the service answered.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setYoutubeClient } from "./utils/youtube.ts";
import {
  AIO_SECRET,
  Outside,
  OUTSIDE_CONFIG,
  outsideWorld,
  serveShow,
  SITES,
} from "./test/outside.ts";
import { startApp, stopApps, type Browser } from "./test/harness.ts";

const KEYS = {
  YOUTUBE_API_KEY: "YTSECRET",
  OPENSUBTITLES_KEY: "OSSECRET",
  CF_TURN_KEY_ID: "TURNSECRET1",
  CF_TURN_API_TOKEN: "TURNSECRET2",
};
const SERVICES = [
  "aiostreams",
  "turn",
  "youtube",
  "opensubtitles",
  "sponsorblock",
  "episodesegments",
  "catalog",
];

let outside: Outside;
let logged: string[];

beforeEach(() => {
  logged = [];
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logged.push(
        args.map((a) => (a instanceof Error ? a.stack : String(a))).join(" "),
      );
    });
  }
  outside = outsideWorld();
});
afterEach(async () => {
  await stopApps();
  outside.close();
  vi.restoreAllMocks();
});

const start = async (config: object = { ...OUTSIDE_CONFIG, ...KEYS }) => {
  const app = await startApp({ clock: true, config });
  // One client for the process: startApp turns it off
  setYoutubeClient({ apiKey: KEYS.YOUTUBE_API_KEY, fetchFn: fetch });
  return { app, owner: await app.owner() };
};
const check = async (owner: Browser, id: string) => {
  const reply = await owner.post(`/admin/health/test/${id}`);
  expect(reply.status).toBe(200);
  expectNoSecrets(reply.text + logged.join());
  return reply.json;
};
const expectNoSecrets = (text: string) => {
  expect(text).not.toContain(AIO_SECRET);
  expect(text).not.toMatch(/SECRET|https?:|upstream says no/);
};

it("working: each says so, with a count where there is one", async () => {
  serveShow(outside);
  outside.serve("https://rtc.live.cloudflare.com", {
    iceServers: { urls: ["turn:turn.example.com:3478"] },
  });
  outside.serve("https://www.googleapis.com", {
    items: [
      {
        id: "dQw4w9WgXcQ",
        snippet: { title: "A video", thumbnails: { default: { url: "" } } },
        contentDetails: { duration: "PT3M" },
      },
    ],
  });
  outside.serve("https://api.opensubtitles.com", { data: [] });
  outside.serve(SITES.sponsorBlock, 404);
  outside.serve(SITES.introDb, { intro: { start_sec: 30, end_sec: 90 } });
  outside.serve(SITES.cinemeta, { metas: [] });
  outside.serve(SITES.kitsu, { metas: [] });
  const { owner } = await start();
  const answers: Record<string, unknown> = {};
  for (const id of SERVICES) {
    const { ok, detail } = await check(owner, id);
    answers[id] = [ok, detail];
  }
  expect(answers).toEqual({
    aiostreams: [true, "1 streams"],
    turn: [true, null],
    youtube: [true, null],
    opensubtitles: [true, null],
    sponsorblock: [true, "0 segments"],
    episodesegments: [true, "1 segments"],
    catalog: [true, "0 results"],
  });
});

it.each([
  ["unreachable", (o: Outside) => o.down("https://")],
  ["answering with an error", (o: Outside) => o.serve("https://", 500)],
])("%s: only that it failed", async (_how, set) => {
  set(outside);
  const { owner } = await start();
  for (const id of SERVICES) {
    expect({ id, ...(await check(owner, id)) }).toMatchObject({
      id,
      ok: false,
      detail: "failed",
    });
  }
});

it.each(["aiostreams", "sponsorblock", "catalog"])(
  "%s hanging: a timeout, after ten seconds",
  async (id) => {
    outside.hold("https://");
    const { app, owner } = await start();
    const answer = check(owner, id);
    await app.until(() => expect(outside.requests.length).toBeGreaterThan(0));
    await app.advance(10_100);
    expect(await answer).toMatchObject({ ok: false, detail: "timeout" });
  },
);

it("not set up: nothing is asked, and the list says so", async () => {
  const { owner } = await start({
    SPONSORBLOCK_URL: "off",
    INTRODB_URL: "off",
    THEINTRODB_URL: "off",
    ANISKIP_URL: "off",
  });
  for (const id of SERVICES.filter((s) => s !== "catalog")) {
    expect(await check(owner, id)).toEqual({
      ok: false,
      ms: 0,
      detail: "not_configured",
    });
  }
  expect(outside.requests).toEqual([]);
  const { integrations } = (await owner.get("/admin/health")).json;
  expect(
    integrations.filter((i: any) => i.configured).map((i: any) => i.id),
  ).toEqual(["accounts", "catalog"]);
});

it("the overview of all of them has no secrets either", async () => {
  const { owner } = await start();
  const reply = await owner.get("/admin/health");
  expectNoSecrets(reply.text);
  expect(
    reply.json.integrations
      .filter((i: any) => i.testable)
      .map((i: any) => i.id)
      .sort(),
  ).toEqual([...SERVICES].sort());
});

// GET /downloadSubtitles: the subtitle file itself comes from a link OpenSubtitles hands out. It may hang or never end.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SUBTITLE_DOWNLOAD_MAX_BYTES } from "./app.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type TestApp,
} from "./test/harness.ts";

const LINK = "https://dl.example.com/secret-token/s.srt";

let app: TestApp;
let sam: Browser;
let warn: ReturnType<typeof vi.spyOn>;
/** Answers the request for the file */
let file: (init?: RequestInit) => Promise<Response>;
/** One per AbortSignal.timeout() call: lets a test time out a request without waiting */
let timeouts: { ms: number; fire: () => void }[];

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  app = await startApp({ config: { OPENSUBTITLES_KEY: "test-key" } });
  sam = await app.member("sam");
  timeouts = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const ac = new AbortController();
    timeouts.push({
      ms,
      fire: () => ac.abort(new DOMException("timed out", "TimeoutError")),
    });
    return ac.signal;
  });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === LINK ? file(init) : Promise.resolve(Response.json({ link: LINK })),
  );
});
afterEach(async () => {
  await stopApps();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const download = () => sam.get("/downloadSubtitles?file_id=1");
const stored = () =>
  app.db.prepare("SELECT COUNT(*) AS n FROM subtitles").get()!.n;

it("gives up on a file that never answers", async () => {
  let signal: AbortSignal | null | undefined;
  file = (init) =>
    new Promise((_, reject) => {
      signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal!.reason));
      if (!signal) {
        reject(new Error("no timeout"));
      }
    });
  const reply = download();
  await vi.waitFor(() => expect(timeouts).toHaveLength(2));
  expect(signal).toBeDefined();
  expect(timeouts[1].ms).toBeLessThanOrEqual(30_000);
  timeouts[1].fire();
  const r = await reply;
  expect(r.status).toBe(502);
  expect(r.json).toEqual({ error: "subtitle download failed" });
  expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-token");
});

it("stops reading a file that's too big", async () => {
  const chunk = new Uint8Array(256 * 1024);
  // Bounded, so a missing limit fails the test instead of filling the memory
  const chunks = Math.ceil((SUBTITLE_DOWNLOAD_MAX_BYTES * 3) / chunk.length);
  let sent = 0;
  file = async () =>
    new Response(
      new ReadableStream({
        pull(c) {
          if (sent++ < chunks) {
            c.enqueue(chunk);
          } else {
            c.close();
          }
        },
      }),
    );
  const r = await download();
  expect(r.status).toBe(502);
  expect(sent).toBeLessThan(chunks / 2);
  expect(stored()).toBe(0);
});

it("accepts a file of exactly the limit", async () => {
  file = async () => new Response(new Uint8Array(SUBTITLE_DOWNLOAD_MAX_BYTES));
  const r = await download();
  expect(r.status).toBe(200);
  expect(r.json.link).toMatch(/^\/subtitle\/[0-9a-f]{64}$/);
  expect(stored()).toBe(1);
});

// Requests that fail before or outside a route's own checks: a small JSON answer with the right status, never Express's
// HTML page with a stack trace, and nothing of the request in the answer or the log.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startApp, stopApps, type TestApp } from "./test/harness.ts";

const logs: unknown[][] = [];

beforeEach(() => {
  logs.length = 0;
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      logs.push(args.map((a) => (a instanceof Error ? a.stack : a)));
    });
  }
});
afterEach(async () => {
  await stopApps();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const start = (env: string): Promise<TestApp> => {
  // Express reads the variable itself
  vi.stubEnv("NODE_ENV", env);
  return startApp({ config: { NODE_ENV: env } });
};
const expectNothingTold = (text = "") => {
  expect(text + JSON.stringify(logs)).not.toMatch(/SECRET|\bat .*\.[jt]s/);
};

describe.each(["production", "development", ""])("with NODE_ENV=%s", (env) => {
  it.each([
    ["GET", "/invites/SECRET%E0%A4%A"],
    ["GET", "/rooms/SECRET%E0%A4%A/info"],
    ["POST", "/passwordReset/SECRET%ZZ"],
    ["DELETE", "/history/SECRET%"],
  ])("a malformed URL parameter: %s %s", async (method, path) => {
    const app = await start(env);
    const resp = await fetch(app.base + path, { method });
    expect(resp.status).toBe(400);
    expect(resp.headers.get("content-type")).toMatch(/application\/json/);
    const text = await resp.text();
    expect(text).toBe('{"error":"invalid_request"}');
    expect(resp.headers.get("cache-control")).toBe("no-store");
    expectNothingTold(text);
  });

  it("something that breaks in a route", async () => {
    const app = await start(env);
    const owner = await app.owner();
    logs.length = 0;
    vi.spyOn(app.ctx.db, "prepare").mockImplementation(() => {
      throw new Error("database SECRET");
    });
    const reply = await owner.get("/account");
    expect(reply.status).toBe(500);
    expect(reply.json).toEqual({ error: "internal_error" });
    expect(reply.headers.get("cache-control")).toBe("no-store");
    expectNothingTold(reply.text);
    expect(logs).toEqual([["[http] request failed:", "Error"]]);
  });
});

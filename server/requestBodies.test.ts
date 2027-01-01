// Request bodies the server can't read: a short JSON answer, never Express's HTML page with a stack trace (and the
// body itself is never logged: it may hold a password).
import { afterEach, describe, expect, it, vi } from "vitest";
import { startApp, stopApps, type TestApp } from "./test/harness.ts";

afterEach(async () => {
  await stopApps();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const send = (
  app: TestApp,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) =>
  fetch(app.base + "/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });

describe.each(["production", "development", "test", ""])(
  "with NODE_ENV=%s",
  (env) => {
    it("answers malformed JSON with a small JSON 400", async () => {
      // Express reads the variable itself
      vi.stubEnv("NODE_ENV", env);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "log").mockImplementation(() => {});
      const app = await startApp({ config: { NODE_ENV: env } });
      for (const body of ['{"password":"hunter2', "hunter2", '"text"']) {
        const resp = await send(app, body);
        expect(resp.status).toBe(400);
        expect(resp.headers.get("content-type")).toMatch(/application\/json/);
        expect(await resp.text()).toBe('{"error":"invalid_body"}');
      }
      expect(error).not.toHaveBeenCalled();
    });
  },
);

describe("other unreadable bodies", () => {
  it("keeps the status: too large, unknown encoding, broken compression", async () => {
    const app = await startApp();
    const big = await send(app, JSON.stringify({ a: "x".repeat(200_000) }));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: "invalid_body" });
    const encoding = await send(app, "{}", { "Content-Encoding": "zip" });
    expect(encoding.status).toBe(415);
    expect(await encoding.json()).toEqual({ error: "invalid_body" });
    const gzip = await send(app, "{}", { "Content-Encoding": "gzip" });
    expect(gzip.status).toBe(400);
    expect(await gzip.json()).toEqual({ error: "invalid_body" });
  });

  it("a valid body still reaches the route", async () => {
    const app = await startApp();
    const resp = await send(app, '{"username":"admin","password":"nope"}');
    expect(resp.status).toBe(401);
  });
});

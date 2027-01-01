// Which pages may open a WebSocket to the app: only its own, in open mode and with accounts, also behind a proxy.
// Nothing but the server's own check stops another website here (browsers don't ask first, as they do for requests).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect } from "socket.io-client";
import { startApp, stopApps, type TestApp } from "./test/harness.ts";

const SITE = "watch.example.com";
const clientId = "11111111-1111-4111-8111-111111111111";
const proxied = (host: string, proto = "https") => ({
  Host: host,
  "X-Forwarded-Proto": proto,
});

let app: TestApp;
let roomId: string;
let cookie: string;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

async function start(config = {}) {
  app = await startApp({ config });
  const owner =
    app.config.ADMIN_PASSWORD === "" ? app.browser() : await app.owner();
  roomId = await app.createRoom(owner);
  ({ cookie } = owner);
}

/** "connected", or why not. Signed in where there are accounts, so only the Origin decides. */
function open(headers: Record<string, string>, nsp = roomId) {
  return new Promise<string>((resolve) => {
    const socket = connect(app.base + nsp, {
      transports: ["websocket"],
      forceNew: true,
      reconnection: false,
      query: { clientId, roomId: roomId.slice(1) },
      auth: { sessionId: "s".repeat(32) },
      extraHeaders: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
    });
    const done = (result: string) => {
      socket.disconnect();
      resolve(result);
    };
    socket.once("connect", () => done("connected"));
    socket.once("connect_error", (e) => done(e.message));
  });
}
const port = () => new URL(app.base).port;

describe.each([
  ["with accounts", {}],
  ["in open mode", { ADMIN_PASSWORD: "" }],
])("%s", (_name, config) => {
  beforeEach(() => start(config));

  it("the app's own page connects, and programs without an Origin", async () => {
    expect(await open({ Origin: app.base })).toBe("connected");
    expect(await open({})).toBe("connected");
  });

  it.each<[string, () => Record<string, string>]>([
    ["another website", () => ({ Origin: "https://evil.example.com" })],
    ["a sandboxed frame or a file", () => ({ Origin: "null" })],
    ["an empty Origin", () => ({ Origin: "" })],
    ["a browser extension", () => ({ Origin: `chrome-extension://${SITE}` })],
    ["junk", () => ({ Origin: "http://" })],
    // The harness listens on 127.0.0.1
    ["the same host on another port", () => ({ Origin: "http://127.0.0.1:1" })],
    [
      "the same host on the default port",
      () => ({ Origin: "http://127.0.0.1" }),
    ],
    [
      "the same port elsewhere",
      () => ({ Origin: `http://127.0.0.2:${port()}` }),
    ],
  ])("%s doesn't", async (_who, headers) => {
    expect(await open(headers())).toBe("wrong_origin");
    expect(await open(headers(), "/")).toBe("wrong_origin");
    expect(app.room(roomId).roster).toEqual([]);
  });
});

describe("behind the tunnel (HTTPS outside, HTTP to the app, the Host passed on)", () => {
  beforeEach(() => start());

  it.each([
    ["its own page", SITE, `https://${SITE}`],
    ["in capitals", SITE.toUpperCase(), `https://${SITE}`],
    ["with the port spelled out", `${SITE}:443`, `https://${SITE}`],
    ["on a port of its own", `${SITE}:8443`, `https://${SITE}:8443`],
  ])("connects: %s", async (_name, host, origin) => {
    expect(await open({ ...proxied(host), Origin: origin })).toBe("connected");
  });

  it.each([
    "https://evil.example.com",
    "https://example.com",
    `https://${SITE}.evil.com`,
    `https://evil${SITE}`,
    `https://evil.com/${SITE}`,
    `https://${SITE}@evil.com`,
    `https://${SITE}:8443`,
    // Someone on the network between could have written that page
    `http://${SITE}`,
    "null",
  ])("refuses %s", async (origin) => {
    expect(await open({ ...proxied(SITE), Origin: origin })).toBe(
      "wrong_origin",
    );
  });

  it("a proxy that doesn't say it was HTTPS still works", async () => {
    expect(await open({ Host: SITE, Origin: `https://${SITE}` })).toBe(
      "connected",
    );
  });
});

describe("a proxy with another Host to the app", () => {
  const forwarded = {
    ...proxied("app:8080"),
    "X-Forwarded-Host": SITE,
  };

  it("says the real one in X-Forwarded-Host", async () => {
    await start();
    expect(await open({ ...forwarded, Origin: `https://${SITE}` })).toBe(
      "connected",
    );
    // The first of several proxies is the one the browser talked to
    expect(
      await open({
        ...forwarded,
        "X-Forwarded-Host": `${SITE}, inner:80`,
        Origin: `https://${SITE}`,
      }),
    ).toBe("connected");
    expect(await open({ ...forwarded, Origin: "http://app:8080" })).toBe(
      "wrong_origin",
    );
  });

  it("isn't believed unless TRUST_PROXY names it", async () => {
    await start({ TRUST_PROXY: "10.0.0.1" });
    expect(await open({ ...forwarded, Origin: `https://${SITE}` })).toBe(
      "wrong_origin",
    );
  });
});

it("in development the page may come from Vite's port", async () => {
  await start({ NODE_ENV: "development" });
  expect(await open({ Origin: "http://localhost:5173" })).toBe("connected");
});

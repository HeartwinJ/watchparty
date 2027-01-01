// Runs before every client test file (vite.config.ts). Nothing in a test may reach the network: a request no test
// answered is refused and fails the test that made it, with its URL. Answer requests with installHttp()
// (src/test/fakeHttp.ts) or by stubbing `fetch`.
// @ts-expect-error the client tsconfig has no Node types
import net from "node:net";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { autoplay } from "./browserFakes";

// waitFor and findBy… return as soon as they can; the default 1 s limit is too short on a busy machine
configure({ asyncUtilTimeout: 5000 });

// Every socket is a FakeSocket (fakeSocket.ts), and whether the browser lets a page play sound is autoplay.allowed
vi.mock(
  "socket.io-client",
  async () => (await import("./fakeSocket")).socketIoModule,
);
vi.mock("can-autoplay", () => ({
  default: { video: async () => ({ result: await autoplay.allowed }) },
}));
beforeEach(() => {
  autoplay.allowed = true;
});

const refused: string[] = [];

/** Notes a request nothing answered; the running test fails with it */
export function refuseRequest(what: string): TypeError {
  refused.push(what);
  return new TypeError(`Failed to fetch (not faked in this test): ${what}`);
}

/** For the tests of this guard: the requests refused so far, which then don't fail the test */
export const takeRefusedRequests = () => refused.splice(0);

function failOnRefused() {
  const list = takeRefusedRequests();
  if (list.length) {
    throw new Error(
      `Requests that nothing in the test answers:\n  ${[...new Set(list)].join("\n  ")}`,
    );
  }
}

const urlOf = (input: unknown) =>
  input instanceof Request ? input.url : String(input);

globalThis.fetch = async (input: unknown, init?: RequestInit) => {
  throw refuseRequest(`${init?.method ?? "GET"} ${urlOf(input)}`);
};
globalThis.XMLHttpRequest = class {
  open(method: string, url: string) {
    throw refuseRequest(`${method} ${url} (XMLHttpRequest)`);
  }
} as never;
globalThis.WebSocket = class {
  constructor(url: string) {
    throw refuseRequest(`${url} (WebSocket)`);
  }
} as never;
navigator.sendBeacon = (url) => {
  refuseRequest(`${url} (sendBeacon)`);
  return false;
};
// Whatever else opens a connection (happy-dom loading a page or a file by itself)
net.Socket.prototype.connect = function (...args: unknown[]) {
  const to = [args[0]].flat()[0] as { host?: string; port?: number };
  throw refuseRequest(`${to?.host ?? "?"}:${to?.port ?? "?"} (socket)`);
};

// happy-dom prints an error with a long stack for every room page's YouTube iframe, which it (rightly) doesn't load
const consoleError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (!String(args[0]).includes("Iframe page loading is disabled")) {
    consoleError(...args);
  }
};

// Registered first, so it runs after the test file's own afterEach hooks
afterEach(() => {
  cleanup();
  failOnRefused();
});
afterAll(failOnRefused);

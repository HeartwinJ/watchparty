// @vitest-environment node
// The service worker's handlers, driven with an in-memory CacheStorage and fake events.
import { describe, expect, it, vi } from "vitest";
import {
  ASSET_CACHE,
  SHELL_KEY,
  classifyRequest,
  installServiceWorker,
  notificationUrl,
  type SwConfig,
  type SwScope,
} from "./sw";

const ORIGIN = "https://watch.example.com";

const req = (
  path: string,
  init: {
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
  } = {},
) => ({
  method: init.method ?? "GET",
  url: path.startsWith("http") ? path : ORIGIN + path,
  mode: init.mode ?? "cors",
  headers: new Headers(init.headers),
});

describe("classifyRequest", () => {
  it("serves app pages network first", () => {
    for (const p of [
      "/",
      "/create",
      "/admin",
      "/watch/calm-fox",
      "/watch/calm-fox/",
      "/invite/abc",
      "/reset/abc",
    ]) {
      expect(classifyRequest(req(p, { mode: "navigate" }), ORIGIN)).toBe(
        "page",
      );
    }
  });

  it("serves hashed assets cache first", () => {
    expect(classifyRequest(req("/assets/index-abc.js"), ORIGIN)).toBe("asset");
    expect(classifyRequest(req("/assets/index-abc.js?x=1"), ORIGIN)).toBe(
      "pass",
    );
  });

  it("never touches the API, sockets, proxies, media or other origins", () => {
    for (const p of [
      "/session",
      "/socket.io/?EIO=4&transport=websocket",
      "/proxy/x.m3u8",
      "/subtitle/abc",
      "/addon/search?q=a",
      "/rooms/mine",
      "/version.json",
      "/sw.js",
      "/manifest.webmanifest",
      "/favicon.svg",
    ]) {
      expect(classifyRequest(req(p), ORIGIN)).toBe("pass");
    }
    // Navigations to anything but the app's pages (e.g. opening a subtitle file)
    expect(
      classifyRequest(req("/subtitle/abc", { mode: "navigate" }), ORIGIN),
    ).toBe("pass");
    expect(
      classifyRequest(
        req("/assets/a.js", { headers: { range: "bytes=0-" } }),
        ORIGIN,
      ),
    ).toBe("pass");
    expect(
      classifyRequest(req("/assets/a.js", { method: "POST" }), ORIGIN),
    ).toBe("pass");
    expect(
      classifyRequest(req("https://cdn.example.org/assets/a.js"), ORIGIN),
    ).toBe("pass");
    expect(classifyRequest({ ...req("/"), url: "not a url" }, ORIGIN)).toBe(
      "pass",
    );
  });
});

describe("notificationUrl", () => {
  it("keeps same-origin paths only", () => {
    expect(notificationUrl({ url: "/watch/calm-fox" }, ORIGIN)).toBe(
      "/watch/calm-fox",
    );
    expect(notificationUrl({ url: ORIGIN + "/watch/a?x=1" }, ORIGIN)).toBe(
      "/watch/a?x=1",
    );
    expect(notificationUrl({ url: "https://evil.example/x" }, ORIGIN)).toBe(
      "/",
    );
    expect(notificationUrl({ url: "http://[bad" }, ORIGIN)).toBe("/");
    expect(notificationUrl(null, ORIGIN)).toBe("/");
    expect(notificationUrl({ url: 3 }, ORIGIN)).toBe("/");
  });
});

/** A small in-memory CacheStorage (keyed by URL) */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (r: RequestInfo | URL) =>
    new URL(
      typeof r === "string" ? r : r instanceof URL ? r.href : r.url,
      ORIGIN,
    ).href;
  const open = async (name: string) => {
    if (!stores.has(name)) {
      stores.set(name, new Map());
    }
    const store = stores.get(name)!;
    return {
      match: async (r: RequestInfo) => store.get(keyOf(r))?.clone(),
      put: async (r: RequestInfo, res: Response) => {
        store.set(keyOf(r), res);
      },
      keys: async () => [...store.keys()].map((u) => new Request(u)),
      delete: async (r: RequestInfo) => store.delete(keyOf(r)),
    };
  };
  return {
    stores,
    storage: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
    } as unknown as CacheStorage,
  };
}

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html" } });
/** Responses from fetch are "basic" for same-origin requests; Node's constructor makes "default" */
const basic = (res: Response) => {
  Object.defineProperty(res, "type", { value: "basic" });
  return res;
};

function setup(config: Partial<SwConfig> = {}) {
  const caches = fakeCaches();
  const handlers = new Map<string, (e: any) => void>();
  const fetchFn = vi.fn<(r: Request) => Promise<Response>>();
  const windows: { url: string; focus: () => Promise<unknown> }[] = [];
  const scope = {
    location: { origin: ORIGIN },
    caches: caches.storage,
    fetch: (r: Request) => fetchFn(r),
    skipWaiting: vi.fn(async () => {}),
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => null),
    },
    addEventListener: (type: string, fn: (e: never) => void) =>
      handlers.set(type, fn as (e: any) => void),
  } satisfies SwScope;
  installServiceWorker(scope, {
    buildId: "b2",
    precache: ["/assets/index-2.js"],
    assets: ["/assets/index-2.js", "/assets/lazy-2.js"],
    ...config,
  });
  const run = async (type: string, event: object) => {
    let waited: Promise<unknown> | undefined;
    let responded: Promise<Response> | undefined;
    handlers.get(type)!({
      ...event,
      waitUntil: (p: Promise<unknown>) => (waited = p),
      respondWith: (p: Promise<Response>) => (responded = p),
    });
    await waited;
    return responded;
  };
  const navigate = (path: string) =>
    run("fetch", {
      request: new Request(ORIGIN + path, { mode: "same-origin" }),
    }).then((p) => p);
  return { caches, fetchFn, scope, run, navigate, windows };
}

describe("installServiceWorker", () => {
  it("stores the shell and the entry assets on install, bypassing the HTTP cache", async () => {
    const { caches, fetchFn, run } = setup();
    fetchFn.mockImplementation(async (r) =>
      r.url.endsWith("/") ? html("shell") : new Response("js"),
    );
    await run("install", {});
    const shellReq = fetchFn.mock.calls[0][0];
    expect(shellReq.cache).toBe("reload");
    expect(
      await caches.stores
        .get("wp-shell-b2")!
        .get(ORIGIN + "/")!
        .clone()
        .text(),
    ).toBe("shell");
    expect(
      caches.stores.get(ASSET_CACHE)!.has(ORIGIN + "/assets/index-2.js"),
    ).toBe(true);
    // Already stored assets aren't fetched again
    fetchFn.mockClear();
    await run("install", {});
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("waits for the person's Reload: a new version never takes over by itself", async () => {
    const { run, scope, fetchFn } = setup();
    fetchFn.mockImplementation(async () => html("shell"));
    await run("install", {});
    await run("activate", {});
    expect(scope.skipWaiting).not.toHaveBeenCalled();
    await run("message", { data: { type: "SKIP_WAITING" } });
    expect(scope.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("fails the install when the shell can't be fetched", async () => {
    const { fetchFn, run } = setup();
    fetchFn.mockResolvedValue(new Response("", { status: 500 }));
    await expect(run("install", {})).rejects.toThrow("precache failed");
  });

  it("drops older shells and assets of other builds on activate", async () => {
    const { caches, run } = setup();
    const shell = await caches.storage.open("wp-shell-b1");
    await shell.put(SHELL_KEY, html("old"));
    await caches.storage.open("wp-shell-b2");
    await caches.storage.open("other-cache");
    const assets = await caches.storage.open(ASSET_CACHE);
    await assets.put("/assets/index-1.js", new Response("old"));
    await assets.put("/assets/lazy-2.js", new Response("new"));
    await run("activate", {});
    expect([...caches.stores.keys()].sort()).toEqual([
      "other-cache",
      "wp-assets",
      "wp-shell-b2",
    ]);
    expect([...caches.stores.get(ASSET_CACHE)!.keys()]).toEqual([
      ORIGIN + "/assets/lazy-2.js",
    ]);
  });

  it("serves pages from the network and keeps the newest shell", async () => {
    const { caches, fetchFn, run } = setup();
    fetchFn.mockResolvedValue(basic(html("fresh")));
    const navigate = (path: string) => {
      const request = new Request(ORIGIN + path);
      Object.defineProperty(request, "mode", { value: "navigate" });
      return run("fetch", { request });
    };
    expect(await (await navigate("/watch/a"))!.text()).toBe("fresh");
    expect(
      await caches.stores
        .get("wp-shell-b2")!
        .get(ORIGIN + "/")!
        .clone()
        .text(),
    ).toBe("fresh");

    // Offline: the stored shell
    fetchFn.mockRejectedValue(new TypeError("offline"));
    expect(await (await navigate("/"))!.text()).toBe("fresh");

    // The server is down behind the tunnel: the stored shell instead of the proxy's error page
    fetchFn.mockResolvedValue(basic(html("bad gateway", 502)));
    expect(await (await navigate("/"))!.text()).toBe("fresh");

    // Not HTML (or not ok): passed on, not stored
    fetchFn.mockResolvedValue(basic(new Response("{}", { status: 404 })));
    expect((await navigate("/"))!.status).toBe(404);
  });

  it("passes offline errors and server errors on when nothing is stored", async () => {
    const { fetchFn, run } = setup();
    const request = new Request(ORIGIN + "/");
    Object.defineProperty(request, "mode", { value: "navigate" });
    fetchFn.mockResolvedValue(basic(html("bad gateway", 502)));
    expect((await run("fetch", { request }))!.status).toBe(502);
    fetchFn.mockRejectedValue(new TypeError("offline"));
    await expect(run("fetch", { request })).rejects.toThrow("offline");
  });

  it("serves assets from the cache, fetching and storing them once", async () => {
    const { caches, fetchFn, run } = setup();
    fetchFn.mockResolvedValue(basic(new Response("code")));
    const get = () =>
      run("fetch", { request: new Request(ORIGIN + "/assets/lazy-2.js") });
    expect(await (await get())!.text()).toBe("code");
    expect(await (await get())!.text()).toBe("code");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(caches.stores.get(ASSET_CACHE)!.size).toBe(1);
    // A failed fetch isn't stored
    fetchFn.mockResolvedValue(new Response("", { status: 404 }));
    const missing = await run("fetch", {
      request: new Request(ORIGIN + "/assets/gone.js"),
    });
    expect(missing!.status).toBe(404);
    expect(caches.stores.get(ASSET_CACHE)!.size).toBe(1);
  });

  it("doesn't answer anything else", async () => {
    const { fetchFn, run } = setup();
    expect(
      await run("fetch", { request: new Request(ORIGIN + "/session") }),
    ).toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("activates on request and tells its build", async () => {
    const { scope, run } = setup();
    await run("message", { data: { type: "SKIP_WAITING" }, ports: [] });
    expect(scope.skipWaiting).toHaveBeenCalled();
    const port = { postMessage: vi.fn() };
    await run("message", { data: { type: "GET_BUILD" }, ports: [port] });
    expect(port.postMessage).toHaveBeenCalledWith({ buildId: "b2" });
    await run("message", { data: null, ports: [] });
  });

  it("focuses the notification's tab, or opens it", async () => {
    const { scope, run, windows } = setup();
    const close = vi.fn();
    const focus = vi.fn(async () => {});
    windows.push(
      { url: "not a url", focus: vi.fn() },
      { url: ORIGIN + "/watch/a", focus },
    );
    await run("notificationclick", {
      notification: { data: { url: "/watch/a" }, close },
    });
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(scope.clients.openWindow).not.toHaveBeenCalled();
    await run("notificationclick", {
      notification: { data: { url: "/watch/b" }, close },
    });
    expect(scope.clients.openWindow).toHaveBeenCalledWith("/watch/b");
  });
});

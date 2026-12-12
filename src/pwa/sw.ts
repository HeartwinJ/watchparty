// The app's service worker. Production builds only: vite.config.ts bundles this file to build/sw.js (an IIFE) with the
// build's id and file lists baked in; `npm run ui` never registers it. It keeps the app shell (index.html and the
// hashed build assets) so the app opens offline and starts faster, and nothing else: API calls, Socket.IO, /proxy/*,
// subtitles, addons, media and range requests and other origins are never intercepted (no respondWith), so the
// browser handles them exactly as without a service worker.

/** Baked in by the build (vite.config.ts) */
export interface SwConfig {
  buildId: string;
  /** Assets index.html loads right away (stored when the worker installs) */
  precache: string[];
  /** Every file under /assets/ of this build (older ones are dropped from the cache on activate) */
  assets: string[];
}

export type RequestKind = "page" | "asset" | "pass";

export interface RequestLike {
  method: string;
  url: string;
  mode: string;
  headers: { has(name: string): boolean };
}

/** The app's own pages (router.ts); any other navigation goes straight to the network */
const APP_PAGES =
  /^\/(?:create|admin|watch\/[^/]+|invite\/[^/]+|reset\/[^/]+)?\/?$/;

/** What the worker does with a request: the app shell (network first), a hashed asset (cache first), or nothing. */
export function classifyRequest(req: RequestLike, origin: string): RequestKind {
  if (req.method !== "GET" || req.headers.has("range")) {
    return "pass";
  }
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return "pass";
  }
  if (url.origin !== origin) {
    return "pass";
  }
  if (req.mode === "navigate") {
    return APP_PAGES.test(url.pathname) ? "page" : "pass";
  }
  if (url.pathname.startsWith("/assets/") && !url.search) {
    return "asset";
  }
  return "pass";
}

export const SHELL_PREFIX = "wp-shell-";
export const ASSET_CACHE = "wp-assets";
/** index.html is stored under this key (every app page is the same shell) */
export const SHELL_KEY = "/";

export type SwMessage =
  | { type: "SKIP_WAITING" }
  /** Answered on the message's port with {buildId} */
  | { type: "GET_BUILD" };

/** The parts of the ServiceWorkerGlobalScope the worker uses (the DOM lib doesn't have its types) */
export interface SwScope {
  location: { origin: string };
  caches: CacheStorage;
  fetch(request: Request): Promise<Response>;
  skipWaiting(): Promise<void>;
  clients: {
    matchAll(opts: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<readonly WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
  addEventListener(type: string, listener: (event: never) => void): void;
}

interface ExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(response: Promise<Response>): void;
}
interface WindowClientLike {
  url: string;
  focus(): Promise<unknown>;
}
interface NotificationEventLike extends ExtendableEventLike {
  notification: { data?: unknown; close(): void };
}
interface MessageEventLike {
  data: unknown;
  ports: readonly { postMessage(message: unknown): void }[];
}

/** Wires the worker's install/activate/fetch/message handlers onto `scope`. */
export function installServiceWorker(scope: SwScope, config: SwConfig) {
  const shellCache = SHELL_PREFIX + config.buildId;
  const { caches } = scope;
  const { origin } = scope.location;

  async function precache() {
    const shell = await caches.open(shellCache);
    // Bypass the HTTP cache: the shell must be this build's
    await shell.put(
      SHELL_KEY,
      await okResponse(new Request(origin + SHELL_KEY, { cache: "reload" })),
    );
    const assets = await caches.open(ASSET_CACHE);
    await Promise.all(
      config.precache.map(async (url) => {
        if (!(await assets.match(url))) {
          await assets.put(url, await okResponse(new Request(origin + url)));
        }
      }),
    );
  }

  async function okResponse(request: Request) {
    const res = await scope.fetch(request);
    if (!res.ok) {
      throw new Error(`precache failed: ${res.status}`);
    }
    return res;
  }

  async function cleanUp() {
    for (const name of await caches.keys()) {
      if (name.startsWith(SHELL_PREFIX) && name !== shellCache) {
        await caches.delete(name);
      }
    }
    const current = new Set(config.assets);
    const assets = await caches.open(ASSET_CACHE);
    for (const req of await assets.keys()) {
      if (!current.has(new URL(req.url).pathname)) {
        await assets.delete(req);
      }
    }
  }

  async function page(request: Request) {
    const shell = await caches.open(shellCache);
    let res: Response;
    try {
      res = await scope.fetch(request);
    } catch (e) {
      // Offline: the stored shell (the app then shows its offline card)
      const cached = await shell.match(SHELL_KEY);
      if (cached) {
        return cached;
      }
      throw e;
    }
    if (
      res.ok &&
      res.type === "basic" &&
      (res.headers.get("content-type") ?? "").includes("text/html")
    ) {
      await shell.put(SHELL_KEY, res.clone());
    } else if (res.status >= 500) {
      // The server is down behind a proxy (e.g. a tunnel's 502 page): the app's own card is friendlier
      const cached = await shell.match(SHELL_KEY);
      if (cached) {
        return cached;
      }
    }
    return res;
  }

  async function asset(request: Request) {
    const cache = await caches.open(ASSET_CACHE);
    const hit = await cache.match(request);
    if (hit) {
      return hit;
    }
    const res = await scope.fetch(request);
    if (res.ok && res.type === "basic") {
      await cache.put(request, res.clone());
    }
    return res;
  }

  scope.addEventListener("install", (event: ExtendableEventLike) => {
    // No skipWaiting here: an update waits until the person reloads (the "newer version" toast)
    event.waitUntil(precache());
  });
  scope.addEventListener("activate", (event: ExtendableEventLike) => {
    event.waitUntil(cleanUp());
  });
  scope.addEventListener("fetch", (event: FetchEventLike) => {
    const kind = classifyRequest(event.request, origin);
    if (kind === "page") {
      event.respondWith(page(event.request));
    } else if (kind === "asset") {
      event.respondWith(asset(event.request));
    }
    // Anything else: no respondWith, the browser fetches it as if there were no service worker
  });
  // Notifications shown through the registration (utils/notifications.ts): a click focuses the tab they came from,
  // or opens that page again when it was closed
  scope.addEventListener(
    "notificationclick",
    (event: NotificationEventLike) => {
      event.notification.close();
      const url = notificationUrl(
        event.notification.data,
        scope.location.origin,
      );
      event.waitUntil(focusOrOpen(scope, url));
    },
  );
  scope.addEventListener("message", (event: MessageEventLike) => {
    const data = event.data as Partial<SwMessage> | null;
    if (data?.type === "SKIP_WAITING") {
      void scope.skipWaiting();
    } else if (data?.type === "GET_BUILD") {
      event.ports[0]?.postMessage({ buildId: config.buildId });
    }
  });
}

/** The page a notification belongs to (same origin only; anything else opens Home) */
export function notificationUrl(data: unknown, origin: string): string {
  const raw = (data as { url?: unknown } | null)?.url;
  if (typeof raw === "string") {
    try {
      const url = new URL(raw, origin);
      if (url.origin === origin) {
        return url.pathname + url.search;
      }
    } catch {
      // Not a URL: Home
    }
  }
  return "/";
}

async function focusOrOpen(scope: SwScope, path: string) {
  const windows = await scope.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const samePage = windows.find((w) => {
    try {
      return new URL(w.url).pathname === path.split("?")[0];
    } catch {
      return false;
    }
  });
  if (samePage) {
    await samePage.focus();
    return;
  }
  await scope.clients.openWindow(path);
}

declare const __WP_SW_CONFIG__: SwConfig | undefined;

// In the built worker (not when tests import this module)
if (
  typeof __WP_SW_CONFIG__ !== "undefined" &&
  typeof (globalThis as { ServiceWorkerGlobalScope?: unknown })
    .ServiceWorkerGlobalScope !== "undefined"
) {
  installServiceWorker(globalThis as unknown as SwScope, __WP_SW_CONFIG__);
}

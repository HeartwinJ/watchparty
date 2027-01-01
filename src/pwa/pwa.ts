// Install as an app and "A newer version is available": registers the service worker (sw.ts, production builds
// only), keeps the browser's install prompt and watches for new deploys. PwaPrompts.tsx shows the toasts; this
// module never reloads the page by itself (someone may be mid-movie).
import { useSyncExternalStore } from "react";
import {
  BUILD_ID,
  CHECK_INTERVAL_MS,
  isNewBuild,
  parseVersion,
  shouldCheck,
} from "./version";
import { readNudgeStore, writeNudgeStore } from "./installNudge";
import { deviceStorage } from "../utils/storage";

/** Chromium's install prompt event (not in the DOM lib) */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export interface PwaState {
  /** The saved beforeinstallprompt (usable once) */
  installPrompt: InstallPromptEvent | null;
  /** Installed during this page's life (appinstalled) */
  installed: boolean;
  /** Another build is deployed (or waiting in the service worker) */
  updateAvailable: boolean;
  /** The room page's state (no install nudge over a playing video or for ghosts); null on other pages */
  room: { playing: boolean; ghost: boolean } | null;
}

const initialState: PwaState = {
  installPrompt: null,
  installed: false,
  updateAvailable: false,
  room: null,
};
let state = initialState;
const listeners = new Set<() => void>();

export function getPwaState() {
  return state;
}

function setState(patch: Partial<PwaState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePwa(): PwaState {
  return useSyncExternalStore(subscribe, getPwaState);
}

/** The room page reports whether a video plays and whether this is a ghost (null when it unmounts) */
export function setRoomActivity(room: PwaState["room"]) {
  const prev = state.room;
  if (
    prev === room ||
    (prev && room && prev.playing === room.playing && prev.ghost === room.ghost)
  ) {
    return;
  }
  setState({ room });
}

let registration: ServiceWorkerRegistration | null = null;

/** The active service worker's registration (notifications go through it), null without one */
export function getSwRegistration(): ServiceWorkerRegistration | null {
  return registration?.active ? registration : null;
}

/** Shows the install prompt; returns whether it was installed. The prompt can only be used once. */
export async function promptInstall(): Promise<boolean> {
  const prompt = state.installPrompt;
  if (!prompt) {
    return false;
  }
  setState({ installPrompt: null });
  try {
    await prompt.prompt();
    return (await prompt.userChoice).outcome === "accepted";
  } catch {
    return false;
  }
}

export interface PwaDeps {
  win: Window;
  /** Service worker and version checks (production builds only) */
  enabled: boolean;
  buildId: string;
  fetchVersion: () => Promise<string | null>;
  reload: () => void;
  now: () => number;
}

const defaultDeps = (): PwaDeps => ({
  win: window,
  enabled: import.meta.env.PROD,
  buildId: BUILD_ID,
  fetchVersion: async () => {
    // Same origin as the page (version.json is part of the client build), never from a cache
    const res = await fetch("/version.json", { cache: "no-store" });
    return res.ok ? parseVersion(await res.json()) : null;
  },
  reload: reloadPage,
  now: Date.now,
});

/** Asks a service worker for its build id (null if it doesn't answer, e.g. an older worker) */
export function askBuild(
  worker: Pick<ServiceWorker, "postMessage">,
  timeoutMs = 3000,
): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(timer);
      resolve(parseVersion(e.data));
    };
    worker.postMessage({ type: "GET_BUILD" }, [channel.port2]);
  });
}

function reloadPage() {
  window.location.reload();
}

let applyUpdateImpl: (() => void) | null = null;

/** "Reload" on the toast: activates the waiting service worker, then reloads (plain reload without one) */
export function applyUpdate() {
  (applyUpdateImpl ?? reloadPage)();
}

/** Starts everything once (index.tsx). Returns a stop function (tests). */
export function startPwa(partial: Partial<PwaDeps> = {}): () => void {
  const deps = { ...defaultDeps(), ...partial };
  const { win } = deps;
  const cleanups: (() => void)[] = [];
  const on = (target: EventTarget, type: string, fn: (e: Event) => void) => {
    target.addEventListener(type, fn);
    cleanups.push(() => target.removeEventListener(type, fn));
  };

  on(win, "beforeinstallprompt", (e) => {
    // Keep it for our own nudge instead of the browser's mini-infobar
    e.preventDefault();
    setState({ installPrompt: e as InstallPromptEvent });
  });
  on(win, "appinstalled", () => {
    writeNudgeStore(deviceStorage, {
      ...readNudgeStore(deviceStorage),
      installed: true,
    });
    setState({ installed: true, installPrompt: null });
  });

  const stop = () => cleanups.forEach((c) => c());
  if (!deps.enabled) {
    return stop;
  }

  const sw =
    "serviceWorker" in win.navigator ? win.navigator.serviceWorker : null;
  let reg: ServiceWorkerRegistration | null = null;
  let reloading = false;

  applyUpdateImpl = () => {
    const waiting = reg?.waiting;
    if (sw && waiting) {
      reloading = true;
      waiting.postMessage({ type: "SKIP_WAITING" });
      // controllerchange reloads; this is the fallback if it never comes
      setTimeout(deps.reload, 4000);
    } else {
      deps.reload();
    }
  };

  const found = () => {
    if (!state.updateAvailable) {
      setState({ updateAvailable: true });
    }
  };

  /** A worker finished installing: another build waits, or this page already runs it (activate it quietly) */
  const onWaiting = async (worker: ServiceWorker) => {
    if (!sw?.controller) {
      // First install: nothing to update
      return;
    }
    const build = await askBuild(worker);
    if (build === deps.buildId) {
      worker.postMessage({ type: "SKIP_WAITING" });
    } else {
      found();
    }
  };

  let lastCheck: number | null = null;
  const check = async () => {
    lastCheck = deps.now();
    reg?.update().catch(() => {});
    try {
      if (isNewBuild(deps.buildId, await deps.fetchVersion())) {
        found();
      }
    } catch {
      // Offline or the server is restarting: try again later
    }
  };

  if (sw) {
    on(sw, "controllerchange", () => {
      if (reloading) {
        deps.reload();
      } else {
        // Another tab activated a new worker: see whether this page is now behind
        void check();
      }
    });
    const register = () => {
      sw.register("/sw.js", { scope: "/", updateViaCache: "none" }).then(
        (r) => {
          reg = r;
          registration = r;
          if (r.waiting) {
            void onWaiting(r.waiting);
          }
          r.addEventListener("updatefound", () => {
            const installing = r.installing;
            installing?.addEventListener("statechange", () => {
              if (installing.state === "installed") {
                void onWaiting(installing);
              }
            });
          });
        },
        (e: unknown) => console.warn("[pwa] service worker failed:", e),
      );
    };
    // After the page has loaded, so it doesn't compete with the app for the network
    if (win.document.readyState === "complete") {
      register();
    } else {
      on(win, "load", register);
    }
  }

  const timer = win.setInterval(() => void check(), CHECK_INTERVAL_MS);
  cleanups.push(() => win.clearInterval(timer));
  const maybeCheck = () => {
    if (
      win.document.visibilityState === "visible" &&
      shouldCheck(lastCheck, deps.now())
    ) {
      void check();
    }
  };
  on(win, "focus", maybeCheck);
  on(win.document, "visibilitychange", maybeCheck);
  return stop;
}

/** For tests */
export function resetPwa() {
  state = initialState;
  registration = null;
  applyUpdateImpl = null;
  listeners.forEach((l) => l());
}

// The service worker registration, the install prompt and new-version detection, with a fake window and worker.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyUpdate,
  askBuild,
  getPwaState,
  getSwRegistration,
  promptInstall,
  resetPwa,
  setRoomActivity,
  startPwa,
  usePwa,
  type InstallPromptEvent,
} from "./pwa";
import { CHECK_INTERVAL_MS, MIN_CHECK_GAP_MS } from "./version";
import { NUDGE_KEY } from "./installNudge";

class FakeWorker extends EventTarget {
  state = "installing";
  constructor(public build: string | null) {
    super();
  }
  postMessage = vi.fn((msg: { type: string }, ports?: MessagePort[]) => {
    if (msg.type === "GET_BUILD" && this.build !== null) {
      ports?.[0].postMessage({ buildId: this.build });
    }
  });
  install() {
    this.state = "installed";
    this.dispatchEvent(new Event("statechange"));
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  active: FakeWorker | null = new FakeWorker("current");
  update = vi.fn(async () => {});
  showNotification = vi.fn(async () => {});
  getNotifications = vi.fn(async () => []);
}

function fakeEnv(
  opts: { sw?: boolean; controller?: boolean; loaded?: boolean } = {},
) {
  const reg = new FakeRegistration();
  const container = Object.assign(new EventTarget(), {
    controller: opts.controller === false ? null : {},
    register: vi.fn(async () => reg),
  });
  const doc = Object.assign(new EventTarget(), {
    readyState: opts.loaded === false ? "loading" : "complete",
    visibilityState: "visible",
  });
  const win = Object.assign(new EventTarget(), {
    navigator: opts.sw === false ? {} : { serviceWorker: container },
    document: doc,
    localStorage: window.localStorage,
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
  }) as unknown as Window;
  return { reg, container, doc, win };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  resetPwa();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(env: ReturnType<typeof fakeEnv>, over: object = {}) {
  const deps = {
    win: env.win,
    enabled: true,
    buildId: "current",
    fetchVersion: vi.fn(async () => "current" as string | null),
    reload: vi.fn(),
    now: vi.fn(() => 1_000_000),
    ...over,
  };
  stop = startPwa(deps);
  return deps;
}

describe("install prompt", () => {
  it("keeps beforeinstallprompt and prompts once", async () => {
    const env = fakeEnv();
    start(env, { enabled: false });
    const event = Object.assign(
      new Event("beforeinstallprompt", { cancelable: true }),
      {
        prompt: vi.fn(async () => {}),
        userChoice: Promise.resolve({ outcome: "accepted" as const }),
      },
    );
    env.win.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(getPwaState().installPrompt).toBe(event);
    expect(await promptInstall()).toBe(true);
    expect(event.prompt).toHaveBeenCalled();
    expect(getPwaState().installPrompt).toBeNull();
    expect(await promptInstall()).toBe(false);
  });

  it("reports a dismissed or failing prompt", async () => {
    const env = fakeEnv();
    start(env, { enabled: false });
    env.win.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt"), {
        prompt: vi.fn(async () => {}),
        userChoice: Promise.resolve({ outcome: "dismissed" }),
      }),
    );
    expect(await promptInstall()).toBe(false);
    env.win.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt"), {
        prompt: vi.fn(async () => {
          throw new Error("already shown");
        }),
      }) as unknown as InstallPromptEvent,
    );
    expect(await promptInstall()).toBe(false);
  });

  it("remembers an install", () => {
    const env = fakeEnv();
    start(env, { enabled: false });
    env.win.dispatchEvent(new Event("appinstalled"));
    expect(getPwaState().installed).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(NUDGE_KEY)!)).toEqual({
      installed: true,
    });
  });

  it("doesn't register a service worker outside production builds", () => {
    const env = fakeEnv();
    start(env, { enabled: false });
    expect(env.container.register).not.toHaveBeenCalled();
  });
});

describe("room activity", () => {
  it("updates subscribers only on changes", () => {
    const { result } = renderHook(() => usePwa());
    act(() => setRoomActivity({ playing: true, ghost: false }));
    const first = result.current;
    expect(first.room).toEqual({ playing: true, ghost: false });
    act(() => setRoomActivity({ playing: true, ghost: false }));
    expect(result.current).toBe(first);
    act(() => setRoomActivity(null));
    expect(result.current.room).toBeNull();
    act(() => setRoomActivity(null));
  });
});

describe("service worker", () => {
  it("registers at the root once the page has loaded", async () => {
    const env = fakeEnv({ loaded: false });
    start(env);
    expect(env.container.register).not.toHaveBeenCalled();
    env.win.dispatchEvent(new Event("load"));
    await flush();
    expect(env.container.register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
    expect(getSwRegistration()).toBe(env.reg);
    env.reg.active = null;
    expect(getSwRegistration()).toBeNull();
  });

  it("logs a failed registration", async () => {
    const env = fakeEnv();
    env.container.register.mockRejectedValue(new Error("no"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    start(env);
    await flush();
    expect(warn).toHaveBeenCalled();
    expect(getSwRegistration()).toBeNull();
  });

  it("offers a waiting worker of another build, and Reload activates it", async () => {
    const env = fakeEnv();
    env.reg.waiting = new FakeWorker("next");
    const deps = start(env);
    await vi.waitFor(() => expect(getPwaState().updateAvailable).toBe(true));
    applyUpdate();
    expect(env.reg.waiting.postMessage).toHaveBeenCalledWith({
      type: "SKIP_WAITING",
    });
    expect(deps.reload).not.toHaveBeenCalled();
    env.container.dispatchEvent(new Event("controllerchange"));
    expect(deps.reload).toHaveBeenCalled();
  });

  it("reloads anyway if the worker never takes over", async () => {
    vi.useFakeTimers();
    const env = fakeEnv();
    const deps = start(env);
    await vi.advanceTimersByTimeAsync(0);
    env.reg.waiting = new FakeWorker("next");
    applyUpdate();
    await vi.advanceTimersByTimeAsync(4000);
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });

  it("quietly activates a waiting worker of this page's own build", async () => {
    const env = fakeEnv();
    const waiting = new FakeWorker("current");
    env.reg.waiting = waiting;
    start(env);
    await vi.waitFor(() =>
      expect(waiting.postMessage).toHaveBeenCalledWith({
        type: "SKIP_WAITING",
      }),
    );
    expect(getPwaState().updateAvailable).toBe(false);
  });

  it("treats a worker that doesn't tell its build as an update", async () => {
    vi.useFakeTimers();
    const env = fakeEnv();
    env.reg.waiting = new FakeWorker(null);
    start(env);
    await vi.advanceTimersByTimeAsync(3000);
    expect(getPwaState().updateAvailable).toBe(true);
  });

  it("finds updates installed later, but not the first install", async () => {
    const env = fakeEnv({ controller: false });
    start(env);
    await flush();
    const first = new FakeWorker("current");
    env.reg.installing = first;
    env.reg.dispatchEvent(new Event("updatefound"));
    first.install();
    await flush();
    expect(first.postMessage).not.toHaveBeenCalled();

    env.container.controller = {};
    const next = new FakeWorker("next");
    env.reg.installing = next;
    env.reg.dispatchEvent(new Event("updatefound"));
    next.dispatchEvent(new Event("statechange")); // still installing
    next.install();
    await vi.waitFor(() => expect(getPwaState().updateAvailable).toBe(true));
    // An update event without a worker
    env.reg.installing = null;
    env.reg.dispatchEvent(new Event("updatefound"));
  });

  it("checks the server when another tab activated a new worker", async () => {
    const env = fakeEnv();
    const deps = start(env, { fetchVersion: vi.fn(async () => "next") });
    env.container.dispatchEvent(new Event("controllerchange"));
    await vi.waitFor(() => expect(getPwaState().updateAvailable).toBe(true));
    expect(deps.reload).not.toHaveBeenCalled();
  });
});

describe("version checks", () => {
  it("checks every 30 minutes and on focus (throttled)", async () => {
    vi.useFakeTimers();
    const env = fakeEnv({ sw: false });
    let now = 1_000_000;
    const fetchVersion = vi.fn(async () => "current");
    start(env, { fetchVersion, now: () => now });
    env.win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchVersion).toHaveBeenCalledTimes(1);
    env.win.dispatchEvent(new Event("focus"));
    expect(fetchVersion).toHaveBeenCalledTimes(1);
    now += MIN_CHECK_GAP_MS;
    (env.doc as unknown as { visibilityState: string }).visibilityState =
      "hidden";
    env.doc.dispatchEvent(new Event("visibilitychange"));
    expect(fetchVersion).toHaveBeenCalledTimes(1);
    (env.doc as unknown as { visibilityState: string }).visibilityState =
      "visible";
    env.doc.dispatchEvent(new Event("visibilitychange"));
    expect(fetchVersion).toHaveBeenCalledTimes(2);
    fetchVersion.mockResolvedValue("next");
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(fetchVersion).toHaveBeenCalledTimes(3);
    expect(getPwaState().updateAvailable).toBe(true);
  });

  it("asks the registration to update too, and survives failures", async () => {
    const env = fakeEnv();
    env.reg.update.mockRejectedValue(new Error("offline"));
    const fetchVersion = vi.fn(async () => {
      throw new Error("offline");
    });
    start(env, { fetchVersion });
    await flush();
    env.win.dispatchEvent(new Event("focus"));
    await flush();
    expect(env.reg.update).toHaveBeenCalled();
    expect(getPwaState().updateAvailable).toBe(false);
  });

  it("Reload without a waiting worker just reloads", () => {
    const env = fakeEnv({ sw: false });
    const deps = start(env);
    applyUpdate();
    expect(deps.reload).toHaveBeenCalled();
  });

  it("reads version.json without caches by default", async () => {
    const fetchMock = vi.fn(async () => Response.json({ buildId: "next" }));
    vi.stubGlobal("fetch", fetchMock);
    const env = fakeEnv({ sw: false });
    stop = startPwa({ win: env.win, enabled: true, buildId: "current" });
    env.win.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(getPwaState().updateAvailable).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith("/version.json", {
      cache: "no-store",
    });
    fetchMock.mockResolvedValue(new Response("", { status: 404 }));
  });
});

describe("before startPwa", () => {
  it("Reload reloads the page", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    applyUpdate();
    expect(reload).toHaveBeenCalled();
  });
});

describe("askBuild", () => {
  it("gives null when the worker doesn't answer", async () => {
    vi.useFakeTimers();
    const p = askBuild(new FakeWorker(null) as unknown as ServiceWorker, 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toBeNull();
  });
});

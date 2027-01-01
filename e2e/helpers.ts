import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  expect,
  request,
  test as base,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";
import { io as connect } from "socket.io-client";
import { E2E_ADMIN, E2E_PASSWORD, MEDIA_PORT, RESTART_PORT } from "./env.ts";

/**
 * The fixture host (e2e/media-server.ts). long.webm = 10 min, short.webm = 60 s (VP8, silent); two-audio.webm = 60 s
 * with an English (440 Hz) and a Japanese (1000 Hz) audio track; HLS and DASH = the same 60 s (VP9 + Opus).
 */
export const MEDIA = `http://127.0.0.1:${MEDIA_PORT}`;
export const LONG = `${MEDIA}/long.webm`;
export const SHORT = `${MEDIA}/short.webm`;
export const TWO_AUDIO = `${MEDIA}/two-audio.webm`;
export const HLS = `${MEDIA}/stream/master.m3u8`;
export const DASH = `${MEDIA}/stream/stream.mpd`;
export const fixture = (name: string) =>
  path.join(import.meta.dirname, "fixtures", name);

/** Creates a room through the API (open mode: everyone is the platform owner). Returns "/<roomId>". */
export async function createRoom(baseURL: string, video?: string) {
  const res = await fetch(`${baseURL}/createRoom`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(video ? { video } : {}),
  });
  expect(res.ok).toBe(true);
  return ((await res.json()) as { name: string }).name;
}

export type Viewer = { page: Page; context: BrowserContext; label: string };
export type StorageState = Exclude<
  BrowserContextOptions["storageState"],
  string | undefined
>;
export type Member = { username: string; storageState: StorageState };

export type JoinOptions = BrowserContextOptions & {
  /** Runs in the page before any of its scripts */
  initScript?: () => void;
  /** Wait for the room page (false: e.g. a join screen is expected) */
  waitForRoom?: boolean;
};

export type Join = (
  roomPath: string | null,
  label: string,
  options?: JoinOptions,
) => Promise<Viewer>;

/** A server of the test's own, which it can stop and start again (open mode) */
export type OwnServer = {
  url: string;
  start: (opts?: { keepData?: boolean }) => Promise<void>;
  stop: () => Promise<void>;
};

/**
 * `test` with:
 * - `join(roomPath, label, options?)`: a new browser context (a separate person) with the room open and its socket
 *   connected (roomPath null: a blank page). Contexts are closed after the test, which fails if any page threw
 *   (`test.use({ allowedPageErrors: /…/ })` for errors a test causes on purpose).
 * - `ownServer`: a server to stop and restart.
 * - on the accounts server: `owner` (the platform owner's session) and `member()` (a new account from an invite).
 */
export const test = base.extend<
  {
    allowedPageErrors: RegExp | undefined;
    join: Join;
    ownServer: OwnServer;
    member: () => Promise<Member>;
  },
  { owner: StorageState }
>({
  allowedPageErrors: [undefined, { option: true }],
  join: async ({ browser, baseURL, allowedPageErrors }, use) => {
    const contexts: BrowserContext[] = [];
    const errors: string[] = [];
    await use(
      async (
        roomPath,
        label,
        { initScript, waitForRoom: wait = true, ...options } = {},
      ) => {
        const context = await browser.newContext({
          baseURL,
          permissions: ["camera", "microphone"],
          ...options,
        });
        contexts.push(context);
        await noExternalIce(context);
        await fakeEmojiData(context);
        if (initScript) {
          // Not on the blank page a context starts with, nor in frames that failed to load (no localStorage there)
          await context.addInitScript({
            content: `if (/^https?:/.test(location.protocol)) (${initScript})();`,
          });
        }
        context.on("weberror", (e) => {
          const error = e.error();
          if (!allowedPageErrors?.test(error.message)) {
            errors.push(`[${label}] ${error.stack ?? error.message}`);
          }
        });
        const page = await context.newPage();
        if (roomPath === null) {
          return { page, context, label };
        }
        await page.goto(`/watch${roomPath}`);
        if (wait) {
          await waitForRoom(page);
        }
        return { page, context, label };
      },
    );
    await Promise.all(contexts.map((c) => c.close()));
    expect(errors, "errors thrown in the pages").toEqual([]);
  },
  // eslint-disable-next-line no-empty-pattern
  ownServer: async ({}, use, testInfo) => {
    const port = RESTART_PORT + testInfo.parallelIndex;
    const url = `http://127.0.0.1:${port}`;
    let server: ChildProcess | undefined;
    const stop = async () => {
      const running = server;
      server = undefined;
      if (running && running.exitCode === null) {
        const exited = new Promise((resolve) => running.once("exit", resolve));
        running.kill("SIGTERM");
        await exited;
      }
    };
    await use({
      url,
      stop,
      start: async ({ keepData = false } = {}) => {
        server = spawn(
          process.execPath,
          [path.join(import.meta.dirname, "serve.ts"), String(port)],
          {
            stdio: "ignore",
            env: { ...process.env, E2E_KEEP_DATA: keepData ? "1" : "" },
          },
        );
        const up = () =>
          fetch(`${url}/ping`).then(
            (r) => r.ok,
            () => false,
          );
        await expect.poll(up, { timeout: 20_000 }).toBe(true);
      },
    });
    await stop();
  },
  owner: [
    async ({}, use, workerInfo) => {
      const { baseURL } = workerInfo.project.use;
      const api = await request.newContext({ baseURL });
      const res = await api.post("/login", {
        data: { username: E2E_ADMIN, password: E2E_PASSWORD },
      });
      expect(res.ok()).toBe(true);
      await use(await api.storageState());
      await api.dispose();
    },
    { scope: "worker" },
  ],
  member: async ({ baseURL, owner }, use) => {
    await use(async () => {
      const token = await createInvite(baseURL!, owner);
      const username = uniqueName();
      const api = await request.newContext({ baseURL });
      const res = await api.post(`/invites/${token}/accept`, {
        data: { username, password: MEMBER_PASSWORD },
      });
      expect(res.ok()).toBe(true);
      const storageState = await api.storageState();
      await api.dispose();
      return { username, storageState };
    });
  },
});

export const MEMBER_PASSWORD = "member-password";

/** A username nobody had before: a retry or --repeat-each runs against the same database */
export const uniqueName = () => `sam-${randomUUID().slice(0, 8)}`;

export async function createInvite(baseURL: string, owner: StorageState) {
  const api = await request.newContext({ baseURL, storageState: owner });
  const res = await api.post("/admin/invites");
  expect(res.ok()).toBe(true);
  const { token } = (await res.json()) as { token: string };
  await api.dispose();
  return token;
}

/** A room hosted by whoever `page` is signed in as. Returns "/<roomId>". */
export async function hostRoom(page: Page, video?: string) {
  const res = await page.request.post("/createRoom", {
    data: video ? { video } : {},
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { name: string }).name;
}

/** The emoji picker gets its data from a CDN: one emoji of our own instead */
async function fakeEmojiData(context: BrowserContext) {
  await context.route("https://cdn.jsdelivr.net/**", (route) =>
    route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: {
        categories: [{ id: "people", emojis: ["grinning"] }],
        emojis: {
          grinning: {
            id: "grinning",
            name: "Grinning Face",
            keywords: ["smile"],
            skins: [{ unified: "1f600", native: "\u{1F600}" }],
            version: 1,
          },
        },
        aliases: {},
        sheet: { cols: 61, rows: 61 },
      },
    }),
  );
}

/** Calls need ICE servers; hand out an unreachable local STUN server so tests never contact Cloudflare. */
export async function noExternalIce(context: BrowserContext) {
  await context.route("**/iceServers", (route) =>
    route.fulfill({ json: [{ urls: "stun:127.0.0.1:9" }] }),
  );
}

/** Logs in on the accounts server (the "auth" project) and waits for Home */
export async function login(
  page: Page,
  username = E2E_ADMIN,
  password = E2E_PASSWORD,
) {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("button", { name: "Create room" })).toBeVisible();
}

/** The room page is up: the player is rendered and the chat input exists. */
export async function waitForRoom(page: Page) {
  await expect(page.locator("#leftVideo")).toBeAttached({ timeout: 20_000 });
  await expect(
    page.getByRole("textbox", { name: "Message" }).first(),
  ).toBeVisible();
}

export type MediaState = {
  src: string;
  time: number;
  duration: number;
  paused: boolean;
  rate: number;
  readyState: number;
};

export function media(page: Page): Promise<MediaState> {
  return page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>("#leftVideo");
    return {
      src: (v?.currentSrc ?? "").split("#")[0],
      time: v?.currentTime ?? -1,
      duration: v?.duration ?? NaN,
      paused: v?.paused ?? true,
      rate: v?.playbackRate ?? 1,
      readyState: v?.readyState ?? 0,
    };
  });
}

/** Waits until the player's state matches. */
export async function expectMedia(
  page: Page,
  check: (m: MediaState) => boolean,
  message: string,
  timeout = 15_000,
) {
  await expect
    .poll(
      async () => {
        const m = await media(page);
        return check(m) ? true : JSON.stringify(m);
      },
      { message, timeout },
    )
    .toBe(true);
}

/** Expects the condition to hold continuously for `ms` (e.g. a seek doesn't snap back). */
export async function expectMediaStays(
  page: Page,
  check: (m: MediaState) => boolean,
  message: string,
  ms = 4000,
) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const m = await media(page);
    expect(check(m), `${message}: ${JSON.stringify(m)}`).toBe(true);
    await page.waitForTimeout(250);
  }
}

export const playing = (src: string) => (m: MediaState) =>
  m.src === src && !m.paused && m.readyState >= 2;

/** Plays a URL for the whole room through the source picker ("/", type, Enter). */
export async function playUrl(page: Page, url: string, { queue = false } = {}) {
  await focusPlayer(page);
  await page.keyboard.press("/");
  const input = page.getByRole("combobox", { name: "Search or paste a link" });
  await expect(input).toBeFocused();
  await input.fill(url);
  await page.keyboard.press(queue ? "Shift+Enter" : "Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Moves focus out of inputs so the player's keyboard shortcuts apply. */
export async function focusPlayer(page: Page) {
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur?.(),
  );
}

/** Wakes the auto-hiding controls by moving the mouse over the player. */
export async function showControls(page: Page) {
  await dismissUnmute(page);
  const box = await page.locator("#leftVideo").boundingBox();
  if (!box) throw new Error("no video box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(
    box.x + box.width / 2 + 10,
    box.y + box.height / 2 + 10,
  );
}

export async function sendChat(page: Page, text: string) {
  const input = page.getByRole("textbox", { name: "Message" }).first();
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toHaveValue("");
}

/**
 * Clicks the seek bar at `seconds` (a room-wide seek), like a person would: wake the controls, then click once the bar
 * is visible, still and actually under the pointer (Playwright's actionability checks retry until then).
 */
export async function seekBarTo(page: Page, seconds: number) {
  const { duration } = await media(page);
  await showControls(page);
  const bar = page.getByRole("slider", { name: "Seek" });
  await expect(bar).toBeVisible();
  await expect(bar).not.toHaveAttribute("aria-disabled", "true");
  const box = await bar.boundingBox();
  if (!box) throw new Error("no seek bar");
  await bar.click({
    position: { x: (box.width * seconds) / duration, y: box.height / 2 },
  });
}

/**
 * When the browser blocks autoplay with sound, the player shows an "Unmute" scrim over everything and the first click
 * only unmutes. Click it away first, as a person would.
 */
export async function dismissUnmute(page: Page) {
  // The control bar's Unmute button is an icon: only this one has the word on it
  const scrim = page.locator("button", { hasText: /^Unmute$/ });
  if (await scrim.isVisible()) {
    await scrim.click();
    await expect(scrim).toHaveCount(0);
  }
}

/** Presses a player shortcut, like someone who just clicked the page */
export async function shortcut(page: Page, key: string) {
  await focusPlayer(page);
  await page.keyboard.press(key);
}

/** Both (or all) play within `seconds` of each other */
export async function expectInSync(viewers: Viewer[], seconds = 2) {
  await expect
    .poll(
      async () => {
        const times = (
          await Promise.all(viewers.map((v) => media(v.page)))
        ).map((m) => m.time);
        return Math.max(...times) - Math.min(...times);
      },
      { message: "viewers are in sync", timeout: 20_000 },
    )
    .toBeLessThan(seconds);
}

/** Loses the page's network (its room connection drops at once; WebRTC goes on) */
export const goOffline = (v: Viewer) => v.context.setOffline(true);
export const goOnline = (v: Viewer) => v.context.setOffline(false);

/** Opens the ⋯ menu's `item` */
export async function moreMenu(page: Page, item: string | RegExp) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** The room's chat in the sidebar (or the phone's sheet) */
export const chatLog = (page: Page) =>
  page.getByRole("log", { name: "Chat messages" }).first();

export async function openPeople(page: Page) {
  await page.getByRole("tab", { name: /People/ }).click();
}

/** Opens Room settings (with the password, for whoever has the room controls) */
export async function openPasswordSettings(page: Page) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Room settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The room password, as the host reads it in Room settings */
export async function readRoomPassword(page: Page) {
  const dialog = await openPasswordSettings(page);
  if (await dialog.getByRole("button", { name: "Show password" }).isVisible()) {
    await dialog.getByRole("button", { name: "Show password" }).click();
  }
  const value = dialog.getByLabel("Room password", { exact: true });
  await expect(value).not.toContainText("•");
  const password = (await value.textContent())!.trim();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  return password;
}

/** Answers the anonymous guest's one-time name prompt */
export async function nameGuest(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name: "What should we call you?" });
  // Prefilled with a random name
  await expect(dialog.getByLabel("Your name")).not.toHaveValue("");
  await dialog.getByLabel("Your name").fill(name);
  await dialog.getByRole("button", { name: "Join the room" }).click();
  await expect(dialog).toHaveCount(0);
}

/** Init script: the browser's screen picker hands out a moving picture (a canvas) instead of a real screen */
export function fakeScreen() {
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const g = canvas.getContext("2d")!;
    let n = 0;
    setInterval(() => {
      g.fillStyle = `hsl(${n++ % 360} 80% 50%)`;
      g.fillRect(0, 0, 320, 180);
    }, 50);
    const stream = canvas.captureStream(20);
    (window as any).__screen = stream;
    return stream;
  };
}

/** What the source picker attaches to an episode it plays (the fake IntroDB in media-server.ts knows tt9000101) */
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt9000101:1:1",
  imdbId: "tt9000101",
  season: 1,
  episode: 1,
  title: "The e2e Show",
  episodeTitle: "Pilot",
  poster: null,
  bingeGroup: null,
};

/**
 * Sends CMD:videoMeta for `url` like the picker does (the e2e can't reach AIOStreams), from a socket of its own.
 * Resolves once the episode's timestamps are in.
 */
export async function attachMeta(baseURL: string, room: string, url: string) {
  const socket = connect(`${baseURL}${room}`, {
    transports: ["websocket"],
    query: { clientId: randomUUID() },
    auth: { sessionId: randomUUID() + randomUUID() },
    forceNew: true,
    reconnection: false,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    const arrived = new Promise<void>((resolve) =>
      socket.on("REC:episodeSegments", (info: EpisodeSegmentsInfo | null) => {
        if (info?.video === url) {
          resolve();
        }
      }),
    );
    socket.emit("CMD:videoMeta", { url, meta: META });
    await arrived;
  } finally {
    socket.disconnect();
  }
}

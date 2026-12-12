import { expect, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
  createRoom,
  expectMedia,
  media,
  playUrl,
  playing,
  test,
} from "./helpers.ts";

/**
 * Records the page's Media Session action handlers on window.__ms, so the test can press the "lock screen" buttons
 * (headless Chromium has no OS media controls to click).
 */
function recordMediaSession() {
  const handlers: Record<string, ((d: object) => void) | null> = {};
  (window as any).__ms = handlers;
  const session = navigator.mediaSession;
  const original = session.setActionHandler.bind(session);
  session.setActionHandler = (action, handler) => {
    original(action, handler);
    handlers[action] = handler as any;
  };
}

/** Presses a media session button like the OS would */
const press = (page: Page, action: string, details: object = {}) =>
  page.evaluate(
    ([a, d]) => (window as any).__ms[a as string]?.({ action: a, ...d }),
    [action, details] as const,
  );

const session = (page: Page) =>
  page.evaluate(() => ({
    title: navigator.mediaSession.metadata?.title ?? null,
    album: navigator.mediaSession.metadata?.album ?? null,
    state: navigator.mediaSession.playbackState,
    actions: Object.entries((window as any).__ms)
      .filter(([, h]) => h)
      .map(([a]) => a)
      .sort(),
  }));

test("media keys / lock screen control the room like the on-screen controls", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A", { initScript: recordMediaSession });
  const b = await join(room, "B");

  // Nothing playing: no session
  expect(await session(a.page)).toMatchObject({ title: null, actions: [] });

  await playUrl(a.page, `${LONG}#wp-name=Movie%20night`);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  await expect
    .poll(() => session(a.page))
    .toMatchObject({
      title: "Movie night",
      state: "playing",
      actions: ["pause", "play", "seekbackward", "seekforward", "seekto"],
    });
  expect((await session(a.page)).album).toBeTruthy();

  // Pause from A's lock screen pauses B too
  await press(a.page, "pause");
  for (const v of [a, b]) {
    await expectMedia(v.page, (m) => m.paused, `${v.label} paused`);
  }
  await expect.poll(async () => (await session(a.page)).state).toBe("paused");
  await press(a.page, "play");
  for (const v of [a, b]) {
    await expectMedia(v.page, (m) => !m.paused, `${v.label} playing again`);
  }

  // Seek buttons and the scrubber move everyone
  const before = (await media(b.page)).time;
  await press(a.page, "seekforward");
  await expectMedia(b.page, (m) => m.time >= before + 8, "B after +10 s");
  await press(a.page, "seekto", { seekTime: 300 });
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => Math.abs(m.time - 300) < 10,
      `${v.label} at ~5:00`,
    );
  }

  // Next track appears with a queued item and plays it for everyone (the queue's Play now)
  await playUrl(b.page, SHORT, { queue: true });
  await expect
    .poll(async () => (await session(a.page)).actions)
    .toContain("nexttrack");
  await press(a.page, "nexttrack");
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(SHORT), `${v.label} plays the next`);
  }
  await expect
    .poll(async () => (await session(a.page)).actions)
    .not.toContain("nexttrack");
});

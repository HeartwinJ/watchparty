import { expect, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
  createRoom,
  expectInSync,
  expectMedia,
  focusPlayer,
  goOffline,
  goOnline,
  media,
  playUrl,
  playing,
  seekBarTo,
  sendChat,
  test,
  waitForRoom,
} from "./helpers.ts";

const chat = (page: Page) =>
  page.getByRole("log", { name: "Chat messages" }).first();
const banner = (page: Page) => page.getByText("Reconnecting...");

test("what someone presses while offline never reaches the room, but their chat message does", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays");
  await expectMedia(b.page, playing(LONG), "B plays");

  await b.context.setOffline(true);
  await expect(banner(b.page)).toBeVisible();
  await focusPlayer(b.page);
  await b.page.keyboard.press("k");
  await expect(b.page.getByText("You're offline").first()).toBeVisible();
  await expectMedia(b.page, (m) => m.paused, "B paused only for themselves");
  await sendChat(b.page, "typed in a tunnel");

  await b.context.setOffline(false);
  await expect(banner(b.page)).toHaveCount(0, { timeout: 20_000 });
  // The message waited for the connection. A replayed pause would have been sent before it
  await expect(chat(a.page)).toContainText("typed in a tunnel");
  await expect(chat(a.page)).not.toContainText("paused the video");
  // The ready check may hold the room for a moment while B loads; a replayed pause would stay
  await expectMedia(a.page, playing(LONG), "A still plays");
  // B follows the room again
  await expectMedia(b.page, playing(LONG), "B plays again");
  await expect
    .poll(async () =>
      Math.abs((await media(a.page)).time - (await media(b.page)).time),
    )
    .toBeLessThan(3);
});

test("the video keeps playing under a small notice, which goes away by itself", async ({
  join,
  ownServer,
}) => {
  const { url } = ownServer;
  await ownServer.start();
  const room = await createRoom(url, LONG);
  const { page } = await join(null, "A");
  // Counts every time the full-screen card shows up, however briefly
  await page.addInitScript(() => {
    (window as any).__cards = 0;
    new MutationObserver(() => {
      if (document.querySelector('[role="alertdialog"]')) {
        (window as any).__cards++;
      }
    }).observe(document, { childList: true, subtree: true });
  });
  // The client says when an attempt to reconnect failed
  let failedAttempts = 0;
  page.on("console", (m) => {
    if (m.type() === "error" && m.text().includes("websocket error")) {
      failedAttempts++;
    }
  });
  await page.goto(`${url}/watch${room}`);
  await waitForRoom(page);
  await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
  await focusPlayer(page);
  await page.keyboard.press("k");
  await expectMedia(page, playing(LONG), "A plays");

  await ownServer.stop();
  await expect(banner(page)).toBeVisible();
  await expect.poll(() => failedAttempts).toBeGreaterThan(1);
  await expect(banner(page)).toBeVisible();
  const before = await media(page);
  await expectMedia(
    page,
    (m) => !m.paused && m.time > before.time,
    "still playing while the server is down",
  );

  await ownServer.start({ keepData: true });
  await expect(banner(page)).toHaveCount(0, { timeout: 20_000 });
  await expectMedia(page, playing(LONG), "playing after the restart");
  await sendChat(page, "back again");
  await expect(chat(page)).toContainText("back again");
  expect(await page.evaluate(() => (window as any).__cards)).toBe(0);
});

test("someone who drops out while holding Space doesn't leave the room at double speed", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  const normal = (m: { rate: number }) => m.rate > 0.9 && m.rate < 1.1;
  await focusPlayer(b.page);
  await b.page.keyboard.down("Space");
  await expectMedia(a.page, (m) => m.rate > 1.8, "A is at double speed");
  await goOffline(b);
  await expectMedia(a.page, normal, "A is back to normal");
  await b.page.keyboard.up("Space");
  await expectMedia(b.page, normal, "B too, as soon as Space is released");
  await goOnline(b);
  await expect(banner(b.page)).toHaveCount(0, { timeout: 20_000 });
  await expectInSync([a, b]);
  for (const v of [a, b]) {
    await expectMedia(v.page, normal, `${v.label} plays at normal speed`);
  }
});

test("a connection that drops for a moment, twice, never pauses the others", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  await expectInSync([a, b]);
  // Every pause of A's video from here on, however short
  await a.page.evaluate(() => {
    (window as any).__pauses = 0;
    document
      .querySelector("#leftVideo")!
      .addEventListener("pause", () => (window as any).__pauses++);
  });
  for (let i = 0; i < 2; i++) {
    await goOffline(b);
    await expect(banner(b.page)).toBeVisible();
    await goOnline(b);
    await expect(banner(b.page)).toHaveCount(0, { timeout: 12_000 });
  }
  const { time } = await media(a.page);
  await expectMedia(a.page, (m) => m.time > time + 2, "A keeps playing");
  expect(await a.page.evaluate(() => (window as any).__pauses)).toBe(0);
  await expectInSync([a, b]);
});

test("after a server restart everyone is back in the same room: video, queue, chat and sync", async ({
  join,
  ownServer,
}) => {
  const { url } = ownServer;
  await ownServer.start();
  const room = await createRoom(url);
  const people = [await join(null, "A"), await join(null, "B")];
  const [a, b] = people;
  for (const v of people) {
    await v.page.goto(`${url}/watch${room}`);
    await waitForRoom(v.page);
  }
  await playUrl(a.page, LONG);
  for (const v of people) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  await playUrl(b.page, `${SHORT}#wp-name=Kept%20item`, { queue: true });
  await sendChat(b.page, "before the restart");
  await expect(chat(a.page)).toContainText("before the restart");

  await ownServer.stop();
  for (const v of people) {
    await expect(banner(v.page)).toBeVisible();
  }
  await ownServer.start({ keepData: true });
  for (const v of people) {
    await expect(banner(v.page)).toHaveCount(0, { timeout: 20_000 });
    await expect(v.page.getByRole("tab", { name: /People\s*2/ })).toBeVisible();
  }
  for (const v of people) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays again`);
  }
  await expectInSync(people);
  // The room works, both ways
  await seekBarTo(a.page, 300);
  for (const v of people) {
    await expectMedia(v.page, (m) => m.time > 290, `${v.label} seeked`);
  }
  await sendChat(a.page, "after the restart");
  await expect(chat(b.page)).toContainText("after the restart");
  await expect(chat(b.page)).toContainText("before the restart");
  await b.page.getByRole("tab", { name: /Queue/ }).click();
  await expect(b.page.getByRole("list", { name: "Up next" })).toContainText(
    "Kept item",
  );
});

import { expect, type Page } from "@playwright/test";
import {
  LONG,
  createRoom,
  expectMedia,
  focusPlayer,
  media,
  playUrl,
  playing,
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

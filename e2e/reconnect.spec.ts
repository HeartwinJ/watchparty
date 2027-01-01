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

import { expect } from "@playwright/test";
import {
  LONG,
  createRoom,
  dismissUnmute,
  expectMedia,
  focusPlayer,
  media,
  playing,
  test,
} from "./helpers.ts";

test("controls focused with the keyboard get their own keys; after a click Space still plays and pauses", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!, LONG);
  const { page } = await join(room, "A");
  await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
  await dismissUnmute(page);
  const key = page.keyboard;

  // A segmented control: arrows change it instead of seeking
  await page.getByRole("tab", { name: /Queue/ }).click();
  const upNext = page.getByRole("radio", { name: /Up next/ });
  const later = page.getByRole("radio", { name: /Watch later/ });
  await expect(upNext).toBeChecked();
  await key.press("Tab");
  await expect(upNext).toBeFocused();
  await key.press("ArrowRight");
  await expect(later).toBeChecked();
  expect((await media(page)).time).toBe(0);

  // Tabs
  await page.getByRole("tab", { name: /Queue/ }).focus();
  await key.press("ArrowRight");
  await expect(page.getByRole("tab", { name: /History/ })).toBeFocused();
  expect((await media(page)).time).toBe(0);

  // A menu item and a switch
  await page.getByRole("button", { name: "More options" }).focus();
  await key.press("Space");
  const item = page.getByRole("menuitem", { name: "Room settings" });
  await expect(item).toBeVisible();
  await item.focus();
  await key.press("Space");
  const settings = page.getByRole("dialog", { name: "Room settings" });
  await expect(settings).toBeVisible();
  await key.press("Escape");
  await expect(settings).toHaveCount(0);
  expect((await media(page)).paused).toBe(true);

  // A button reached with Tab: Space presses it
  await page
    .getByRole("button", { name: /^(Copy invite link|Invite)$/ })
    .focus();
  const hide = page.getByRole("button", { name: "Hide sidebar" });
  await key.press("Tab");
  await expect(hide).toBeFocused();
  await key.press("Space");
  const show = page.getByRole("button", { name: "Show sidebar" });
  await expect(show).toBeVisible();
  expect((await media(page)).paused).toBe(true);

  // The same button after a mouse click: Space is play/pause, as often as it's pressed
  await focusPlayer(page);
  await show.click();
  await expect(hide).toBeVisible();
  await key.press("Space");
  await expectMedia(page, playing(LONG), "Space plays after a click");
  await key.press("Space");
  await expectMedia(page, (m) => m.paused, "Space pauses after a click");
  await expect(hide).toBeVisible();
});

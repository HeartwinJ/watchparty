import { expect } from "@playwright/test";
import {
  LONG,
  MEDIA,
  createRoom,
  expectMedia,
  focusPlayer,
  playing,
  seekBarTo,
  test,
} from "./helpers.ts";

test("a stall mid-play shows the buffering spinner, and it goes once the data arrives", async ({
  join,
  baseURL,
}, testInfo) => {
  const room = await createRoom(baseURL!, LONG);
  // The browser only gets the first 40 KB of long.webm until the test releases it (e2e/media-server.ts). Chromium
  // reads in 32 KB blocks, so it can play up to ~1:36 and runs out of data on its own ~10 s after a seek to 1:25.
  const token = `spinner-${testInfo.testId}-${testInfo.retry}`;
  const a = await join(room, "A", {
    extraHTTPHeaders: { "x-e2e-throttle": `${token}:40000` },
  });
  const { page } = a;

  // Ready check off, so the stall doesn't pause the room (which would hide the spinner)
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Room settings" });
  const readyCheck = dialog.getByRole("switch", { name: /Ready check/ });
  // Controlled by the room settings: flips once the server echoes the change
  await readyCheck.click({ force: true });
  await expect(readyCheck).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await focusPlayer(page);
  await page.keyboard.press("k");
  await expectMedia(page, playing(LONG), "plays");
  const spinner = page.getByRole("status", { name: "Buffering" });
  await expect(spinner).toHaveCount(0);
  await seekBarTo(page, 85);
  await expectMedia(page, (m) => !m.paused && m.time > 86, "plays from 1:25");

  // Runs out of data while still "playing"
  await expect(spinner).toBeVisible({ timeout: 30_000 });
  const stuck = await page.evaluate(
    () => document.querySelector<HTMLVideoElement>("#leftVideo")!.currentTime,
  );
  expect(stuck).toBeGreaterThan(86);
  expect(stuck).toBeLessThan(100);

  await fetch(`${MEDIA}/__release?token=${token}`);
  await expectMedia(
    page,
    (m) => !m.paused && m.time > stuck + 1,
    "plays on",
    20_000,
  );
  await expect(spinner).toHaveCount(0);
});

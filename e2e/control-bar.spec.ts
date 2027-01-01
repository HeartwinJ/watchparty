import { expect, type Page } from "@playwright/test";
import {
  LONG,
  attachMeta,
  createRoom,
  expectMedia,
  showControls,
  test,
} from "./helpers.ts";

const toolbar = (page: Page) =>
  page.getByRole("toolbar", { name: "Player controls" });

/** Names of the bar's visible controls that stick out of the player, and how far the bar overflows */
const overflow = (page: Page) =>
  toolbar(page).evaluate((bar) => {
    const box = bar.getBoundingClientRect();
    const out = [...bar.querySelectorAll("button, input, span")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 && (r.right > box.right + 0.5 || r.left < box.left - 0.5)
        );
      })
      .map((el) => el.getAttribute("aria-label") ?? el.textContent);
    return { out, extra: bar.scrollWidth - bar.clientWidth };
  });

const FITS = { out: [], extra: 0 };

for (const [width, height] of [
  [844, 390],
  [820, 1180],
  [740, 900],
  [1024, 768],
  [390, 844],
]) {
  test(`the control bar fits at ${width}x${height}`, async ({
    join,
    baseURL,
  }) => {
    const room = await createRoom(baseURL!, LONG);
    const { page } = await join(room, "A", {
      viewport: { width, height },
      // Volume boost on: its badge sits in the bar too
      initScript: () => {
        localStorage.setItem("wp-volume-boost", "2");
        localStorage.setItem("wp-night-mode", "1");
      },
    });
    await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
    // An episode: the bar has its Episodes button as well
    await attachMeta(baseURL!, room, LONG);
    await showControls(page);
    await expect(
      toolbar(page).getByRole("button", { name: "Episodes" }),
    ).toBeVisible();
    await expect.poll(() => overflow(page)).toEqual(FITS);

    const volume = toolbar(page).getByRole("slider", { name: "Volume" });
    const phone = width <= 768;
    if (!phone) {
      // Nothing without another way in went missing
      for (const name of [
        /^(Mute|Unmute)$/,
        "Subtitles",
        "Audio",
        /^Playback speed/,
        "Loop",
        "Picture in picture",
      ]) {
        await expect(toolbar(page).getByRole("button", { name })).toBeVisible();
      }
      // The volume slider slides out next to its button
      await toolbar(page)
        .getByRole("button", { name: /^(Mute|Unmute)$/ })
        .hover();
      await expect
        .poll(async () => (await volume.boundingBox())?.width ?? 0)
        .toBeGreaterThan(40);
      await expect.poll(() => overflow(page)).toEqual(FITS);
    }

    // With the sidebar away (or in fullscreen) the bar also has the sync pill and the chat button
    await toolbar(page)
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();
    await expect
      .poll(() => page.evaluate(() => Boolean(document.fullscreenElement)))
      .toBe(true);
    if (!phone) {
      await expect(
        toolbar(page).getByRole("button", { name: /^(Show|Hide) chat/ }),
      ).toBeVisible();
    }
    await expect.poll(() => overflow(page)).toEqual(FITS);
    await toolbar(page)
      .getByRole("button", { name: "Exit fullscreen" })
      .click();
    await expect
      .poll(() => page.evaluate(() => Boolean(document.fullscreenElement)))
      .toBe(false);
  });
}

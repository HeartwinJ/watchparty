import { expect, type Page } from "@playwright/test";
import {
  TWO_AUDIO,
  createRoom,
  expectInSync,
  expectMedia,
  playUrl,
  playing,
  test,
} from "./helpers.ts";

// A browser as it ships: no sound before someone touches the page (the "autoplay" project, without the flag that
// allows it everywhere else). Only files with sound are held back, so these use one.

const muted = (page: Page) =>
  page.evaluate(
    () => document.querySelector<HTMLVideoElement>("#leftVideo")!.muted,
  );
const unmute = (page: Page) =>
  page.getByRole("button", { name: "Unmute" }).first();

test("joining while something plays starts it silently, in sync; one click anywhere on the video brings the sound", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const host = await join(room, "Host");
  // The host clicked around: their video has sound from the start
  await host.page.getByRole("textbox", { name: "Message" }).click();
  await playUrl(host.page, TWO_AUDIO);
  await expectMedia(host.page, playing(TWO_AUDIO), "the host plays");
  expect(await muted(host.page)).toBe(false);
  await expect(unmute(host.page)).toHaveCount(0);

  const late = await join(null, "Late");
  // Playwright looking at a page counts as someone touching it, so nothing may until the video starts muted
  const startsMuted = late.page.waitForEvent("console", (m) =>
    m.text().includes("auto-muting"),
  );
  await late.page.goto(`/watch${room}`);
  await startsMuted;
  await expectMedia(late.page, playing(TWO_AUDIO), "the late joiner plays");
  await expect(unmute(late.page)).toBeVisible();
  expect(await muted(late.page)).toBe(true);
  await expectInSync([host, late]);

  // Beside the button, where a click would otherwise pause the room
  const box = (await late.page.locator("#leftVideo").boundingBox())!;
  await late.page.mouse.click(box.x + 40, box.y + 200);
  await expect.poll(() => muted(late.page)).toBe(false);
  await expectMedia(late.page, playing(TWO_AUDIO), "it plays on with sound");
  await expectMedia(
    host.page,
    playing(TWO_AUDIO),
    "and nothing paused the host",
  );
});

test("a reload mid-video doesn't stop the room for the others", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, TWO_AUDIO);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(TWO_AUDIO), `${v.label} plays`);
  }
  await b.page.reload();
  await expectMedia(b.page, playing(TWO_AUDIO), "B plays after the reload");
  await expectMedia(a.page, playing(TWO_AUDIO), "A plays");
  await expectInSync([a, b]);
});

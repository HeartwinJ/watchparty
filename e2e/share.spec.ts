import { expect, type Page } from "@playwright/test";
import {
  LONG,
  createRoom,
  expectInSync,
  expectMedia,
  fakeScreen,
  fixture,
  focusPlayer,
  goOffline,
  goOnline,
  moreMenu,
  playUrl,
  playing,
  shortcut,
  test,
  waitForRoom,
  type Viewer,
} from "./helpers.ts";

// Screen and file share: real WebRTC between the browsers, with a canvas instead of a real screen (fakeScreen).

const option = (page: Page, name: RegExp) => page.getByRole("option", { name });

async function openPicker(page: Page) {
  await shortcut(page, "/");
  await expect(
    page.getByRole("combobox", { name: "Search or paste a link" }),
  ).toBeFocused();
}

async function shareScreen({ page }: Viewer) {
  await openPicker(page);
  await option(page, /Share screen/).click();
  await page.getByRole("button", { name: "Start sharing" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function shareFile({ page }: Viewer, name: string) {
  await openPicker(page);
  await option(page, /Share a file/).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose file" }).click();
  await (await chooser).setFiles(fixture(name));
}

/** New pictures keep arriving */
async function expectMoving({ page, label }: Viewer, stage = "") {
  const frames = () =>
    page.evaluate(
      () =>
        document
          .querySelector<HTMLVideoElement>("#leftVideo")!
          .getVideoPlaybackQuality().totalVideoFrames,
    );
  const before = await frames();
  await expect
    .poll(frames, {
      message: `${label} sees moving pictures ${stage}`,
      timeout: 20_000,
    })
    .toBeGreaterThan(before + 3);
}

/** The player is empty again, for a viewer who had a share on */
const expectEnded = ({ page }: Viewer, timeout = 10_000) =>
  expect(page.getByText("Nothing playing").first()).toBeVisible({ timeout });

const captureLive = (page: Page) =>
  page.evaluate(() =>
    ((window as any).__screen as MediaStream)
      .getTracks()
      .some((t) => t.readyState === "live"),
  );

test("everyone sees a shared screen, a late joiner too, until the sharer stops", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer", { initScript: fakeScreen });
  await shareScreen(sharer);
  await expectMoving(sharer);
  await expectMoving(viewer);
  const late = await join(room, "Late");
  await expectMoving(late);
  await expectMoving(viewer, "after someone joined");

  // One share at a time
  await openPicker(viewer.page);
  await expect(option(viewer.page, /Share screen/)).toContainText(
    "Someone is already sharing",
  );
  await expect(option(viewer.page, /Stop video/)).toHaveCount(0);
  await viewer.page.keyboard.press("Escape");

  await openPicker(sharer.page);
  await option(sharer.page, /Stop sharing/).click();
  for (const v of [sharer, viewer, late]) {
    await expectEnded(v);
  }
  expect(await captureLive(sharer.page)).toBe(false);

  // Free for the next one
  await shareScreen(viewer);
  await expectMoving(sharer, "of the second share");
});

test("stopping in the browser's own bar ends the share for everyone", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  await shareScreen(sharer);
  await expectMoving(viewer);
  await sharer.page.evaluate(() => {
    const [track] = ((window as any).__screen as MediaStream).getVideoTracks();
    track.stop();
    // Only the browser's own stop fires it
    track.dispatchEvent(new Event("ended"));
  });
  await expectEnded(viewer);
  await expectEnded(sharer);
});

test("viewers aren't left on a frozen picture when the sharer closes the tab", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  const other = await join(room, "Other");
  await shareScreen(sharer);
  await expectMoving(viewer);
  await expectMoving(other);
  await sharer.context.close();
  // About 10 s for the sharer to come back
  await expectEnded(viewer, 20_000);
  await expectEnded(other);
});

test("a viewer doesn't have to wait for that: Stop video ends it at once", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  const other = await join(room, "Other");
  await shareScreen(sharer);
  await expectMoving(viewer);
  await viewer.page.getByRole("button", { name: "More options" }).click();
  await expect(
    viewer.page.getByRole("menuitem", { name: "Room settings" }),
  ).toBeVisible();
  await expect(
    viewer.page.getByRole("menuitem", { name: "Stop video" }),
  ).toHaveCount(0);
  await viewer.page.keyboard.press("Escape");

  await goOffline(sharer);
  await moreMenu(viewer.page, "Stop video");
  await expectEnded(viewer, 3000);
  await expectEnded(other, 3000);

  // Back again, the sharer's browser stops capturing the screen
  await goOnline(sharer);
  await expectEnded(sharer, 20_000);
  await expect.poll(() => captureLive(sharer.page)).toBe(false);
});

test("a sharer who reloads ends the share right away and can start a new one", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  await shareScreen(sharer);
  await expectMoving(viewer);
  await sharer.page.reload();
  await waitForRoom(sharer.page);
  await expectEnded(viewer, 5000);
  await expectEnded(sharer);
  await shareScreen(sharer);
  await expectMoving(viewer, "of the new share");
  await expectMoving(sharer, "of the new share");
});

test("a short network drop, the sharer's or a viewer's, doesn't end the share", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  await shareScreen(sharer);
  await expectMoving(viewer);
  for (const dropped of [sharer, viewer]) {
    const banner = dropped.page.getByText("Reconnecting...");
    await goOffline(dropped);
    await expect(banner).toBeVisible();
    await goOnline(dropped);
    await expect(banner).toHaveCount(0, { timeout: 9000 });
    await expectMoving(viewer, `after ${dropped.label} came back`);
    await expectMoving(sharer, `after ${dropped.label} came back`);
  }
  // Someone joining now gets it from the same sharer
  await expectMoving(await join(room, "Late"));
});

test("someone else can share while the sharer is away, who then just watches", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const first = await join(room, "First", { initScript: fakeScreen });
  const second = await join(room, "Second", { initScript: fakeScreen });
  const viewer = await join(room, "Viewer");
  await shareScreen(first);
  await expectMoving(second);
  await expectMoving(viewer);
  await goOffline(first);
  await shareScreen(second);
  await expectMoving(viewer, "of the second share");
  await goOnline(first);
  await expect(first.page.getByText("Reconnecting...")).toHaveCount(0, {
    timeout: 20_000,
  });
  await expect.poll(() => captureLive(first.page)).toBe(false);
  await expectMoving(first, "of the second share");
  await expectMoving(viewer, "still");
});

test("a shared file plays for everyone: pause, a late joiner, then a link instead", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer");
  const viewer = await join(room, "Viewer");
  await shareFile(sharer, "two-audio.webm");
  await expectMedia(
    sharer.page,
    (m) => m.src.startsWith("blob:") && !m.paused && m.time > 0.5,
    "the sharer plays the file",
  );
  await expectMoving(viewer);

  await shortcut(viewer.page, "k");
  await expectMedia(sharer.page, (m) => m.paused, "the viewer paused the file");
  await expectMedia(viewer.page, (m) => m.paused, "and it's paused for them");
  await shortcut(viewer.page, "k");
  await expectMedia(sharer.page, (m) => !m.paused, "plays again");
  await expectMoving(viewer, "after the pause");
  await expectMoving(await join(room, "Late"));

  // A link takes over from the share
  await playUrl(viewer.page, LONG);
  for (const v of [sharer, viewer]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays the link`);
  }
  await expectInSync([sharer, viewer]);
  await focusPlayer(sharer.page);
  await openPicker(sharer.page);
  await expect(option(sharer.page, /Stop sharing/)).toHaveCount(0);
});

test("when a shared file is over the queue goes on", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer");
  const viewer = await join(room, "Viewer");
  await shareFile(sharer, "short.webm");
  await expectMoving(viewer);
  await playUrl(viewer.page, LONG, { queue: true });
  // A share has no seek bar: the sharer's player skips to the last seconds
  await sharer.page.evaluate(() => {
    document.querySelector<HTMLVideoElement>("#leftVideo")!.currentTime = 58;
  });
  for (const v of [sharer, viewer]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays the link`);
  }
});

test("a file share ends for the viewers when its sharer reloads", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const sharer = await join(room, "Sharer");
  const viewer = await join(room, "Viewer");
  await shareFile(sharer, "two-audio.webm");
  await expectMoving(viewer);
  await sharer.page.reload();
  await waitForRoom(sharer.page);
  await expectEnded(viewer, 5000);
  await expectEnded(sharer);
});

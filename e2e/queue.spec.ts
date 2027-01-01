import { expect, type Locator, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
  createRoom,
  expectMedia,
  playUrl,
  playing,
  showControls,
  test,
} from "./helpers.ts";

/** Seeks to the last second through the seek bar's End key, so the video ends. */
async function seekToEnd(page: Page) {
  await showControls(page);
  const bar = page.getByRole("slider", { name: "Seek" });
  await bar.focus();
  await bar.press("End");
}

test("the queue advances when a video ends, for everyone, with a now playing line", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  await playUrl(a.page, SHORT);
  await expectMedia(b.page, playing(SHORT), "B plays the first video");

  // Shift+Enter in the picker adds to the queue instead of playing
  const second = `${LONG}#wp-name=Second%20item`;
  const third = `${SHORT}?third#wp-name=Third%20item`;
  await playUrl(a.page, second, { queue: true });
  await playUrl(b.page, third, { queue: true });
  await a.page.getByRole("tab", { name: /Queue/ }).click();
  const upNext = a.page.getByRole("list", { name: "Up next" });
  await expect(upNext.getByRole("listitem")).toHaveCount(2);
  await expect(upNext).toContainText("Second item");
  await expect(upNext).toContainText("Third item");
  await expectMedia(a.page, playing(SHORT), "queueing didn't change the video");

  // The first video ends: everyone moves on to the second item
  await seekToEnd(b.page);
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => playing(LONG)(m) && m.time < 10,
      `${v.label} plays item 2`,
    );
  }
  await expect(upNext.getByRole("listitem")).toHaveCount(1);
  await b.page.getByRole("tab", { name: /Chat/ }).click();
  await expect(
    b.page.getByText("Now playing Second item (from the queue)"),
  ).toBeVisible();

  // And again (after it has played a moment: the server ignores "ended" in the first second of a video)
  await expectMedia(
    a.page,
    (m) => m.time > 2,
    "A has played item 2 for a moment",
  );
  await seekToEnd(a.page);
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => playing(`${SHORT}?third`)(m) && m.time < 10,
      `${v.label} plays item 3`,
    );
  }
  await expect(upNext.getByRole("listitem")).toHaveCount(0);
  await expect(
    b.page.getByText("Now playing Third item (from the queue)"),
  ).toBeVisible();
});

const upNext = (page: Page) => page.getByRole("list", { name: "Up next" });
const openQueue = (page: Page) =>
  page.getByRole("tab", { name: /Queue/ }).click();
/** The queue's titles ("Item 1", …), in order */
const titles = (list: Locator) =>
  list
    .getByRole("button", { name: /^Options for/ })
    .evaluateAll((buttons) =>
      buttons.map((b) =>
        b.getAttribute("aria-label")!.replace("Options for ", ""),
      ),
    );

test("two people changing the queue at once end up with the same queue, with nothing lost or doubled", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  await expectMedia(b.page, playing(LONG), "B plays");
  const add = async (page: Page, n: number) =>
    playUrl(page, `${SHORT}?${n}#wp-name=Item%20${n}`, { queue: true });
  await Promise.all([
    (async () => {
      await add(a.page, 1);
      await add(a.page, 2);
    })(),
    (async () => {
      await add(b.page, 3);
      await add(b.page, 4);
    })(),
  ]);
  await openQueue(a.page);
  await openQueue(b.page);
  for (const { page } of [a, b]) {
    await expect(upNext(page).getByRole("listitem")).toHaveCount(4);
  }
  const queued = await titles(upNext(a.page));
  expect([...queued].sort()).toEqual(["Item 1", "Item 2", "Item 3", "Item 4"]);
  expect(await titles(upNext(b.page))).toEqual(queued);

  // The same item removed by both at once: it goes, and nothing else with it
  await Promise.all(
    [a, b].map(({ page }) =>
      upNext(page)
        .getByRole("button", { name: `Remove ${queued[1]} from the queue` })
        .click({ timeout: 3000 })
        // Gone already on this side when the other click won
        .catch(() => {}),
    ),
  );
  const left = queued.filter((t) => t !== queued[1]);
  for (const { page } of [a, b]) {
    await expect.poll(() => titles(upNext(page))).toEqual(left);
  }
  await expectMedia(a.page, playing(LONG), "the video never changed");
});

test("everyone's player ending at the same moment moves the queue on by one", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, SHORT);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(SHORT), `${v.label} plays`);
  }
  await playUrl(a.page, `${LONG}#wp-name=Second`, { queue: true });
  await playUrl(a.page, `${SHORT}?third#wp-name=Third`, { queue: true });
  await expectMedia(b.page, (m) => m.time > 2, "B has played a moment");
  // Both players at the very end at once. Left alone, one of them is nearly always told about the next video before its own ends
  await Promise.all(
    [a, b].map(({ page }) =>
      page.evaluate(() => {
        const video = document.querySelector<HTMLVideoElement>("#leftVideo")!;
        video.currentTime = video.duration - 0.1;
      }),
    ),
  );
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => playing(LONG)(m) && m.time > 2,
      `${v.label} plays the second video, and stays on it`,
    );
  }
  await openQueue(b.page);
  await expect(upNext(b.page).getByRole("listitem")).toHaveCount(1);
  await expect(upNext(b.page)).toContainText("Third");
});

test("Stop video clears the player for everyone and keeps the queue", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  await expectMedia(b.page, playing(LONG), "B plays it too");
  await playUrl(a.page, `${SHORT}#wp-name=Later`, { queue: true });

  await showControls(b.page);
  await b.page.getByRole("button", { name: "More", exact: true }).click();
  await b.page.getByRole("menuitem", { name: "Stop video" }).click();
  await expect(a.page.getByText("stopped the video")).toBeVisible();
  await a.page.getByRole("tab", { name: /Queue/ }).click();
  await expect(
    a.page.getByRole("list", { name: "Up next" }).getByRole("listitem"),
  ).toHaveText(/Later/);
  await expectMedia(a.page, (m) => m.paused, "nothing plays for A");
});

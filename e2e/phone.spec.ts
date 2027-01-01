import { expect, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
  attachMeta,
  chatLog,
  createRoom,
  expectInSync,
  expectMedia,
  media,
  playing,
  sendChat,
  test,
  type Join,
} from "./helpers.ts";

// A phone with touch, upright ("phone", 390x844) and on its side ("phone-landscape", 844x390). Upright the panels are a
// sheet under the video; on its side they're a sidebar.

const DESKTOP = {
  viewport: { width: 1280, height: 800 },
  isMobile: false,
  hasTouch: false,
};
const friend = (join: Join, room: string) => join(room, "Friend", DESKTOP);

/** Opens the picker the way a thumb does: "Change" under the video, or the title at the top on its side */
async function pick(page: Page, url: string, action: RegExp) {
  await page
    .getByRole("button", { name: /^(Change|Now playing: .*|Choose.*watch.*)$/ })
    .first()
    .tap();
  await page
    .getByRole("combobox", { name: "Search or paste a link" })
    .fill(url);
  await page.getByRole("dialog").getByRole("button", { name: action }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

/** Taps a player control; when they've hidden themselves, a tap on the video brings them up first */
async function tapControl(page: Page, name: string) {
  const control = page
    .getByRole("toolbar", { name: "Player controls" })
    .getByRole("button", { name, exact: true });
  await expect(async () => {
    try {
      await control.tap({ timeout: 1000 });
    } catch (e) {
      const box = (await page.locator("#leftVideo").boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      throw e;
    }
  }).toPass({ timeout: 20_000 });
}

const moreButton = (page: Page) =>
  page.getByRole("button", { name: "More controls" });
const moreMenu = (page: Page) =>
  page.getByRole("dialog", { name: "More controls" });

async function openMore(page: Page) {
  await tapControl(page, "More controls");
  await expect(moreMenu(page)).toBeVisible();
}

/** What in the menu is under 44 px to touch or outside the screen, and how far it scrolls sideways */
const menuProblems = (page: Page) =>
  moreMenu(page).evaluate(async (menu) => {
    await Promise.all(menu.getAnimations().map((a) => a.finished));
    const out = [...menu.querySelectorAll("button, input")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return (
          Math.min(r.width, r.height) < 43.9 ||
          r.left < 0 ||
          r.right > innerWidth
        );
      })
      .map((el) => el.getAttribute("aria-label") ?? el.textContent);
    return { out, extra: menu.scrollWidth - menu.clientWidth };
  });

/** Whether the bar's controls fit and don't touch each other, and the More button takes taps on 44x44 px (to a pixel: where two meet is rounded) */
const barProblems = (page: Page) =>
  page.getByRole("toolbar", { name: "Player controls" }).evaluate((bar) => {
    const box = bar.getBoundingClientRect();
    const items = [...bar.children]
      .map((el) => ({
        name: el.getAttribute("aria-label") ?? el.textContent ?? "",
        r: el.getBoundingClientRect(),
      }))
      .filter((i) => i.name && i.r.width > 0);
    const out = items.filter(
      ({ r }, n) =>
        r.right > box.right + 0.5 ||
        r.left < (items[n - 1]?.r.right ?? box.left) - 0.5,
    );
    const more = bar.querySelector('[aria-label="More controls"]')!;
    const r = more.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2 + 2];
    const missed = [
      [x - 21, y],
      [x + 21, y],
      [x, y - 21],
      [x, y + 21],
    ].filter(([px, py]) => document.elementFromPoint(px, py) !== more);
    return { out: out.map((i) => i.name), missed };
  });

/** Nothing sticks out sideways */
const sideways = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth - document.body.clientWidth,
  );

test("join, play, pause, chat and queue by touch, with someone at a desktop", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!, LONG);
  const phone = await join(room, "Phone");
  const other = await friend(join, room);
  for (const v of [phone, other]) {
    await expectMedia(v.page, (m) => m.readyState >= 2, `${v.label} loaded`);
  }
  expect(await sideways(phone.page)).toBeLessThanOrEqual(0);

  await tapControl(phone.page, "Play");
  for (const v of [phone, other]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  await expectInSync([phone, other]);

  await sendChat(other.page, "hello phone");
  await expect(chatLog(phone.page)).toContainText("hello phone");
  await phone.page.getByRole("textbox", { name: "Message" }).fill("hi desk");
  await phone.page.getByRole("button", { name: "Send message" }).tap();
  await expect(chatLog(other.page)).toContainText("hi desk");

  await pick(phone.page, `${SHORT}#wp-name=Next%20one`, /queue/i);
  await phone.page.getByRole("tab", { name: /Queue/ }).tap();
  await other.page.getByRole("tab", { name: /Queue/ }).click();
  for (const v of [phone, other]) {
    await expect(v.page.getByRole("list", { name: "Up next" })).toContainText(
      "Next one",
    );
  }

  await tapControl(phone.page, "Pause");
  await expectMedia(other.page, (m) => m.paused, "paused for the desktop too");
});

test("turning the phone keeps the video playing and the message being typed", async ({
  join,
  baseURL,
  viewport,
}) => {
  const room = await createRoom(baseURL!, LONG);
  const phone = await join(room, "Phone");
  const other = await friend(join, room);
  // On both: before its room connection is there, a page doesn't know of a video to play
  for (const v of [phone, other]) {
    await expectMedia(v.page, (m) => m.readyState >= 2, "the video loaded");
  }
  await other.page.keyboard.press("k");
  await expectMedia(phone.page, playing(LONG), "the phone plays");
  await phone.page.evaluate(() => {
    (document.querySelector("#leftVideo") as any).__same = true;
  });
  const message = phone.page.getByRole("textbox", { name: "Message" });
  await message.fill("half a thou");

  const { width, height } = viewport!;
  for (const size of [
    { width: height, height: width },
    { width, height },
  ]) {
    const { time } = await media(phone.page);
    await phone.page.setViewportSize(size);
    const upright = size.height > size.width;
    await expect(
      phone.page.getByRole("button", { name: /^Resize panel/ }),
    ).toHaveCount(upright ? 1 : 0);
    await expect(message).toHaveValue("half a thou");
    await expectMedia(
      phone.page,
      (m) => playing(LONG)(m) && m.time > time + 0.5,
      "it plays on",
    );
    expect(await sideways(phone.page)).toBeLessThanOrEqual(0);
  }
  // The very same player, not one that loaded again
  expect(
    await phone.page.evaluate(
      () => (document.querySelector("#leftVideo") as any).__same,
    ),
  ).toBe(true);
  await expectInSync([phone, other]);
});

test("the sheet under the video opens, closes and docks by tap, drag and keyboard", async ({
  join,
  baseURL,
  viewport,
}) => {
  test.skip(viewport!.width > viewport!.height, "only upright");
  const { page } = await join(await createRoom(baseURL!, LONG), "Phone");
  const handle = page.getByRole("button", { name: /^Resize panel/ });
  const state = (name: string) =>
    expect(handle).toHaveAccessibleName(
      new RegExp(`^Resize panel \\(${name}\\)`),
    );
  await state("docked");
  await handle.tap();
  await state("expanded");
  await handle.tap();
  await state("docked");

  // Down and out of the way
  // hover() waits until it stopped moving
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 150, { steps: 5 });
  await page.mouse.move(x, 830, { steps: 5 });
  await page.mouse.up();
  await state("minimised");
  await handle.press("ArrowUp");
  await state("docked");
  await handle.press("ArrowUp");
  await state("expanded");
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
});

test("volume, speed and loop by touch: volume for me, speed and loop for everyone", async ({
  join,
  baseURL,
  viewport,
}) => {
  const room = await createRoom(baseURL!, LONG);
  const phone = await join(room, "Phone");
  const other = await friend(join, room);
  const { page } = phone;
  for (const v of [phone, other]) {
    await expectMedia(v.page, (m) => m.readyState >= 2, `${v.label} loaded`);
  }
  const wide = viewport!.width > 768;
  if (wide) {
    // The bar has them itself: no menu
    await expect(
      page.getByRole("button", { name: "Playback speed 1×" }),
    ).toBeVisible();
    await expect(moreButton(page)).toHaveCount(0);
    await tapControl(page, "Playback speed 1×");
    await page.getByRole("menuitemradio", { name: "1.5×" }).tap();
    await tapControl(page, "Loop");
    await tapControl(page, "Mute");
  } else {
    await openMore(page);
    const menu = moreMenu(page);
    await menu.getByRole("button", { name: "1.5×", exact: true }).tap();
    await menu.getByRole("button", { name: "Loop, for everyone" }).tap();
    const slider = menu.getByRole("slider", { name: "Volume" });
    const box = (await slider.boundingBox())!;
    await slider.tap({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect
      .poll(() =>
        page
          .locator("#leftVideo")
          .evaluate((v: HTMLVideoElement) => Math.round(v.volume * 10)),
      )
      .toBe(5);
    await menu.getByRole("button", { name: "Mute" }).tap();
    // Still open, and it shows what changed
    await expect(menu.getByRole("button", { name: "Unmute" })).toBeVisible();
    await expect(
      menu.getByRole("button", { name: "1.5×", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  }
  await expect
    .poll(() =>
      page.locator("#leftVideo").evaluate((v: HTMLVideoElement) => v.muted),
    )
    .toBe(true);

  const bar = other.page.getByRole("toolbar", { name: "Player controls" });
  await expect(
    bar.getByRole("button", { name: "Playback speed 1.5×" }),
  ).toBeVisible();
  await expect(bar.getByRole("button", { name: "Loop" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The volume stayed mine
  expect(
    await other.page
      .locator("#leftVideo")
      .evaluate((v: HTMLVideoElement) => [v.volume, v.muted]),
  ).toEqual([1, false]);
});

test("the menu of hidden controls fits every phone, in the page and in fullscreen", async ({
  join,
  baseURL,
  viewport,
}) => {
  const upright = viewport!.height > viewport!.width;
  const room = await createRoom(baseURL!, LONG);
  const { page } = await join(room, "Phone");
  await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
  // An episode: the bar has its Episodes button as well
  await attachMeta(baseURL!, room, LONG);
  await expect(page.getByRole("button", { name: "Episodes" })).toBeVisible();
  const sizes = upright
    ? [
        [320, 568],
        [360, 740],
        [390, 844],
        [430, 932],
      ]
    : [
        [568, 320],
        [667, 375],
        [740, 360],
      ];
  const fits = async (size: string) => {
    await openMore(page);
    await expect
      .poll(() => menuProblems(page), size)
      .toEqual({ out: [], extra: 0 });
    await page.keyboard.press("Escape");
    await expect(moreMenu(page)).toHaveCount(0);
    await expect(moreButton(page)).toBeFocused();
    await expect
      .poll(() => barProblems(page), size)
      .toEqual({ out: [], missed: [] });
    expect(await sideways(page), size).toBeLessThanOrEqual(0);
  };
  // On its side the smaller phones' panel covers the page's bar, and their controls are the fullscreen ones
  for (const [width, height] of upright ? sizes : []) {
    await page.setViewportSize({ width, height });
    await fits(`${width}x${height}`);
  }
  await tapControl(page, "Fullscreen");
  await expect(
    page.getByRole("button", { name: "Exit fullscreen" }),
  ).toHaveCount(1);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await openMore(page);
    // In the fullscreen element, or nobody would see it
    expect(
      await moreMenu(page).evaluate((m) =>
        Boolean(document.fullscreenElement?.contains(m)),
      ),
    ).toBe(true);
    await expect
      .poll(() => menuProblems(page), `fullscreen ${width}x${height}`)
      .toEqual({ out: [], extra: 0 });
    await moreButton(page).tap();
    await expect(moreMenu(page)).toHaveCount(0);
    await expect
      .poll(() => barProblems(page), `fullscreen ${width}x${height}`)
      .toEqual({ out: [], missed: [] });
  }
});

test("the menu keeps the controls up while it's open, and a tap outside closes only the menu", async ({
  join,
  baseURL,
  viewport,
}) => {
  const room = await createRoom(baseURL!, LONG);
  const { page } = await join(room, "Phone");
  await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
  const upright = viewport!.height > viewport!.width;
  await tapControl(page, "Play");
  await expectMedia(page, playing(LONG), "it plays");
  const bar = page.getByRole("toolbar", { name: "Player controls" });
  const opacity = () =>
    bar.evaluate((el) => getComputedStyle(el.parentElement!).opacity);
  /** Longer than the 2.5 s after which the controls hide */
  const watchOn = async () => {
    const { time } = await media(page);
    await expectMedia(page, (m) => m.time > time + 3.5, "it plays on");
  };

  if (upright) {
    await openMore(page);
    await watchOn();
    expect(await opacity()).toBe("1");
    // On the panel's Queue tab: the tap closes the menu and doesn't reach the tab
    const queue = page.getByRole("tab", { name: /Queue/ });
    const box = (await queue.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(moreMenu(page)).toHaveCount(0);
    await expect(moreButton(page)).toBeFocused();
    await expect(queue).toHaveAttribute("aria-selected", "false");
  }

  // In fullscreen the video is what's outside
  await tapControl(page, "Fullscreen");
  await expect(
    page.getByRole("button", { name: "Exit fullscreen" }),
  ).toHaveCount(1);
  if (!upright) {
    // A smaller phone than the project's, whose bar has room for everything
    await page.setViewportSize({ width: 740, height: 360 });
  }
  await openMore(page);
  await watchOn();
  expect(await opacity()).toBe("1");
  await page.touchscreen.tap(30, 30);
  await expect(moreMenu(page)).toHaveCount(0);
  await expect(moreButton(page)).toBeFocused();
  await expectMedia(page, playing(LONG), "the tap didn't pause");
});

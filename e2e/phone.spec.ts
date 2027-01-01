import { expect, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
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

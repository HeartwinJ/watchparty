import { expect, type Locator, type Page } from "@playwright/test";
import {
  LONG,
  chatLog,
  createRoom,
  dismissUnmute,
  expectMedia,
  focusPlayer,
  media,
  playing,
  shortcut,
  showControls,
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

test("/ right after Esc opens the picker again, ready to type", async ({
  join,
  baseURL,
}) => {
  const { page } = await join(await createRoom(baseURL!), "A");
  const input = page.getByRole("combobox", { name: "Search or paste a link" });
  await shortcut(page, "/");
  await expect(input).toBeFocused();
  // While the first one still fades out
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await expect(input).toBeFocused();
  await page.keyboard.type("heron");
  await expect(input).toHaveValue("heron");
});

test("a whole evening without a mouse: pick a video, pause, subtitles menu, settings, chat", async ({
  join,
  baseURL,
}) => {
  const { page } = await join(await createRoom(baseURL!), "A");
  const key = page.keyboard;
  await key.press("/");
  const search = page.getByRole("combobox", { name: "Search or paste a link" });
  await expect(search).toBeFocused();
  // Typed, not filled: none of the letters may act as a shortcut
  await key.type(LONG);
  await key.press("Enter");
  await expectMedia(page, playing(LONG), "the link plays");
  await key.press("k");
  await expectMedia(page, (m) => m.paused, "k pauses");

  // Tab walks from the seek bar into the controls, which show while the focus is in them
  const seek = page.getByRole("slider", { name: "Seek" });
  await seek.focus();
  await key.press("Tab");
  const controls = page.getByRole("toolbar", { name: "Player controls" });
  await expect(
    controls.getByRole("button", { name: "Play", exact: true }),
  ).toBeFocused();
  await expect(controls).toBeVisible();

  // A player menu: the focus goes in, and back to its button on Escape
  const cc = controls.getByRole("button", { name: "Subtitles" });
  await cc.focus();
  await key.press("Enter");
  const off = page.getByRole("menuitemradio", { name: "Off" });
  await expect(off).toBeFocused();
  await key.press("Escape");
  await expect(off).toHaveCount(0);
  await expect(cc).toBeFocused();

  // The picker gives the focus back as well
  const change = page.getByRole("button", { name: /^Now playing/ });
  await change.focus();
  await key.press("Enter");
  await expect(search).toBeFocused();
  await key.press("Escape");
  await expect(change).toBeFocused();

  // A dialog keeps Tab inside while it's open
  await page.getByRole("button", { name: "More options" }).focus();
  await key.press("Enter");
  const settings = page.getByRole("dialog", { name: "Room settings" });
  await expect(async () => {
    await key.press("ArrowDown");
    await expect(
      page.getByRole("menuitem", { name: "Room settings" }),
    ).toBeFocused({ timeout: 100 });
  }).toPass();
  await key.press("Enter");
  await expect(settings).toBeVisible();
  for (let i = 0; i < 25; i++) {
    await key.press("Tab");
    expect(
      await settings.evaluate((d) => d.contains(document.activeElement)),
    ).toBe(true);
  }
  await key.press("Escape");
  await expect(settings).toHaveCount(0);

  const message = page.getByRole("textbox", { name: "Message" });
  await message.focus();
  await key.type("km/?");
  await key.press("Enter");
  await expect(chatLog(page)).toContainText("km/?");
  expect((await media(page)).paused).toBe(true);
});

/** Controls a screen reader would only call "button" or "edit" */
const nameless = (root: Locator) =>
  root.evaluate((el) => {
    const text = (ids: string | null) =>
      (ids ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join("");
    return [
      ...el.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, [role=button], [role=slider]",
      ),
    ]
      .filter(
        (c) =>
          c.checkVisibility() &&
          !c.closest("[aria-hidden=true]") &&
          c.getAttribute("type") !== "hidden" &&
          ![
            c.getAttribute("aria-label"),
            text(c.getAttribute("aria-labelledby")),
            c.getAttribute("title"),
            (c as HTMLInputElement).labels?.[0]?.textContent,
            c.matches("input, select, textarea") ? "" : c.textContent,
          ].some((name) => name?.trim()),
      )
      .map((c) => c.outerHTML.slice(0, 160));
  });

test("every button and field in the room, its menus and its dialogs has a name", async ({
  join,
  baseURL,
}) => {
  const { page } = await join(await createRoom(baseURL!, LONG), "A");
  await expectMedia(page, (m) => m.readyState >= 2, "the video loaded");
  await showControls(page);
  const body = page.locator("body");
  for (const tab of [/Queue/, /History/, /People/, /Chat/]) {
    await page.getByRole("tab", { name: tab }).click();
    expect(await nameless(body), String(tab)).toEqual([]);
  }
  const openFromMenu = async (page: Page, item: string) => {
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  const player = page.getByRole("toolbar", { name: "Player controls" });
  const places: [string, () => Promise<unknown>][] = [
    ["Room settings", () => openFromMenu(page, "Room settings")],
    ["Keyboard shortcuts", () => openFromMenu(page, "Keyboard shortcuts")],
    ["picker", () => page.keyboard.press("/")],
    [
      "Subtitles",
      async () => {
        await showControls(page);
        await player.getByRole("button", { name: "Subtitles" }).click();
      },
    ],
    [
      "Audio",
      async () => {
        await showControls(page);
        await player.getByRole("button", { name: "Audio" }).click();
      },
    ],
  ];
  for (const [name, open] of places) {
    await focusPlayer(page);
    await open();
    const dialog = page.getByRole("dialog").first();
    await expect(dialog, name).toBeVisible();
    expect(await nameless(body), name).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog, name).toHaveCount(0);
  }
});

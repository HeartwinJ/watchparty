import { expect, type Page } from "@playwright/test";
import {
  SHORT,
  createRoom,
  expectMedia,
  focusPlayer,
  playing,
  test,
} from "./helpers.ts";

// Watch later: the room's saved titles, shared by everyone (Queue tab → Watch later), and Pick together's deck.
// The fake catalog (e2e/media-server.ts) has 4 films; AIOStreams isn't set up, so titles are saved from Pick together.

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Pick together" });
const card = (page: Page) => dialog(page).getByTestId("pick-card");

async function openWatchLater(page: Page) {
  await page.getByRole("tab", { name: /Queue/ }).click();
  // The segmented control's label (its radio input is visually hidden)
  await page
    .locator("label")
    .filter({ hasText: /^Watch later/ })
    .click();
  return page.getByRole("list", { name: "Watch later" });
}

test("a link saved in one browser shows in the other and plays from the list", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  // A pastes a link and saves it for later instead of playing it
  await focusPlayer(a.page);
  await a.page.keyboard.press("/");
  const input = a.page.getByRole("combobox", {
    name: "Search or paste a link",
  });
  await input.fill(SHORT);
  await a.page.getByRole("button", { name: "Watch later" }).click();
  await expect(a.page.getByRole("dialog")).toHaveCount(0);

  // B sees it (a short name, never the URL) and plays it for everyone
  const list = await openWatchLater(b.page);
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("short.webm");
  await expect(list).not.toContainText("127.0.0.1");
  await list.getByRole("button", { name: "Play short.webm" }).click();
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      playing(SHORT),
      `${v.label} plays the saved link`,
    );
  }
  // It left the list
  await expect(list.getByRole("listitem")).toHaveCount(0);
  await expect(b.page.getByText("Nothing saved for later")).toBeVisible();
});

test("a title saved from Pick together shows for everyone and comes up in the next deck", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");

  // A alone: the first yes is a match; save it for later, then end the session
  await a.page.getByRole("button", { name: "Pick together" }).click();
  await dialog(a.page)
    .getByRole("button", { name: "Start and invite everyone" })
    .click();
  await dialog(a.page).getByRole("button", { name: "Start swiping" }).click();
  await expect(card(a.page)).toBeVisible();
  const title = (await card(a.page).getAttribute("aria-label"))!;
  await dialog(a.page)
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  await expect(dialog(a.page).getByTestId("pick-match")).toContainText(title);
  await dialog(a.page)
    .getByRole("button", { name: `Save ${title} for later` })
    .click();
  await expect(
    dialog(a.page).getByRole("button", {
      name: `Remove ${title} from Watch later`,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog(a.page).getByRole("button", { name: "Keep swiping" }).click();
  await dialog(a.page)
    .getByRole("button", { name: "End for everyone" })
    .click();

  // B joins later and finds it on the room's list, with who saved it
  const b = await join(room, "B");
  const list = await openWatchLater(b.page);
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText(title);
  await expect(list).toContainText("Movie");

  // B's Pick together deck has it as one of the room's own titles
  await b.page.getByRole("button", { name: "Pick together" }).click();
  await dialog(b.page)
    .getByRole("button", { name: "Start and invite everyone" })
    .click();
  await dialog(b.page).getByRole("button", { name: "Start swiping" }).click();
  let found = false;
  for (let i = 0; i < 5 && !found; i++) {
    await expect(card(b.page)).toBeVisible();
    const name = await card(b.page).getAttribute("aria-label");
    if (name === title) {
      found = true;
      await expect(card(b.page)).toContainText("On Watch later");
      break;
    }
    await dialog(b.page)
      .getByRole("button", { name: "No", exact: true })
      .click();
    await expect(
      card(b.page).and(b.page.locator(`[aria-label="${name}"]`)),
    ).toHaveCount(0);
  }
  expect(found).toBe(true);
});

test("Watch later in a Pick together deck saves the title for the room", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  await a.page.getByRole("button", { name: "Pick together" }).click();
  await dialog(a.page)
    .getByRole("button", { name: "Start and invite everyone" })
    .click();
  await dialog(a.page).getByRole("button", { name: "Start swiping" }).click();
  await expect(card(a.page)).toBeVisible();
  // The button saves the first card, ↑ the next one
  const first = (await card(a.page).getAttribute("aria-label"))!;
  await dialog(a.page).getByRole("button", { name: "Watch later" }).click();
  await expect(card(a.page)).not.toHaveAttribute("aria-label", first);
  const second = (await card(a.page).getAttribute("aria-label"))!;
  await a.page.keyboard.press("ArrowUp");
  await expect(card(a.page)).not.toHaveAttribute("aria-label", second);

  // B sees both on the room's list
  const list = await openWatchLater(b.page);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list).toContainText(first);
  await expect(list).toContainText(second);
});

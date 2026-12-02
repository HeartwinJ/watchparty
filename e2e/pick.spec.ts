import { expect, type Page } from "@playwright/test";
import { createRoom, test } from "./helpers.ts";

// Pick together with two people and the fake catalog from e2e/media-server.ts (4 films, see serve.ts)

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Pick together" });
const card = (page: Page) => dialog(page).getByTestId("pick-card");

/** Says yes to every card in this person's deck; returns the titles */
async function yesToAll(page: Page) {
  const titles: string[] = [];
  const through = dialog(page).getByText("You're through your deck");
  while (!(await through.isVisible())) {
    await expect(card(page).or(through)).toBeVisible();
    if (await through.isVisible()) {
      break;
    }
    const title = (await card(page).getAttribute("aria-label"))!;
    titles.push(title);
    await dialog(page)
      .getByRole("button", { name: "Yes", exact: true })
      .click();
    await expect(
      card(page).and(page.locator(`[aria-label="${title}"]`)),
    ).toHaveCount(0);
  }
  return titles;
}

test("two people swipe privately and both see the match", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  // A starts from the empty stage; B is invited
  await a.page.getByRole("button", { name: "Pick together" }).click();
  await dialog(a.page)
    .getByRole("button", { name: "Start and invite everyone" })
    .click();
  await dialog(a.page).getByRole("button", { name: "Start swiping" }).click();
  const invite = b.page.getByText(/started Pick together/).first();
  await expect(invite).toBeVisible();
  await b.page.getByRole("button", { name: "Join", exact: true }).click();
  await dialog(b.page).getByRole("button", { name: "Start swiping" }).click();

  // A says yes to everything; B only sees A's progress, never the answers
  await expect(card(a.page)).toBeVisible();
  const aYes = await yesToAll(a.page);
  expect(aYes.length).toBe(4);
  await expect(dialog(b.page)).not.toContainText(/\d+ yes/);

  // B's first yes is on a title A liked too: a match for everyone
  await expect(card(b.page)).toBeVisible();
  const title = (await card(b.page).getAttribute("aria-label"))!;
  expect(aYes).toContain(title);
  await dialog(b.page)
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  for (const page of [a.page, b.page]) {
    const match = dialog(page).getByTestId("pick-match");
    await expect(match).toContainText("It's a match");
    await expect(match).toContainText(title);
  }
  // The chat line names the title, not who voted what
  await b.page.keyboard.press("Escape");
  await expect(
    b.page.getByText(`It's a match: ${title}`).first(),
  ).toBeVisible();

  // No AIOStreams on the e2e server: Play now offers to paste a link instead
  await dialog(a.page).getByRole("button", { name: "Play now" }).click();
  await expect(dialog(a.page).getByRole("status")).toContainText(
    "AIOStreams isn't set up",
  );
  await expect(
    dialog(a.page).getByRole("button", { name: "Paste a link" }),
  ).toBeVisible();
});

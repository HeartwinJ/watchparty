import {
  expect,
  request,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { E2E_ADMIN, E2E_PASSWORD } from "./env.ts";
import {
  SHORT,
  expectMedia,
  focusPlayer,
  playing,
  test,
  waitForRoom,
} from "./helpers.ts";

// Watch later: each account's own saved titles (Queue tab → Watch later, and Home), and Pick together's deck. Runs on
// the accounts server (the "auth" project) as the platform owner in two browsers (the same account), so the one list
// is shared by these tests: they run one at a time and start from an empty list. (Guests have none: auth.spec.ts.)
// The fake catalog (e2e/media-server.ts) has 4 films; AIOStreams isn't set up, so titles are saved from Pick together.

test.describe.configure({ mode: "serial" });

type Join = Parameters<Parameters<typeof test>[2]>[0]["join"];
type StorageState = Awaited<ReturnType<APIRequestContext["storageState"]>>;

// One login for the whole file (logins are rate limited per address), shared by every browser
let signedIn: StorageState;
test.beforeAll(async ({ baseURL }) => {
  const req = await request.newContext({ baseURL });
  const res = await req.post("/login", {
    data: { username: E2E_ADMIN, password: E2E_PASSWORD },
  });
  expect(res.ok()).toBe(true);
  signedIn = await req.storageState();
  await req.dispose();
});

/** A browser signed in as the owner, in `room` (a new room hosted by the owner when null) */
async function owner(join: Join, label: string, room: string | null) {
  const v = await join(null, label, { storageState: signedIn });
  if (room === null) {
    const res = await v.page.request.post("/createRoom", { data: {} });
    expect(res.ok()).toBe(true);
    room = ((await res.json()) as { name: string }).name;
    // Start from an empty list
    const list = await v.page.request.get("/watchlist");
    for (const item of (await list.json()) as { id: string }[]) {
      await v.page.request.delete(`/watchlist/${item.id}`);
    }
  }
  await v.page.goto(`/watch${room}`);
  await waitForRoom(v.page);
  return { ...v, room };
}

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

test("a link saved in one browser shows in the other (same account) and plays from the list", async ({
  join,
}) => {
  const a = await owner(join, "A", null);
  const b = await owner(join, "B", a.room);

  // A pastes a link and saves it for later instead of playing it
  await focusPlayer(a.page);
  await a.page.keyboard.press("/");
  const input = a.page.getByRole("combobox", {
    name: "Search or paste a link",
  });
  await input.fill(SHORT);
  await a.page.getByRole("button", { name: "Watch later" }).click();
  await expect(a.page.getByRole("dialog")).toHaveCount(0);

  // B (the same account in open mode) sees it (a short name, never the URL) and plays it for everyone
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

test("a title saved from Pick together is on the account's list, on Home, and comes up in the next deck", async ({
  join,
}) => {
  const a = await owner(join, "A", null);
  const room = a.room;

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

  // B joins later (the same account) and finds it on the list
  const b = await owner(join, "B", room);
  const list = await openWatchLater(b.page);
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText(title);
  await expect(list).toContainText("Movie");

  // B's Pick together deck has it as one of the participants' saved titles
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

  // Home has it too; opening it in a new room opens the source picker there (no AIOStreams here: it says so)
  await b.page.goto("/");
  const home = b.page.getByRole("list", { name: "Watch later" });
  await home.getByRole("button", { name: `Find streams for ${title}` }).click();
  // The account hosts rooms, so it asks where: a new one
  const where = b.page.getByRole("dialog", { name: `Open ${title} in…` });
  await where.getByRole("button", { name: /^New room/ }).click();
  await expect(b.page).toHaveURL(/\/watch\//);
  expect(b.page.url()).not.toContain(room.replace(/^\//, ""));
  await expect(b.page.getByText(/AIOStreams isn't set up/)).toBeVisible();
});

test("Watch later in a Pick together deck saves the title to the swiper's list", async ({
  join,
}) => {
  const a = await owner(join, "A", null);
  const b = await owner(join, "B", a.room);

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

  // B (the same account) sees both
  const list = await openWatchLater(b.page);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list).toContainText(first);
  await expect(list).toContainText(second);
});

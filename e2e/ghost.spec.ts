import { expect, type Page } from "@playwright/test";
import { E2E_ADMIN, E2E_PASSWORD } from "./env.ts";
import { test, waitForRoom } from "./helpers.ts";

// Ghost spectate (GHOST_SPECTATE=true on the accounts server, the "auth" project): the platform owner in a room a
// member hosts is invisible and read-only until they join visibly.

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(E2E_ADMIN);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(
    page.getByRole("heading", { name: "Watch together." }),
  ).toBeVisible();
}

const inTheRoom = (page: Page) => page.getByText(/^In the room · \d+$/);

test("the platform owner watches a member's room invisibly, then joins visibly", async ({
  join,
}) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const invite = await owner.page.request.post("/admin/invites");
  expect(invite.ok()).toBe(true);
  const { token } = (await invite.json()) as { token: string };

  // A member signs up and hosts a room
  const member = await join(null, "Member");
  await member.page.goto(`/invite/${token}`);
  await member.page.getByLabel("Username", { exact: true }).fill("kim");
  await member.page
    .getByLabel("Password", { exact: true })
    .fill("member-password");
  await member.page.getByRole("button", { name: "Create account" }).click();
  await expect(
    member.page.getByRole("heading", { name: "Watch together." }),
  ).toBeVisible();
  const created = await member.page.request.post("/createRoom", { data: {} });
  expect(created.ok()).toBe(true);
  const room = ((await created.json()) as { name: string }).name;
  await member.page.goto(`/watch${room}`);
  await waitForRoom(member.page);
  await member.page.getByRole("tab", { name: /People/ }).click();
  await expect(inTheRoom(member.page)).toHaveText("In the room · 1");

  // The platform owner drops in as a ghost: view only, and nobody sees them
  await owner.page.goto(`/watch${room}`);
  await expect(
    owner.page.getByText("Ghost mode — you're invisible"),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    owner.page.getByRole("textbox", { name: "Message" }),
  ).toHaveCount(0);
  await expect(
    owner.page.getByText("View only: you're watching invisibly.").first(),
  ).toBeVisible();
  await expect(
    owner.page.getByRole("button", { name: /Voice call/ }),
  ).toHaveCount(0);
  // The member's chat reaches the ghost. Socket.IO keeps the order per connection, so a roster update for the
  // ghost's join would have reached the member before their own message came back
  await member.page.getByRole("tab", { name: /Chat/ }).click();
  const input = member.page.getByRole("textbox", { name: "Message" }).first();
  await input.fill("anyone here?");
  await input.press("Enter");
  await expect(owner.page.getByText("anyone here?").first()).toBeVisible();
  await expect(member.page.getByText("anyone here?").first()).toBeVisible();
  await member.page.getByRole("tab", { name: /People/ }).click();
  await expect(inTheRoom(member.page)).toHaveText("In the room · 1");
  await expect(
    member.page.getByRole("listitem").filter({ hasText: E2E_ADMIN }),
  ).toHaveCount(0);

  // Join visibly: the owner shows up for the member and gets the chat input
  await owner.page.getByRole("button", { name: "Join visibly" }).click();
  await expect(owner.page).toHaveURL(/[?&]visible=1/);
  await waitForRoom(owner.page);
  await expect(
    owner.page.getByText("Ghost mode — you're invisible"),
  ).toHaveCount(0);
  await expect(inTheRoom(member.page)).toHaveText("In the room · 2");
});

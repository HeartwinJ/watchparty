import { expect, type Page } from "@playwright/test";
import { E2E_ADMIN, E2E_PASSWORD } from "./env.ts";
import { test, waitForRoom } from "./helpers.ts";

// Scheduled watch sessions, against the server with accounts on (the "auth" project): the host schedules a time in
// the room settings; a guest sees it on the join screen and as a countdown in the room.

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(E2E_ADMIN);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(
    page.getByRole("heading", { name: "Watch together." }),
  ).toBeVisible();
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Room settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("the host schedules a watch time and a guest sees it before and after joining", async ({
  join,
}) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const res = await owner.page.request.post("/createRoom", { data: {} });
  const room = ((await res.json()) as { name: string }).name;
  await owner.page.goto(`/watch${room}`);
  await waitForRoom(owner.page);

  // Tomorrow at 21:00 in the browser's own timezone
  const date = await owner.page.evaluate(() => {
    const d = new Date(Date.now() + 24 * 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
  const dialog = await openSettings(owner.page);
  await dialog.getByLabel("Date").fill(date);
  await dialog.getByLabel(/^Time/).fill("21:00");
  await dialog.getByLabel("Note (optional)").fill("Movie night");
  await dialog.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Update" })).toBeVisible();
  const password = await (async () => {
    await dialog.getByRole("button", { name: "Show password" }).click();
    return (await dialog
      .getByLabel("Room password", { exact: true })
      .textContent())!.trim();
  })();
  await owner.page.keyboard.press("Escape");

  // The empty player counts down, and the chat says who scheduled it
  await expect(
    owner.page.getByRole("status").filter({ hasText: "Movie night starts in" }),
  ).toBeVisible();
  await expect(
    owner.page.getByText(/scheduled “Movie night” for Tomorrow/).first(),
  ).toBeVisible();

  // A guest sees it on the join screen, before typing the password
  const guest = await join(room, "Guest", { waitForRoom: false });
  await expect(guest.page.getByLabel("Room password")).toBeVisible();
  await expect(
    guest.page.getByText(/Movie night · Starts Tomorrow .+ · in /),
  ).toBeVisible();
  await guest.page.getByLabel("Room password").fill(password);
  await guest.page.getByRole("button", { name: "Join room" }).click();
  await waitForRoom(guest.page);
  const prompt = guest.page.getByRole("dialog", {
    name: "What should we call you?",
  });
  await prompt.getByRole("button", { name: "Join the room" }).click();

  // ...and the countdown in the room; guests can't change it
  await expect(
    guest.page.getByRole("status").filter({ hasText: "Movie night starts in" }),
  ).toBeVisible();
  const guestSettings = await openSettings(guest.page);
  await expect(guestSettings.getByLabel("Date")).toHaveCount(0);
  await expect(
    guestSettings.getByRole("button", { name: "Add to calendar" }),
  ).toBeVisible();
  await guest.page.keyboard.press("Escape");

  // Clearing it removes the countdown for everyone
  const again = await openSettings(owner.page);
  await again.getByRole("button", { name: "Clear" }).click();
  await owner.page.keyboard.press("Escape");
  await expect(
    guest.page.getByRole("status").filter({ hasText: "Movie night" }),
  ).toHaveCount(0);
});

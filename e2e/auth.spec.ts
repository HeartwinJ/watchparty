import { expect, type Page } from "@playwright/test";
import { E2E_ADMIN } from "./env.ts";
import { login, test, uniqueName, waitForRoom } from "./helpers.ts";

// Runs against the server started with accounts on (ADMIN_PASSWORD set, the "auth" project).

/** The anonymous guest's one-time name prompt */
async function pickGuestName(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name: "What should we call you?" });
  await expect(dialog).toBeVisible();
  // Prefilled with a random name
  await expect(dialog.getByLabel("Your name")).not.toHaveValue("");
  await dialog.getByLabel("Your name").fill(name);
  await dialog.getByRole("button", { name: "Join the room" }).click();
  await expect(dialog).toHaveCount(0);
}

async function createRoom(page: Page) {
  const res = await page.request.post("/createRoom", { data: {} });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { name: string }).name;
}

async function openPeople(page: Page) {
  await page.getByRole("tab", { name: /People/ }).click();
}

async function openPasswordSettings(page: Page) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Room settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function readRoomPassword(page: Page) {
  const dialog = await openPasswordSettings(page);
  if (await dialog.getByRole("button", { name: "Show password" }).isVisible()) {
    await dialog.getByRole("button", { name: "Show password" }).click();
  }
  const value = dialog.getByLabel("Room password", { exact: true });
  await expect(value).not.toContainText("•");
  const password = (await value.textContent())!.trim();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  return password;
}

test("owner login, guest joins with the room password, is kicked out by a new password and can't reach Home", async ({
  join,
}) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const room = await createRoom(owner.page);
  await owner.page.goto(`/watch${room}`);
  await waitForRoom(owner.page);
  const password = await readRoomPassword(owner.page);
  expect(password).toMatch(/\S{4,}/);

  // A guest gets the join screen; a wrong password is refused
  const guest = await join(room, "Guest", { waitForRoom: false });
  const field = guest.page.getByLabel("Room password");
  await expect(field).toBeVisible();
  await field.fill("not-the-password");
  await guest.page.getByRole("button", { name: "Join room" }).click();
  await expect(
    guest.page.getByText("Wrong password. Try again."),
  ).toBeVisible();

  // The right one lets them in
  await field.fill(password);
  await guest.page.getByRole("button", { name: "Join room" }).click();
  await waitForRoom(guest.page);
  await expect(
    owner.page.getByRole("tab", { name: /People\s*2/ }),
  ).toBeVisible();

  // ...and asks them for a name once, which everyone sees
  await pickGuestName(guest.page, "Popcorn Pat");
  await openPeople(owner.page);
  await expect(owner.page.getByText("Popcorn Pat")).toBeVisible();
  await guest.page.reload();
  await waitForRoom(guest.page);
  await expect(
    guest.page.getByRole("dialog", { name: "What should we call you?" }),
  ).toHaveCount(0);

  // Guests have no Watch later list: the Queue tab only has Up next
  await guest.page.getByRole("tab", { name: /Queue/ }).click();
  await expect(guest.page.getByText("The queue is empty")).toBeVisible();
  await expect(
    guest.page.getByRole("radio", { name: /Watch later/ }),
  ).toHaveCount(0);
  await expect(
    owner.page.getByRole("radio", { name: /Watch later/ }),
  ).toHaveCount(0);
  await owner.page.getByRole("tab", { name: /Queue/ }).click();
  await expect(
    owner.page.getByRole("radio", { name: /Watch later/ }),
  ).toHaveCount(1);

  // Guests can't use Home: it asks for the instance password
  await guest.page.goto("/");
  await expect(
    guest.page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
  await expect(
    guest.page.getByRole("button", { name: "Create room" }),
  ).toHaveCount(0);
  // ...but the room still works for them
  await guest.page.goto(`/watch${room}`);
  await waitForRoom(guest.page);

  // The owner regenerates the password: the guest is sent back to the join screen
  const dialog = await openPasswordSettings(owner.page);
  await dialog.getByRole("button", { name: "Regenerate" }).click();
  await expect(
    guest.page.getByText("The room password changed. Ask for the new one."),
  ).toBeVisible();
  await expect(guest.page.getByLabel("Room password")).toBeVisible();
  await expect(guest.page.locator("#leftVideo")).toHaveCount(0);

  // The old password no longer works
  await guest.page.getByLabel("Room password").fill(password);
  await guest.page.getByRole("button", { name: "Join room" }).click();
  await expect(
    guest.page.getByText("Wrong password. Try again."),
  ).toBeVisible();
});

test("an invited member skips the room password and can be made the host", async ({
  join,
}) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const invite = await owner.page.request.post("/admin/invites");
  expect(invite.ok()).toBe(true);
  const { token } = (await invite.json()) as { token: string };
  const sam = uniqueName();

  // The invite creates an account and signs it in
  const member = await join(null, "Member");
  await member.page.goto(`/invite/${token}`);
  await expect(
    member.page.getByRole("heading", { name: "You're invited" }),
  ).toBeVisible();
  await member.page.getByLabel("Username", { exact: true }).fill(sam);
  await member.page
    .getByLabel("Password", { exact: true })
    .fill("member-password");
  await member.page.getByRole("button", { name: "Create account" }).click();
  await expect(
    member.page.getByRole("button", { name: "Create room" }),
  ).toBeVisible();
  await expect(member.page.getByText(sam, { exact: true })).toBeVisible();

  // It works once
  const again = await join(null, "Late");
  await again.page.goto(`/invite/${token}`);
  await expect(
    again.page.getByText("This invite was already used"),
  ).toBeVisible();

  // Members go straight into a room, no password and no name prompt
  const room = await createRoom(owner.page);
  await owner.page.goto(`/watch${room}`);
  await waitForRoom(owner.page);
  await member.page.goto(`/watch${room}`);
  await waitForRoom(member.page);
  await expect(
    member.page.getByRole("dialog", { name: "What should we call you?" }),
  ).toHaveCount(0);

  // Only the host has the room controls
  await openPeople(member.page);
  await expect(
    member.page.getByRole("button", { name: /Options for admin/ }),
  ).toHaveCount(0);

  // The owner hands the room over
  await openPeople(owner.page);
  await owner.page.getByRole("button", { name: `Options for ${sam}` }).click();
  await owner.page.getByRole("menuitem", { name: /Make host/ }).click();
  await expect(
    member.page.getByRole("button", { name: "Options for admin" }),
  ).toBeVisible();
  await expect(member.page.getByTitle("Room host")).toBeVisible();
  // The platform owner keeps the controls of every room
  await expect(
    owner.page.getByRole("button", { name: `Options for ${sam}` }),
  ).toBeVisible();
  // The chat says who handed it over
  await member.page.getByRole("tab", { name: /Chat/ }).click();
  await expect(
    member.page.getByText(`made ${sam} the host`).first(),
  ).toBeVisible();
});

/** "brave-otter-sings" → "Brave otter sings" (prettyRoomName) */
const prettyName = (roomId: string) => {
  const words = roomId.replace(/^\//, "").split("-").join(" ");
  return words[0].toUpperCase() + words.slice(1);
};

test("a member's rooms follow them to another device", async ({ join }) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const invite = await owner.page.request.post("/admin/invites");
  const { token } = (await invite.json()) as { token: string };
  const username = uniqueName();

  // Device A: the invite makes an account, which starts a room from Home
  const laptop = await join(null, "Laptop");
  await laptop.page.goto(`/invite/${token}`);
  await laptop.page.getByLabel("Username", { exact: true }).fill(username);
  await laptop.page
    .getByLabel("Password", { exact: true })
    .fill("member-password");
  await laptop.page.getByRole("button", { name: "Create account" }).click();
  await expect(
    laptop.page.getByText("Rooms you start or join show up here"),
  ).toBeVisible();
  await laptop.page.getByRole("button", { name: "Create room" }).click();
  await waitForRoom(laptop.page);
  const roomId = new URL(laptop.page.url()).pathname.split("/").pop()!;

  // ...visits a room the platform owner hosts, then goes back to its own
  const ownerRoom = await createRoom(owner.page);
  await laptop.page.goto(`/watch${ownerRoom}`);
  await waitForRoom(laptop.page);
  await laptop.page.goto(`/watch/${roomId}`);
  await waitForRoom(laptop.page);

  // Device B: a fresh browser (phone sized), same account, sees both on Home
  const phone = await join(null, "Phone", {
    viewport: { width: 390, height: 844 },
  });
  await login(phone.page, username, "member-password");
  const yours = phone.page.locator("section", {
    has: phone.page.getByRole("heading", { name: "Your rooms" }),
  });
  await expect(yours.getByText("1 of 3 rooms")).toBeVisible();
  await expect(yours.getByText(prettyName(roomId))).toBeVisible();
  // Device A is in it right now
  await expect(yours.getByText("1 watching")).toBeVisible();
  // ...and the room it joined, in the same row
  await expect(
    yours.getByRole("link", {
      name: new RegExp(`^${prettyName(ownerRoom)},.*Hosted by ${E2E_ADMIN}`),
    }),
  ).toBeVisible();

  // Opening it from there goes into the room
  await yours.getByText(prettyName(roomId)).click();
  await waitForRoom(phone.page);
  expect(new URL(phone.page.url()).pathname).toBe(`/watch/${roomId}`);
});

test("a member changes their password from the Account dialog: the other device is signed out, this one stays", async ({
  join,
}) => {
  const owner = await join(null, "Owner");
  await login(owner.page);
  const invite = await owner.page.request.post("/admin/invites");
  const { token } = (await invite.json()) as { token: string };
  const username = uniqueName();

  // Device A creates the account from the invite and opens a room
  const laptop = await join(null, "Laptop");
  await laptop.page.goto(`/invite/${token}`);
  await laptop.page.getByLabel("Username", { exact: true }).fill(username);
  await laptop.page
    .getByLabel("Password", { exact: true })
    .fill("first-password");
  await laptop.page.getByRole("button", { name: "Create account" }).click();
  await expect(
    laptop.page.getByRole("button", { name: "Create room" }),
  ).toBeVisible();
  const room = await createRoom(laptop.page);

  // Device B is signed in too, sitting in the room
  const phone = await join(null, "Phone");
  await login(phone.page, username, "first-password");
  await phone.page.goto(`/watch${room}`);
  await waitForRoom(phone.page);

  await laptop.page.goto(`/watch${room}`);
  await waitForRoom(laptop.page);
  await laptop.page.getByRole("button", { name: "More options" }).click();
  await laptop.page.getByRole("menuitem", { name: "Account" }).click();
  const dialog = laptop.page.getByRole("dialog", { name: "Account" });
  await expect(dialog.getByText(username, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Member since/)).toBeVisible();

  // A wrong current password is shown next to the field and keeps the session
  await dialog.getByLabel("Current password").fill("not-my-password");
  await dialog.getByLabel(/^New password/).fill("second-password");
  await dialog.getByLabel("Repeat the new password").fill("second-password");
  await dialog.getByRole("button", { name: "Change password" }).click();
  await expect(
    dialog.getByText("That isn't your current password."),
  ).toBeVisible();

  await dialog.getByLabel("Current password").fill("first-password");
  await dialog.getByRole("button", { name: "Change password" }).click();
  await expect(laptop.page.getByText(/Password changed/)).toBeVisible();

  // The phone is dropped from the room and its session is gone
  await expect(phone.page.getByText("Disconnected from server.")).toBeVisible();
  await phone.page.goto("/");
  await expect(
    phone.page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();

  // The laptop stays signed in, in the room and after a reload
  await laptop.page.keyboard.press("Escape");
  await laptop.page.reload();
  await waitForRoom(laptop.page);
  await login(phone.page, username, "second-password");
});

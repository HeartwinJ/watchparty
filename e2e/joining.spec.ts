import { expect, type Page } from "@playwright/test";
import {
  LONG,
  MEMBER_PASSWORD,
  chatLog,
  expectMedia,
  hostRoom,
  login,
  moreMenu,
  nameGuest,
  openPasswordSettings,
  openPeople,
  playUrl,
  playing,
  readRoomPassword,
  sendChat,
  test,
  waitForRoom,
  type Join,
  type Member,
} from "./helpers.ts";

// Getting into a room and being sent out of it, with accounts on (the "auth" project). Logging in, wrong passwords and
// invites: auth.spec.ts.

/** A member with a room of their own, open in their browser */
async function hostWithRoom(join: Join, member: () => Promise<Member>) {
  const account = await member();
  const host = await join(null, "Host", { storageState: account.storageState });
  await host.page.goto("/");
  const room = await hostRoom(host.page);
  await host.page.goto(`/watch${room}`);
  await waitForRoom(host.page);
  return { host, room, username: account.username };
}

const joinScreen = (page: Page) => page.getByLabel("Room password");
const removeFromRoom = async (page: Page, name: string) => {
  await openPeople(page);
  await page.getByRole("button", { name: `Options for ${name}` }).click();
  await page.getByRole("menuitem", { name: /Remove from room/ }).click();
};

test("a link with the password lets a guest straight in, in a fresh tab and in one already on the join screen", async ({
  join,
  member,
}) => {
  const { host, room } = await hostWithRoom(join, member);
  const password = await readRoomPassword(host.page);
  const link = `/watch${room}#pw=${encodeURIComponent(password)}`;

  const fresh = await join(null, "Fresh");
  await fresh.page.goto(link);
  await nameGuest(fresh.page, "Fresh Fran");
  await waitForRoom(fresh.page);
  // The password doesn't stay in the address bar, and the room's tab keeps working after a reload
  expect(new URL(fresh.page.url()).hash).toBe("");
  await fresh.page.reload();
  await waitForRoom(fresh.page);

  // Opened in a tab that already asks for the password: only the part after # changes, so nothing reloads
  const waiting = await join(room, "Waiting", { waitForRoom: false });
  await expect(joinScreen(waiting.page)).toBeVisible();
  await waiting.page.evaluate(
    (hash) => {
      location.hash = hash;
    },
    `#pw=${encodeURIComponent(password)}`,
  );
  await nameGuest(waiting.page, "Waiting Will");
  await waitForRoom(waiting.page);
  expect(new URL(waiting.page.url()).hash).toBe("");

  await openPeople(host.page);
  for (const name of ["Fresh Fran", "Waiting Will"]) {
    await expect(host.page.getByText(name, { exact: true })).toBeVisible();
  }
  // Nobody but the host gets to see the password
  for (const { page } of [fresh, waiting]) {
    const html = await page.content();
    expect(html).not.toContain(password);
  }
});

test("without a password anyone with the link is in; turning it on sends the guests to the join screen", async ({
  join,
  member,
}) => {
  const { host, room } = await hostWithRoom(join, member);
  const settings = await openPasswordSettings(host.page);
  const needed = settings.getByRole("switch", { name: "Require a password" });
  await expect(needed).toBeChecked();
  // Mantine hides the input itself behind its track
  await needed.click({ force: true });
  await expect(needed).not.toBeChecked();
  const guest = await join(room, "Guest", { waitForRoom: false });
  await nameGuest(guest.page, "Open Olga");
  await waitForRoom(guest.page);
  await needed.click({ force: true });
  await expect(joinScreen(guest.page)).toBeVisible();
  await expect(guest.page.locator("#leftVideo")).toHaveCount(0);
});

test("a removed guest can't come back, by reloading or with the password, until the host changes it", async ({
  join,
  member,
}) => {
  const { host, room } = await hostWithRoom(join, member);
  const password = await readRoomPassword(host.page);
  const guest = await join(null, "Guest");
  await guest.page.goto(`/watch${room}#pw=${encodeURIComponent(password)}`);
  await nameGuest(guest.page, "Rude Rudy");
  await waitForRoom(guest.page);
  const other = await join(null, "Other");
  await other.page.goto(`/watch${room}#pw=${encodeURIComponent(password)}`);
  await nameGuest(other.page, "Kind Kim");
  await waitForRoom(other.page);

  await removeFromRoom(host.page, "Rude Rudy");
  const removed = guest.page.getByText("You were removed from this room");
  await expect(removed).toBeVisible();
  await expect(guest.page.locator("#leftVideo")).toHaveCount(0);
  await expect(
    host.page.getByRole("tab", { name: /People\s*2/ }),
  ).toBeVisible();

  // Neither the reload nor the link with the right password gets them in
  for (const url of [
    `/watch${room}`,
    `/watch${room}#pw=${encodeURIComponent(password)}`,
  ]) {
    await guest.page.goto("about:blank");
    await guest.page.goto(url);
    const field = joinScreen(guest.page);
    await expect(removed.or(field)).toBeVisible();
    if (await field.isVisible()) {
      await field.fill(password);
      await guest.page.getByRole("button", { name: "Join room" }).click();
    }
    await expect(removed).toBeVisible();
  }
  // Everyone else stayed
  await sendChat(other.page, "still here");
  await host.page.getByRole("tab", { name: /Chat/ }).click();
  await expect(chatLog(host.page)).toContainText("still here");

  // A new password clears it
  const settings = await openPasswordSettings(host.page);
  await settings.getByRole("button", { name: "Regenerate" }).click();
  await expect(joinScreen(other.page)).toBeVisible();
  await host.page.keyboard.press("Escape");
  const next = await readRoomPassword(host.page);
  expect(next).not.toBe(password);
  await guest.page.goto("about:blank");
  await guest.page.goto(`/watch${room}#pw=${encodeURIComponent(next)}`);
  await waitForRoom(guest.page);
});

test("a removed member lands on Home and is kept out of that room only", async ({
  join,
  member,
}) => {
  const { host, room } = await hostWithRoom(join, member);
  const sam = await member();
  const visitor = await join(room, "Visitor", {
    storageState: sam.storageState,
  });
  await removeFromRoom(host.page, sam.username);
  await expect(
    visitor.page.getByText("You were removed from this room."),
  ).toBeVisible();
  await expect(
    visitor.page.getByRole("button", { name: "Create room" }),
  ).toBeVisible();

  await visitor.page.goto(`/watch${room}`);
  await expect(
    visitor.page.getByText("You were removed from this room."),
  ).toBeVisible();
  await expect(visitor.page).toHaveURL("/");
  // Their own rooms still open
  const own = await hostRoom(visitor.page);
  await visitor.page.goto(`/watch${own}`);
  await waitForRoom(visitor.page);
});

test("deleting a room while others watch tells them who did it, and its link is dead", async ({
  join,
  member,
}) => {
  const { host, room, username } = await hostWithRoom(join, member);
  const password = await readRoomPassword(host.page);
  const sam = await join(room, "Sam", {
    storageState: (await member()).storageState,
  });
  const guest = await join(null, "Guest");
  await guest.page.goto(`/watch${room}#pw=${encodeURIComponent(password)}`);
  await nameGuest(guest.page, "Guest Gwen");
  await waitForRoom(guest.page);
  await playUrl(host.page, LONG);
  await expectMedia(guest.page, playing(LONG), "the guest watches");

  await moreMenu(host.page, "Delete room");
  await host.page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete room" })
    .click();
  await expect(host.page.getByText("Room deleted.")).toBeVisible();
  await expect(host.page).toHaveURL("/");
  for (const { page } of [sam, guest]) {
    await expect(
      page.getByRole("heading", { name: "This room was deleted" }),
    ).toBeVisible();
    await expect(page.getByText(`${username} deleted this room`)).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
  }
  await expect(guest.page.getByRole("button", { name: "Go home" })).toHaveCount(
    0,
  );
  await guest.page.reload();
  await expect(guest.page.getByText("Room not found")).toBeVisible();
  await sam.page.getByRole("button", { name: "Go home" }).click();
  await expect(
    sam.page.getByRole("button", { name: "Create room" }),
  ).toBeVisible();
});

test("a password reset link works once, signs the old sessions out and the new password logs in", async ({
  join,
  member,
  owner,
}) => {
  const sam = await member();
  const room = await hostRoomAs(join, sam);
  const device = await join(room, "Device", { storageState: sam.storageState });
  const admin = await join(null, "Owner", { storageState: owner });
  await admin.page.goto("/admin");
  await admin.page
    .getByRole("button", { name: `Manage ${sam.username}` })
    .click();
  await admin.page
    .getByRole("menuitem", { name: "Password reset link" })
    .click();
  const link = await admin.page
    .getByRole("dialog")
    .getByRole("textbox")
    .inputValue();
  expect(new URL(link).pathname).toMatch(/^\/reset\/.+/);

  const fresh = await join(null, "Fresh");
  await fresh.page.goto(link);
  await expect(
    fresh.page.getByText(`Choose a new password for ${sam.username}.`),
  ).toBeVisible();
  const [next, repeat] = ["New password", "Repeat it"].map((label) =>
    fresh.page.getByRole("textbox", { name: label }),
  );
  await next.fill("a-new-password");
  await repeat.fill("a-nwe-password");
  await fresh.page.getByRole("button", { name: "Set password" }).click();
  await expect(
    fresh.page.getByText("The passwords don't match."),
  ).toBeVisible();
  await repeat.fill("a-new-password");
  await fresh.page.getByRole("button", { name: "Set password" }).click();
  await expect(
    fresh.page.getByRole("heading", { name: "Password changed" }),
  ).toBeVisible();

  // The device that was watching is signed out
  await expect(
    device.page.getByText("Disconnected from server."),
  ).toBeVisible();
  await device.page.goto("/");
  await expect(
    device.page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();

  await fresh.page.getByRole("button", { name: "Log in" }).click();
  await login(fresh.page, sam.username, "a-new-password");
  await device.page.goto(link);
  await expect(
    device.page.getByRole("heading", { name: "Can't reset the password" }),
  ).toBeVisible();
});

/** A room hosted by an account that has no page open */
async function hostRoomAs(join: Join, account: Member) {
  const { page, context } = await join(null, "Setup", {
    storageState: account.storageState,
  });
  const room = await hostRoom(page);
  await context.close();
  return room;
}

test("disabling an account puts it out of its room and refuses its login, until it's enabled again", async ({
  join,
  member,
  owner,
}) => {
  const sam = await member();
  const room = await hostRoomAs(join, sam);
  const device = await join(room, "Device", { storageState: sam.storageState });
  const other = await join(room, "Other", {
    storageState: (await member()).storageState,
  });
  await expect(
    other.page.getByRole("tab", { name: /People\s*2/ }),
  ).toBeVisible();

  const control = await join(null, "Admin page", { storageState: owner });
  await control.page.goto("/admin");
  const menu = async (item: string) => {
    await control.page
      .getByRole("button", { name: `Manage ${sam.username}` })
      .click();
    await control.page.getByRole("menuitem", { name: item }).click();
  };
  await menu("Disable");
  await control.page
    .getByRole("dialog", { name: `Disable ${sam.username}?` })
    .getByRole("button", { name: "Disable" })
    .click();
  await expect(
    device.page.getByText("Disconnected from server."),
  ).toBeVisible();
  await expect(
    other.page.getByRole("tab", { name: /People\s*1/ }),
  ).toBeVisible();

  await device.page.goto("/");
  await device.page.getByLabel("Username", { exact: true }).fill(sam.username);
  await device.page
    .getByLabel("Password", { exact: true })
    .fill(MEMBER_PASSWORD);
  await device.page.getByRole("button", { name: "Log in" }).click();
  await expect(
    device.page.getByText("This account is disabled."),
  ).toBeVisible();

  await menu("Enable");
  await login(device.page, sam.username, MEMBER_PASSWORD);
  await device.page.goto(`/watch${room}`);
  await waitForRoom(device.page);
  await expect(
    other.page.getByRole("tab", { name: /People\s*2/ }),
  ).toBeVisible();
});

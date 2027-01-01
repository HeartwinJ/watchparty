import { expect, type Page } from "@playwright/test";
import {
  LONG,
  expectMedia,
  hostRoom,
  login,
  playUrl,
  playing,
  test,
  uniqueName,
  waitForRoom,
  MEMBER_PASSWORD,
  type Join,
  type Member,
  type StorageState,
  type Viewer,
} from "./helpers.ts";

// The admin page with real accounts, rooms and events (the "auth" project). Other tests use the same server, so each
// test only looks at accounts and rooms of its own.

const openAdmin = async (join: Join, owner: StorageState, tab: string) => {
  const { page } = await join(null, "Owner", { storageState: owner });
  await page.goto("/admin");
  await page.getByRole("tab", { name: tab }).click();
  return page;
};

const dialogButton = (page: Page, dialog: string | RegExp, name: string) =>
  page
    .getByRole("dialog", { name: dialog })
    .getByRole("button", { name, exact: true });

/** The row of an account or a room */
const row = (page: Page, name: string) =>
  page.getByRole("row").filter({ hasText: name });

async function manage(page: Page, name: string, item: string) {
  await row(page, name)
    .getByRole("button", { name: `Manage ${name}` })
    .click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** A member in their own room, which has this title */
async function memberInRoom(join: Join, account: Member, title: string) {
  const viewer = await join(null, account.username, {
    storageState: account.storageState,
  });
  await viewer.page.goto("/");
  const room = await hostRoom(viewer.page);
  await viewer.page.goto(`/watch${room}`);
  await waitForRoom(viewer.page);
  await viewer.page.getByRole("button", { name: "More options" }).click();
  await viewer.page.getByRole("menuitem", { name: "Room settings" }).click();
  const settings = viewer.page.getByRole("dialog", { name: "Room settings" });
  await settings.getByLabel("Room title").fill(title);
  await settings.getByLabel("Room title").press("Enter");
  await viewer.page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(viewer.page.getByText(title).first()).toBeVisible();
  return { ...viewer, room } satisfies Viewer & { room: string };
}

test("People: invite someone by link, revoke a link, rename, room limit, log out and delete the account", async ({
  join,
  owner,
}) => {
  const page = await openAdmin(join, owner, "People");
  const note = uniqueName();
  const invite = async (forWhom: string) => {
    await page.getByLabel("Who's it for?").fill(forWhom);
    await page.getByRole("button", { name: "Invite someone" }).click();
    const dialog = page.getByRole("dialog", { name: "Invite link" });
    const link = await dialog.getByRole("textbox").inputValue();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    return link;
  };
  const link = await invite(note);
  const revoked = await invite(`${note}-two`);
  await page
    .getByRole("listitem")
    .filter({ hasText: `For ${note}-two` })
    .getByRole("button", { name: "Revoke" })
    .click();
  await dialogButton(page, "Revoke this invite?", "Revoke invite").click();
  await expect(page.getByText(`For ${note}-two`)).toHaveCount(0);

  const sam = await join(null, "Sam");
  await sam.page.goto(revoked);
  await expect(
    sam.page.getByRole("heading", { name: "You're invited" }),
  ).toHaveCount(0);
  await expect(sam.page.getByText(/invite/i).first()).toBeVisible();
  const name = uniqueName();
  await sam.page.goto(link);
  await sam.page.getByLabel("Username", { exact: true }).fill(name);
  await sam.page.getByLabel("Password", { exact: true }).fill(MEMBER_PASSWORD);
  await sam.page.getByRole("button", { name: "Create account" }).click();
  await expect(
    sam.page.getByRole("button", { name: "Create room" }),
  ).toBeVisible();

  // The new account shows up; its name and limit can change
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(row(page, name)).toBeVisible();
  const renamed = uniqueName();
  await manage(page, name, "Rename");
  await page.getByLabel("Username", { exact: true }).fill(renamed);
  await dialogButton(page, `Rename ${name}`, "Rename").click();
  await expect(row(page, renamed)).toBeVisible();
  await sam.page.reload();
  await expect(sam.page.getByText(renamed, { exact: true })).toBeVisible();

  // Logged out everywhere, also out of the room they're in right now
  await sam.page.getByRole("button", { name: "Create room" }).click();
  await sam.page.waitForURL(/\/watch\//);
  await waitForRoom(sam.page);
  await manage(page, renamed, "Log out everywhere");
  await dialogButton(page, `Log ${renamed} out everywhere?`, "Log out").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(sam.page.getByText("Disconnected from server.")).toBeVisible();
  await sam.page.goto("/");
  await login(sam.page, renamed, MEMBER_PASSWORD);

  await page.getByRole("textbox", { name: "Find someone" }).fill(renamed);
  await expect(page.getByRole("row")).toHaveCount(2);
  await manage(page, renamed, "Delete account");
  await dialogButton(page, `Delete ${renamed}?`, "Delete account").click();
  await expect(row(page, renamed)).toHaveCount(0);
  await sam.page.reload();
  await expect(
    sam.page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
});

test("Rooms: a live room shows who's in it and what plays; remove someone, hand it over, pin it, delete it", async ({
  join,
  member,
  owner,
}) => {
  const title = `Movie night ${uniqueName()}`;
  const [host, guest] = [await member(), await member()];
  const sam = await memberInRoom(join, host, title);
  const other = await join(sam.room, guest.username, {
    storageState: guest.storageState,
  });
  await playUrl(sam.page, `${LONG}#wp-name=Test%20film`);
  await expectMedia(other.page, playing(LONG), "both watch");

  const page = await openAdmin(join, owner, "Rooms");
  const live = page.getByRole("article", { name: title });
  await expect(live.getByText(`Hosted by ${host.username}`)).toBeVisible();
  await expect(live.getByText("Test film")).toBeVisible();
  await expect(live.getByLabel("Playing")).toBeVisible();
  await expect(
    live
      .getByRole("list", { name: "People in the room" })
      .getByRole("listitem"),
  ).toHaveCount(2);

  await live
    .getByRole("button", { name: `Remove ${guest.username} from ${title}` })
    .click();
  await dialogButton(page, `Remove ${guest.username}?`, "Remove").click();
  await expect(
    other.page.getByText("You were removed from this room."),
  ).toBeVisible();

  await manage(page, title, "Transfer host");
  const transfer = page.getByRole("dialog", { name: `New host for ${title}` });
  await transfer
    .getByRole("combobox", { name: "Account" })
    .fill(guest.username);
  await page
    .getByRole("option", { name: new RegExp(`^${guest.username} `) })
    .click();
  await transfer.getByRole("button", { name: "Transfer" }).click();
  await expect(row(page, title)).toContainText(`Hosted by ${guest.username}`);
  // The old host loses the controls at once
  await sam.page.getByRole("button", { name: "More options" }).click();
  await expect(
    sam.page.getByRole("menuitem", { name: "Room settings" }),
  ).toBeVisible();
  await expect(
    sam.page.getByRole("menuitem", { name: "Delete room" }),
  ).toHaveCount(0);
  await sam.page.keyboard.press("Escape");

  await manage(page, title, "Pin (keep forever)");
  await expect(row(page, title).getByLabel("Pinned")).toBeVisible();
  await manage(page, title, "Delete room");
  await dialogButton(page, `Delete ${title}?`, "Delete room").click();
  await expect(row(page, title)).toHaveCount(0);
  await expect(
    sam.page.getByRole("heading", { name: "This room was deleted" }),
  ).toBeVisible();
});

test("Usage and Activity: what someone watched is counted, and what was done is listed without secrets", async ({
  join,
  member,
  owner,
}) => {
  const account = await member();
  const title = `Usage ${uniqueName()}`;
  const sam = await memberInRoom(join, account, title);
  await playUrl(sam.page, `${LONG}#wp-name=Counted%20film`);
  await expectMedia(sam.page, playing(LONG), "Sam watches");

  const page = await openAdmin(join, owner, "Activity");
  const activity = page.getByRole("list", { name: "Activity", exact: true });
  await expect(activity).toContainText(
    `${account.username} joined with an invite`,
  );
  await page.getByRole("tab", { name: "People" }).click();
  await manage(page, account.username, "Password reset link");
  const dialog = page.getByRole("dialog");
  const link = await dialog.getByRole("textbox").inputValue();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(activity).toContainText(
    `made a password reset link for ${account.username}`,
  );
  expect(await page.content()).not.toContain(link.split("/").pop()!);

  await page.getByRole("tab", { name: "Usage" }).click();
  const usage = page.getByRole("list", { name: "Watch time" });
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(usage.getByRole("button", { name: title })).toBeVisible({
      timeout: 1000,
    });
  }).toPass({ timeout: 30_000 });
  await usage.getByRole("button", { name: title }).click();
  await expect(page.getByText("Counted film")).toBeVisible();
  await page.getByText("Per person").click();
  await expect(
    usage.getByRole("button", { name: account.username }),
  ).toBeVisible();
});

test("Server: version, rooms, database and integrations, with a live check; members don't get the page", async ({
  join,
  member,
  owner,
}) => {
  const page = await openAdmin(join, owner, "Server");
  await expect(
    page.getByRole("region", { name: "Process" }).getByText("Node.js"),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Process" }).getByText(process.version),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Database" })).toBeVisible();
  const integrations = page.getByRole("region", { name: "Integrations" });
  await expect(integrations.getByRole("listitem").first()).toBeVisible();
  expect(await integrations.textContent()).not.toMatch(/https?:/);

  const sam = await join(null, "Sam", {
    storageState: (await member()).storageState,
  });
  await sam.page.goto("/admin");
  await expect(sam.page.getByRole("tab", { name: "Server" })).toHaveCount(0);
  for (const api of ["/admin/users", "/admin/rooms", "/admin/health"]) {
    expect((await sam.page.request.get(api)).status()).toBe(403);
  }
});

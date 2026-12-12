import { expect, type Page } from "@playwright/test";
import { createRoom, sendChat, test } from "./helpers.ts";

// Notifications (a room setting, off by default): the host turns them on, a viewer is asked once and opts in, and
// while their tab is "hidden" chat and joins notify and the tab title counts unread messages. The Notification API
// (and the service worker registration's showNotification) is faked in the page (headless Chromium can't show real ones) and the tab is hidden by overriding
// document.visibilityState.

function fakeNotifications() {
  const w = window as any;
  w.__notes = [];
  w.__asked = 0;
  w.__hidden = false;
  class FakeNotification {
    static permission = "default";
    static async requestPermission() {
      w.__asked++;
      FakeNotification.permission = "granted";
      return "granted";
    }
    onclick = null;
    constructor(title: string, opts: NotificationOptions) {
      w.__notes.push({ title, body: opts.body, tag: opts.tag });
    }
    close() {}
  }
  w.Notification = FakeNotification;
  // With the service worker (production build) notifications go through its registration
  const proto = ServiceWorkerRegistration.prototype as any;
  proto.showNotification = async (title: string, opts: NotificationOptions) => {
    w.__notes.push({ title, body: opts.body, tag: opts.tag, sw: true });
  };
  proto.getNotifications = async () => [];
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (w.__hidden ? "hidden" : "visible"),
  });
}

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    (window as any).__hidden = h;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

const notes = (page: Page) =>
  page.evaluate(
    () =>
      (window as any).__notes as { title: string; body: string; tag: string }[],
  );

test("the host turns notifications on; a viewer opts in and is notified in the background", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const host = await join(room, "Host");
  const viewer = await join(room, "Viewer", { initScript: fakeNotifications });

  // Off by default: no prompt, no badge
  await setHidden(viewer.page, true);
  await sendChat(host.page, "before it was on");
  await expect.poll(() => viewer.page.title()).not.toMatch(/^\(\d+\)/);
  await setHidden(viewer.page, false);

  await host.page.getByRole("button", { name: "More options" }).click();
  await host.page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = host.page.getByRole("dialog", { name: "Room settings" });
  await dialog.getByRole("switch", { name: /^Notifications/ }).click();
  await expect(
    dialog.getByRole("switch", { name: /^Notifications/ }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Done" }).click();

  // Asked once, and only "Turn on" requests the permission
  await expect(
    viewer.page.getByText("Get notified when this tab"),
  ).toBeVisible();
  expect(await viewer.page.evaluate(() => (window as any).__asked)).toBe(0);
  await viewer.page.getByRole("button", { name: "Turn on" }).click();
  await expect
    .poll(() => viewer.page.evaluate(() => (window as any).__asked))
    .toBe(1);

  await setHidden(viewer.page, true);
  await sendChat(host.page, "popcorn is ready");
  await expect
    .poll(async () => (await notes(viewer.page)).map((n) => n.body))
    .toContain("popcorn is ready");
  await expect.poll(() => viewer.page.title()).toMatch(/^\(1\) /);

  // Someone joining notifies too (a different kind, so not held back by the chat limit)
  await join(room, "Late");
  await expect
    .poll(async () => (await notes(viewer.page)).map((n) => n.body))
    .toContainEqual(expect.stringMatching(/joined$/));
  for (const n of await notes(viewer.page)) {
    expect(`${n.title} ${n.body}`).not.toMatch(/https?:\/\//);
    expect(n.tag).toMatch(/^wp:/);
  }

  // Back to the tab: the badge clears
  await setHidden(viewer.page, false);
  await expect.poll(() => viewer.page.title()).not.toMatch(/^\(\d+\)/);
  // The host's own messages never notify the host
  expect(await host.page.evaluate(() => "__notes" in window)).toBe(false);
});

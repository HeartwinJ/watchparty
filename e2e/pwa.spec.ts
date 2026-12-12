import { expect } from "@playwright/test";
import { createRoom, test, waitForRoom } from "./helpers.ts";

// Install as an app: the manifest, the service worker (app shell only), the offline card and the
// "A newer version is available" toast, against the real build.

test("the app installs, works offline as a shell and offers new versions without reloading by itself", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const { page, context } = await join(room, "Viewer");

  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="manifest"]',
    );
    return (await fetch(link!.href)).json();
  });
  expect(manifest).toMatchObject({
    display: "standalone",
    start_url: "/",
    scope: "/",
  });
  expect(manifest.icons.map((i: { purpose: string }) => i.purpose)).toContain(
    "maskable",
  );
  const sw = await page.request.get("/sw.js");
  expect(sw.headers()["cache-control"]).toBe("no-cache");

  // Registered after load; from the next load on it controls the page
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await waitForRoom(page);
  expect(
    await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL),
  ).toMatch(/\/sw\.js$/);
  const cached = await page.evaluate(async () => {
    const all: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      all.push(...(await cache.keys()).map((r) => new URL(r.url).pathname));
    }
    return all;
  });
  // Only the shell and build assets: never API calls, sockets, subtitles or media
  expect(cached).toContain("/");
  for (const path of cached) {
    expect(path === "/" || path.startsWith("/assets/")).toBe(true);
  }

  // A new deploy: a persistent toast, and no reload until the person asks
  await page.route("**/version.json", (route) =>
    route.fulfill({ json: { buildId: "a-newer-build" } }),
  );
  await page.evaluate(() => {
    (window as any).__beforeUpdate = true;
    window.dispatchEvent(new Event("focus"));
  });
  const toast = page.getByText("A newer version of WatchParty is available");
  await expect(toast).toBeVisible();
  expect(await page.evaluate(() => (window as any).__beforeUpdate)).toBe(true);
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("button", { name: "Reload" }).click(),
  ]);
  await waitForRoom(page);
  expect(await page.evaluate(() => (window as any).__beforeUpdate)).toBe(
    undefined,
  );

  // Offline: the stored shell opens and explains, and comes back by itself
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("You're offline")).toBeVisible();
  await context.setOffline(false);
  await waitForRoom(page);
});

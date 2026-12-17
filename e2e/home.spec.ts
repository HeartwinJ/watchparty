import { expect } from "@playwright/test";
import { test, waitForRoom } from "./helpers.ts";

// Home's browsing page with the fake catalog from e2e/media-server.ts (no AIOStreams here): the hero and rows,
// search, a title's details with its episodes, a pasted link, and the Rooms switcher. Open mode (the
// "open" project): no login, everyone is the owner.

test("browse, search, open a show's details, and start a room from a pasted link", async ({
  join,
}) => {
  const { page } = await join(null, "Sam");
  await page.goto("/");

  // The hero and Explore's rows
  const hero = page.getByRole("region", { name: "Picks for you" });
  await expect(
    hero.getByRole("button", { name: /^Watch (?!later)/ }),
  ).toBeVisible();
  const popular = page.getByRole("list", { name: "Popular movies" });
  await expect(
    popular.getByRole("button", { name: /^Harbor Lights/ }),
  ).toBeVisible();

  // Search finds the show; its details list the episodes
  const search = page.getByRole("searchbox", {
    name: "Search movies, shows and anime, or paste a link",
  });
  await search.fill("signal");
  const results = page.getByRole("region", { name: "Results for signal" });
  await results.getByRole("button", { name: /^Signal Lost/ }).click();
  const details = page.getByRole("dialog");
  await expect(
    details.getByRole("heading", { name: "Episodes" }),
  ).toBeVisible();
  await details.getByRole("button", { name: "Season 2" }).click();
  await expect(
    details.getByRole("button", {
      name: /^Watch episode 4, Episode 4 of season 2/,
    }),
  ).toBeVisible();

  // Watch says there are no streams to pick here. (Watch later isn't saved: in open mode every test shares one
  // account, and a saved title would join other tests' Pick together decks; the unit tests cover it.)
  await details.getByRole("button", { name: "Watch S1 E1" }).click();
  await expect(page.getByText(/aren't set up here/)).toBeVisible();
  await expect(
    details.getByRole("button", { name: "Watch later", pressed: false }),
  ).toBeVisible();
  await details.getByRole("button", { name: "Close" }).click();

  // Clearing the search brings the rows back
  await search.press("Escape");
  await expect(popular).toBeVisible();

  // A pasted link starts a room playing it
  await search.fill("https://cdn.example.com/clip.mp4");
  await page
    .getByRole("region", { name: "Pasted link" })
    .getByRole("button", { name: "Watch" })
    .click();
  await waitForRoom(page);
  const roomId = new URL(page.url()).pathname.split("/").pop()!;

  // The Rooms switcher in the room lists it as the room you're in
  await page.getByRole("button", { name: /^Rooms/ }).click();
  await expect(
    page.getByRole("menuitem", { name: /You're here/ }),
  ).toHaveAttribute("href", `/watch/${roomId}`);
});

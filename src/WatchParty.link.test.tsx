// Opening an invite link that carries the room's password. The app reads it once per page load, so this has a file
// (and with it a page load) of its own.
import { screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { openApp, quiet } from "./test/fakeApp";

it("opens the room without asking, and hides the password", async () => {
  quiet();
  const app = await openApp("/watch/brave-otter#pw=popcorn", {
    rooms: { "brave-otter": { title: "Movie night", password: "popcorn" } },
  });
  // Before anything else could put the address somewhere
  expect(window.location.href).toMatch(/\/watch\/brave-otter$/);
  await screen.findByText("Joining the room…");
  expect(app.http.to("POST /rooms/brave-otter/join")[0].body).toEqual({
    password: "popcorn",
  });
  expect(screen.queryByText("Join Movie night")).toBeNull();
  await app.connect();
});

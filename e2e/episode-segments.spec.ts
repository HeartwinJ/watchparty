import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { io as connect } from "socket.io-client";
import {
  LONG,
  createRoom,
  expectMedia,
  playUrl,
  playing,
  showControls,
  test,
} from "./helpers.ts";

/** What the source picker attaches to an episode it plays (the fake IntroDB in media-server.ts knows tt9000101) */
const META: VideoMeta = {
  source: "aiostreams",
  type: "series",
  id: "tt9000101:1:1",
  imdbId: "tt9000101",
  season: 1,
  episode: 1,
  title: "The e2e Show",
  episodeTitle: "Pilot",
  poster: null,
  bingeGroup: null,
};

/** Sends CMD:videoMeta for `url` like the picker does (the e2e can't reach AIOStreams), from a socket of its own */
async function attachMeta(baseURL: string, room: string, url: string) {
  const socket = connect(`${baseURL}${room}`, {
    transports: ["websocket"],
    query: { clientId: randomUUID() },
    auth: { sessionId: randomUUID() + randomUUID() },
    forceNew: true,
    reconnection: false,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve());
      socket.once("connect_error", reject);
    });
    const arrived = new Promise<void>((resolve) =>
      socket.on("REC:episodeSegments", (info: EpisodeSegmentsInfo | null) => {
        if (info?.video === url) {
          resolve();
        }
      }),
    );
    socket.emit("CMD:videoMeta", { url, meta: META });
    await arrived;
  } finally {
    socket.disconnect();
  }
}

async function setAutoSkip(page: Page, on: boolean) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Room settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Room settings" });
  const toggle = dialog.getByRole("switch", {
    name: /Skip intros automatically/,
  });
  await toggle.click({ force: true });
  await expect(toggle).toBeChecked({ checked: on });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}

test("episode timestamps: the Skip intro button, Undo, and automatic intro skips", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  // Skip intro off (the default): inside the intro a "Skip intro" button appears; it skips everyone
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays the episode");
  await attachMeta(baseURL!, room, LONG);
  await expectMedia(b.page, (m) => m.time >= 3.5, "B is in the intro");
  const skip = b.page.getByRole("button", { name: "Skip intro" });
  await expect(skip).toBeVisible();
  await skip.click();
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => m.time >= 39 && m.time < 50,
      `${v.label} skipped to the end of the intro`,
    );
  }
  await expect(a.page.getByText(/skipped the intro/).first()).toBeVisible();
  await expect(a.page.getByText("Skipped intro (0:37)")).toBeVisible();
  await expect(b.page.getByRole("button", { name: "Skip intro" })).toHaveCount(
    0,
  );

  // The seek bar names the intro
  await showControls(a.page);
  const bar = a.page.getByRole("slider", { name: "Seek" });
  const box = await bar.boundingBox();
  if (!box) throw new Error("no seek bar");
  await a.page.mouse.move(box.x + (box.width * 20) / 600, box.y + 2);
  await expect(bar).toContainText("Intro");

  // Undo takes everyone back to the start of the intro
  await a.page.getByRole("button", { name: "Undo" }).click();
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => m.time >= 3 && m.time < 12,
      `${v.label} back in the intro`,
    );
  }

  // Skip intro on: the next episode's intro is skipped for everyone without a click
  await setAutoSkip(a.page, true);
  const next = `${LONG}?ep2`;
  await playUrl(a.page, next);
  await expectMedia(a.page, playing(next), "A plays the next episode");
  await attachMeta(baseURL!, room, next);
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => m.src === next && m.time >= 39 && m.time < 55,
      `${v.label} skipped the intro on its own`,
      25_000,
    );
  }
  await expect(b.page.getByText("Skipped intro (0:37)")).toBeVisible();
});

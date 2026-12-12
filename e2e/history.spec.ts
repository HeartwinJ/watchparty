import { expect } from "@playwright/test";
import {
  LONG,
  SHORT,
  createRoom,
  expectMedia,
  playUrl,
  playing,
  showControls,
  test,
} from "./helpers.ts";

test("the History tab lists what the room watched and plays it again where it left off", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  const first = `${LONG}#wp-name=First%20video`;
  await playUrl(a.page, first);
  await expectMedia(b.page, playing(LONG), "B plays the first video");
  // A seek is saved to the history right away (PageUp on the seek bar: +30 s)
  await expectMedia(a.page, (m) => m.time > 1, "A is playing");
  await showControls(a.page);
  const bar = a.page.getByRole("slider", { name: "Seek" });
  await bar.focus();
  await bar.press("PageUp");
  await expectMedia(b.page, (m) => m.time > 25, "B follows the seek past 25 s");

  // B opens the History tab: the entry is there, with what's left (no URL anywhere)
  await b.page.getByRole("tab", { name: /History/ }).click();
  const list = b.page.getByRole("list", { name: "Watch history" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("First video");
  await expect(list).toContainText(/min left/);
  await expect(list).not.toContainText("127.0.0.1");

  // A moves on; B's open tab updates by itself
  await playUrl(a.page, `${SHORT}#wp-name=Second%20clip`);
  await expectMedia(b.page, playing(SHORT), "B plays the second video");
  await expect(list).toContainText("First video");

  // B plays the first video again from History: everyone resumes around where the room left it
  await list
    .getByRole("button", { name: "Resume First video for everyone" })
    .click();
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => playing(LONG)(m) && m.time > 25,
      `${v.label} resumes the first video where the room left it`,
    );
  }
  await b.page.getByRole("tab", { name: /Chat/ }).click();
  // A normal "changed the video" line, now for the second time
  await expect(
    b.page.getByText(/changed the video to First video/),
  ).toHaveCount(2);
});

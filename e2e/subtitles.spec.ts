import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import {
  LONG,
  SHORT,
  createRoom,
  expectMedia,
  focusPlayer,
  playUrl,
  playing,
  seekBarTo,
  shortcut,
  showControls,
  test,
  type Viewer,
} from "./helpers.ts";

/** An .srt with a numbered line every 10 s, 5 s long: "Line 1" at 0-5 s, "Line 2" at 10-15 s, … */
const SRT = Array.from({ length: 30 }, (_, i) => {
  const ts = (s: number) =>
    `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")},000`;
  return `${i + 1}\n${ts(i * 10)} --> ${ts(i * 10 + 5)}\nLine ${i + 1} ¿qué?\n`;
}).join("\n");

/** The subtitle overlay's text (SubtitleCues) */
const cues = (page: Page) => page.locator('[aria-live="off"]').first();

async function openSubtitles(page: Page) {
  await showControls(page);
  await page.getByRole("button", { name: "Subtitles", exact: true }).click();
  await expect(
    page.getByRole("menu", { name: "Subtitle tracks" }),
  ).toBeVisible();
}

async function uploadSubtitles(page: Page) {
  await openSubtitles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Load a .srt / .vtt file…" }).click();
  await (
    await chooser
  ).setFiles({
    name: "movie.srt",
    mimeType: "application/x-subrip",
    buffer: Buffer.from(SRT),
  });
  await expect(
    page.getByRole("menuitemradio", { name: /Room subtitles/ }),
  ).toBeChecked();
  await page.keyboard.press("Escape");
}

/** Seconds at which the second line starts for this person */
const secondLine = ({ page }: Viewer) =>
  page.evaluate(() => {
    const tracks =
      document.querySelector<HTMLVideoElement>("#leftVideo")!.textTracks;
    return [...tracks].find((t) => t.mode !== "disabled")?.cues?.[1]?.startTime;
  });
const expectSecondLineAt = (v: Viewer, seconds: number) =>
  expect
    .poll(async () => (await secondLine(v)) ?? -1, {
      message: `${v.label}'s second line`,
    })
    .toBeCloseTo(seconds, 2);

async function typeOffset({ page }: Viewer, seconds: string) {
  const field = page.getByRole("textbox", {
    name: "Subtitle offset in seconds",
  });
  await field.click();
  // It swaps "+2.5 s" for the plain number first
  await expect(field).toHaveValue(/^-?[\d.]+$/);
  await field.fill(seconds);
  await field.press("Enter");
}

/** A and B watch the same paused video with uploaded subtitles */
async function watchWithSubtitles(
  join: (r: string, l: string) => Promise<Viewer>,
  baseURL: string,
) {
  // The server remembers the timing per file: every test gets a file nobody saw before
  const video = `${LONG}?${randomUUID()}`;
  const room = await createRoom(baseURL);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, video);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(video), `${v.label} plays`);
  }
  await shortcut(a.page, "k");
  await expectMedia(b.page, (m) => m.paused, "paused");
  await uploadSubtitles(a.page);
  for (const v of [a, b]) {
    await expectSecondLineAt(v, 10);
  }
  return { room, video, a, b };
}

test("an uploaded subtitle file shows for everyone, a late joiner too, and turning it off is personal", async ({
  join,
  baseURL,
}) => {
  const { room, a, b } = await watchWithSubtitles(join, baseURL!);
  await seekBarTo(b.page, 302);
  const late = await join(room, "Late");
  // 290-295 is the last line: nothing here
  for (const v of [a, b, late]) {
    await expectMedia(v.page, (m) => m.time > 295, "past the last line");
    await expect(cues(v.page)).toHaveText("");
  }
  await a.page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  // Home (0 s) for the whole room: the first line, with its accents intact
  await showControls(a.page);
  await a.page.getByRole("slider", { name: "Seek" }).press("Home");
  for (const v of [a, b, late]) {
    await expect(cues(v.page)).toHaveText("Line 1 ¿qué?");
  }

  await openSubtitles(b.page);
  await b.page.getByRole("menuitemradio", { name: "Off" }).click();
  await expect(cues(b.page)).toHaveText("");
  await expect(cues(a.page)).toHaveText("Line 1 ¿qué?");
  await expect(cues(late.page)).toHaveText("Line 1 ¿qué?");
});

test("the timing offset moves the lines for everyone, or for just me until Reset", async ({
  join,
  baseURL,
}) => {
  const { room, a, b } = await watchWithSubtitles(join, baseURL!);
  await openSubtitles(a.page);
  await typeOffset(a, "2.5");
  for (const v of [a, b]) {
    await expectSecondLineAt(v, 12.5);
  }

  // Just me
  await openSubtitles(b.page);
  await b.page.getByRole("button", { name: "Just me" }).click();
  await typeOffset(b, "-4");
  await expectSecondLineAt(b, 6);
  // Someone joining gets the room's timing, not B's
  const late = await join(room, "Late");
  await expectSecondLineAt(late, 12.5);
  await expectSecondLineAt(a, 12.5);

  // The room's offset changing again doesn't touch B's own, until Reset
  await a.page
    .getByRole("button", { name: "Subtitles 0.1 seconds later" })
    .click();
  await expectSecondLineAt(late, 12.6);
  await expectSecondLineAt(b, 6);
  await b.page.getByRole("button", { name: "Reset subtitle offset" }).click();
  await expectSecondLineAt(b, 12.6);
  await expectSecondLineAt(a, 12.6);
});

test("another video doesn't keep the old one's subtitles; the first one gets its timing back", async ({
  join,
  baseURL,
}) => {
  const { video, a, b } = await watchWithSubtitles(join, baseURL!);
  await focusPlayer(a.page);
  await a.page.keyboard.press("]");
  for (const v of [a, b]) {
    await expectSecondLineAt(v, 10.1);
  }
  await playUrl(b.page, SHORT);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(SHORT), `${v.label} plays the next`);
    expect(await secondLine(v)).toBeUndefined();
    await expect(cues(v.page)).toHaveText("");
  }
  await playUrl(a.page, video);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(video), `${v.label} plays the first`);
  }
  await uploadSubtitles(b.page);
  for (const v of [a, b]) {
    await expectSecondLineAt(v, 10.1);
  }
});

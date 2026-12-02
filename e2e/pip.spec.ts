import { expect, type Page } from "@playwright/test";
import {
  LONG,
  createRoom,
  expectMedia,
  media,
  playUrl,
  playing,
  showControls,
  test,
} from "./helpers.ts";

/** A WebVTT file with a numbered line every 5 s for 10 min */
function numberedVtt() {
  const ts = (s: number) =>
    `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.000`;
  let vtt = "WEBVTT\n\n";
  for (let i = 0; i < 120; i++) {
    vtt += `${ts(i * 5)} --> ${ts(i * 5 + 5)}\nLine ${i + 1}\n\n`;
  }
  return vtt;
}

/** Loads a room subtitle the way a person does: CC menu → URL → Load */
async function loadSubtitleUrl(page: Page, url: string) {
  await showControls(page);
  await page.getByRole("button", { name: "Subtitles", exact: true }).click();
  await page.getByRole("button", { name: "From a URL…" }).click();
  await page.getByRole("textbox", { name: "Subtitle URL" }).fill(url);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.keyboard.press("Escape");
}

/** The subtitle overlay's text (SubtitleCues) */
const cues = (page: Page) => page.locator('[aria-live="off"]').first();

test("document picture-in-picture shows the room's subtitles, keeps playing in sync and comes back", async ({
  join,
  baseURL,
}) => {
  const res = await fetch(`${baseURL}/subtitle`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: numberedVtt(),
  });
  const { hash } = (await res.json()) as { hash: string };
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");

  await playUrl(a.page, LONG);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
  }
  await loadSubtitleUrl(a.page, `${baseURL}/subtitle/${hash}`);
  await expect(cues(a.page)).toHaveText(/Line \d+/);

  // Open the PiP window: the same <video> moves into it, with our subtitle overlay
  await showControls(a.page);
  const opened = a.context.waitForEvent("page");
  await a.page.getByRole("button", { name: "Picture in picture" }).click();
  const pip = await opened;
  await expect(pip.locator("video")).toHaveCount(1);
  await expect(a.page.locator("#leftVideo")).toHaveCount(0);
  await expect(a.page.getByText("Playing in picture-in-picture")).toBeVisible();
  await expect(cues(pip)).toHaveText(/Line \d+/);
  const t0 = await pip.evaluate(
    () => document.querySelector("video")!.currentTime,
  );
  await expect
    .poll(() =>
      pip.evaluate(() => {
        const v = document.querySelector("video")!;
        return !v.paused && v.currentTime;
      }),
    )
    .toBeGreaterThan(t0 + 1);

  // A subtitle offset change applies live (] in the window = +0.1 s for everyone)
  const secondCueStart = () =>
    pip.evaluate(() => {
      const track = [...document.querySelector("video")!.textTracks].find(
        (t) => t.mode !== "disabled",
      );
      return track?.cues?.[1]?.startTime;
    });
  const start = (await secondCueStart())!;
  await pip.keyboard.press("]");
  await expect.poll(secondCueStart).toBeCloseTo(start + 0.1, 3);

  // Subtitles off and on again from the window's own list
  await pip.mouse.move(100, 100);
  await pip.getByRole("button", { name: "Subtitles" }).click();
  await pip.getByRole("menuitemradio", { name: "Off" }).click();
  await expect(cues(pip)).toHaveText("");
  await pip.getByRole("button", { name: "Subtitles" }).click();
  await pip.getByRole("menuitemradio", { name: /Room subtitles/ }).click();
  await expect(cues(pip)).toHaveText(/Line \d+/);

  // Pause for everyone from the window's keyboard, then play again
  await pip.keyboard.press("k");
  await expectMedia(b.page, (m) => m.paused, "B paused from the PiP window");
  await pip.keyboard.press("k");
  await expectMedia(b.page, playing(LONG), "B plays again");

  // Back to tab: the video returns to the page, still playing and in sync with B
  const closed = pip.waitForEvent("close");
  await pip
    .getByRole("button", { name: "Back to tab" })
    .click()
    .catch(() => {
      // The window can close before the click resolves
    });
  await closed;
  await expect(a.page.locator("#leftVideo")).toHaveCount(1);
  await expect(a.page.getByText("Playing in picture-in-picture")).toHaveCount(
    0,
  );
  await expectMedia(a.page, playing(LONG), "A plays in the page again");
  await expect(cues(a.page)).toHaveText(/Line \d+/);
  await expect
    .poll(async () => {
      const [ma, mb] = await Promise.all([media(a.page), media(b.page)]);
      return Math.abs(ma.time - mb.time);
    })
    .toBeLessThan(1.5);
});

test("volume boost stays bound while the video is in the picture-in-picture window", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  // Counts the Web Audio bindings (createMediaElementSource is permanent: moving the element must not need another)
  const a = await join(room, "A", {
    initScript: () => {
      const proto = AudioContext.prototype;
      const original = proto.createMediaElementSource;
      proto.createMediaElementSource = function (el) {
        const w = window as unknown as {
          __binds?: number;
          __ctx?: AudioContext;
        };
        w.__binds = (w.__binds ?? 0) + 1;
        w.__ctx = this as AudioContext;
        return original.call(this, el);
      };
    },
  });
  const audio = () =>
    a.page.evaluate(() => {
      const w = window as unknown as {
        __binds?: number;
        __ctx?: AudioContext;
      };
      return { binds: w.__binds ?? 0, state: w.__ctx?.state };
    });
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays");
  await showControls(a.page);
  await a.page.getByRole("button", { name: "Audio", exact: true }).click();
  await a.page
    .getByRole("dialog", { name: "Audio", exact: true })
    .getByRole("group", { name: "Boost" })
    .getByRole("button", { name: "200%" })
    .click();
  await a.page.keyboard.press("Escape");
  await expectMedia(a.page, playing(LONG), "A plays boosted");
  await expect.poll(audio).toEqual({ binds: 1, state: "running" });

  await showControls(a.page);
  const opened = a.context.waitForEvent("page");
  await a.page.getByRole("button", { name: "Picture in picture" }).click();
  const pip = await opened;
  await expect(pip.locator("video")).toHaveCount(1);
  const t0 = await pip.evaluate(
    () => document.querySelector("video")!.currentTime,
  );
  await expect
    .poll(() =>
      pip.evaluate(() => document.querySelector("video")!.currentTime),
    )
    .toBeGreaterThan(t0 + 1);
  // No reload, no second binding, the boost's audio graph keeps running
  expect(await audio()).toEqual({ binds: 1, state: "running" });
  await expect(pip.locator("video")).toHaveAttribute(
    "crossorigin",
    "anonymous",
  );

  await pip.evaluate(() => window.close());
  await expect(a.page.locator("#leftVideo")).toHaveCount(1);
  await expectMedia(a.page, playing(LONG), "A plays in the page again");
  await showControls(a.page);
  await expect(a.page.locator('[class*="_boostBadge_"]')).toHaveText("200%");
  expect(await audio()).toEqual({ binds: 1, state: "running" });
});

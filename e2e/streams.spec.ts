import { expect, type Page } from "@playwright/test";
import {
  DASH,
  HLS,
  LONG,
  TWO_AUDIO,
  createRoom,
  expectInSync,
  expectMedia,
  playUrl,
  playing,
  seekBarTo,
  shortcut,
  showControls,
  test,
} from "./helpers.ts";

// HLS, DASH and files with several audio tracks: the real hls.js, dash.js and converter on small files of ours

/** Both go through Media Source, so the <video> has a blob: src */
const streaming = (m: { src: string; paused: boolean; readyState: number }) =>
  m.src.startsWith("blob:") && !m.paused && m.readyState >= 2;

for (const [kind, url] of [
  ["HLS", HLS],
  ["DASH", DASH],
] as const) {
  test(`${kind}: everyone plays in sync, seeks and pauses together, and a late joiner lands on the room time`, async ({
    join,
    baseURL,
  }) => {
    const room = await createRoom(baseURL!);
    const a = await join(room, "A");
    const b = await join(room, "B");
    await playUrl(a.page, url);
    for (const v of [a, b]) {
      await expectMedia(
        v.page,
        (m) => streaming(m) && Math.abs(m.duration - 60) < 1,
        `${v.label} plays the stream`,
      );
    }
    await seekBarTo(b.page, 35);
    for (const v of [a, b]) {
      await expectMedia(
        v.page,
        (m) => streaming(m) && m.time > 33 && m.time < 50,
        `${v.label} plays from the seek`,
      );
    }
    const late = await join(room, "Late");
    await expectMedia(
      late.page,
      (m) => streaming(m) && m.time > 33,
      "the late joiner plays",
    );
    await expectInSync([a, b, late]);
    // The ready check for the late joiner is over
    await expectMedia(a.page, streaming, "A plays on");

    await shortcut(a.page, "k");
    for (const v of [a, b, late]) {
      await expectMedia(v.page, (m) => m.paused, `${v.label} is paused`);
    }
    // And back to a plain file
    await playUrl(b.page, LONG);
    for (const v of [a, b, late]) {
      await expectMedia(v.page, playing(LONG), `${v.label} plays the file`);
    }
  });
}

test("the queue moves on when a stream has played to its end", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  // The same player shows all three: each has to end by itself and hand over to the next one
  const name = (url: string, title: string) => `${url}#wp-name=${title}`;
  await playUrl(a.page, name(DASH, "First"));
  for (const v of [a, b]) {
    await expectMedia(v.page, streaming, `${v.label} plays the DASH stream`);
  }
  await playUrl(a.page, name(HLS, "Second"), { queue: true });
  await playUrl(b.page, name(LONG, "Third"), { queue: true });
  await a.page.getByRole("tab", { name: /Queue/ }).click();
  const upNext = a.page.getByRole("list", { name: "Up next" });
  await expect(upNext.getByRole("listitem")).toHaveText([/Second/, /Third/]);

  await seekBarTo(b.page, 57);
  await expect(upNext.getByRole("listitem")).toHaveText([/Third/]);
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => streaming(m) && m.time > 1 && m.time < 50,
      `${v.label} plays the HLS stream`,
    );
  }

  await seekBarTo(a.page, 57);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays the file`);
  }
  await expect(upNext.getByRole("listitem")).toHaveCount(0);
});

/**
 * The loudest frequency in what the video plays, in Hz (0: silence). Only for converted playback: browsers don't let a
 * page listen to a file from another host that it plays as it is.
 */
const pitch = (page: Page) =>
  page.evaluate(async () => {
    const video = document.querySelector<HTMLVideoElement>("#leftVideo")!;
    if (!video.currentSrc.startsWith("blob:")) {
      return 0;
    }
    const stream: MediaStream = (video as any).captureStream();
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) {
      return 0;
    }
    const ctx = new AudioContext();
    try {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 4096;
      ctx.createMediaStreamSource(new MediaStream(tracks)).connect(analyser);
      const bins = new Uint8Array(analyser.frequencyBinCount);
      // Long enough to fill the analyser (4096 samples)
      await new Promise((resolve) => setTimeout(resolve, 300));
      analyser.getByteFrequencyData(bins);
      const top = bins.indexOf(Math.max(...bins));
      return bins[top] > 50 ? (top * ctx.sampleRate) / analyser.fftSize : 0;
    } finally {
      await ctx.close();
    }
  });
const expectPitch = (page: Page, hz: number, message: string) =>
  expect
    .poll(async () => Math.abs((await pitch(page)) - hz) < 40, {
      message,
      timeout: 20_000,
    })
    .toBe(true);

test("choosing another audio track changes what this person hears, and only them", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, TWO_AUDIO);
  // As it is, with the file's default (English) track
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(TWO_AUDIO), `${v.label} plays the file`);
  }

  await showControls(a.page);
  await a.page.getByRole("button", { name: "Audio", exact: true }).click();
  const tracks = a.page.getByRole("menu", { name: "Audio tracks" });
  await expect(tracks.getByRole("menuitemradio")).toHaveCount(2);
  await expect(
    tracks.getByRole("menuitemradio", { name: /English/ }),
  ).toBeChecked();
  await tracks.getByRole("menuitemradio", { name: /Japanese/ }).click();
  await expect(
    tracks.getByRole("menuitemradio", { name: /Japanese/ }),
  ).toBeChecked();
  await expectPitch(a.page, 1000, "A hears the Japanese track");
  await expectMedia(b.page, playing(TWO_AUDIO), "nothing changed for B");
  await expectInSync([a, b]);
});

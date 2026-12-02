import { expect, type Page } from "@playwright/test";
import {
  createRoom,
  expectMedia,
  focusPlayer,
  LONG,
  playing,
  playUrl,
  showControls,
  test,
  type Viewer,
} from "./helpers.ts";

// Voice/video call with Chromium's fake mic and camera (--use-fake-device-for-media-stream).
// Every RTCPeerConnection is recorded so the tests can check connection states and real RTP stats.

declare global {
  interface Window {
    __pcs: RTCPeerConnection[];
  }
}

function recordPeerConnections() {
  window.__pcs = [];
  const Orig = window.RTCPeerConnection;
  const Wrapped = function (
    ...args: ConstructorParameters<typeof RTCPeerConnection>
  ) {
    const pc = new Orig(...args);
    window.__pcs.push(pc);
    return pc;
  } as unknown as typeof RTCPeerConnection;
  Wrapped.prototype = Orig.prototype;
  Object.setPrototypeOf(Wrapped, Orig);
  window.RTCPeerConnection = Wrapped;
}

const joinPage = (
  join: (r: string, l: string, o?: object) => Promise<Viewer>,
  room: string,
  label: string,
) => join(room, label, { initScript: recordPeerConnections });

async function openCallPanel(page: Page) {
  await page
    .getByRole("button", { name: /^Voice call/ })
    .first()
    .click();
}

async function joinCall(v: Viewer, { cameraFirst = false } = {}) {
  await openCallPanel(v.page);
  if (cameraFirst) {
    await v.page.getByRole("button", { name: "Turn camera on" }).last().click();
    await expect(
      v.page.getByRole("button", { name: "Turn camera off" }).last(),
    ).toBeVisible();
  }
  await v.page.getByRole("button", { name: "Join voice call" }).click();
  await expect(
    v.page.getByRole("button", { name: "Leave call" }),
  ).toBeVisible();
  await openCallPanel(v.page); // toggles it closed
  await expect(v.page.getByRole("button", { name: "Leave call" })).toBeHidden();
}

/** The desktop top-bar camera button. */
async function cameraButton(v: Viewer) {
  await v.page
    .locator(
      'header button[aria-label="Turn camera on"], header button[aria-label="Turn camera off"]',
    )
    .click();
}

/** The V shortcut (only in a call). */
async function cameraKey(v: Viewer) {
  await focusPlayer(v.page);
  await v.page.keyboard.press("v");
}

/** Open peer connections: state + inbound audio packets. */
function peers(page: Page) {
  return page.evaluate(async () => {
    const out = [];
    for (const pc of window.__pcs.filter(
      (p) => p.connectionState !== "closed",
    )) {
      let audioPackets = 0;
      (await pc.getStats()).forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "audio") {
          audioPackets += s.packetsReceived ?? 0;
        }
      });
      out.push({ state: pc.connectionState, audioPackets });
    }
    return out;
  });
}

/** Remote camera <video>s whose frames are actually advancing (local previews use the fake device's label). */
function liveRemoteVideos(page: Page) {
  return page.evaluate(async () => {
    const videos = [...document.querySelectorAll("video")].filter(
      (v) =>
        v.srcObject instanceof MediaStream &&
        v.srcObject.getVideoTracks().length > 0 &&
        !/fake/i.test(v.srcObject.getVideoTracks()[0].label),
    );
    const before = videos.map(
      (v) => v.getVideoPlaybackQuality().totalVideoFrames,
    );
    await new Promise((r) => setTimeout(r, 500));
    return videos.filter(
      (v, i) =>
        v.videoWidth > 0 &&
        v.getVideoPlaybackQuality().totalVideoFrames > before[i],
    ).length;
  });
}

/** Every viewer is connected to every other one, receives audio, and sees `cams(v)` live remote cameras. */
async function expectCall(
  viewers: Viewer[],
  cams: (v: Viewer) => number,
  stage: string,
) {
  for (const v of viewers) {
    await expect
      .poll(
        async () => {
          const p = await peers(v.page);
          return p.length === viewers.length - 1 &&
            p.every((x) => x.state === "connected" && x.audioPackets > 0)
            ? "ok"
            : JSON.stringify(p);
        },
        {
          message: `${stage}: ${v.label} connected with audio`,
          timeout: 20_000,
        },
      )
      .toBe("ok");
    await expect
      .poll(() => liveRemoteVideos(v.page), {
        message: `${stage}: ${v.label} sees ${cams(v)} live remote camera(s)`,
        timeout: 20_000,
      })
      .toBe(cams(v));
  }
}

test.describe.configure({ timeout: 120_000 });

test("two people: camera on after joining (button and V), off and on again, mute shown to the other", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  await joinCall(a);
  await joinCall(b);
  await expectCall([a, b], () => 0, "joined, cameras off");

  await cameraButton(a);
  await expectCall([a, b], (v) => (v === b ? 1 : 0), "A camera via button");
  await cameraKey(b);
  await expectCall([a, b], () => 1, "B camera via V");
  await cameraButton(a);
  await expectCall([a, b], (v) => (v === a ? 1 : 0), "A camera off");
  await cameraButton(a);
  await expectCall([a, b], () => 1, "A camera on again");

  // A mutes: B sees it in the People panel
  await a.page.locator('header button[aria-label="Mute microphone"]').click();
  await expect(
    a.page.locator('header button[aria-label="Unmute microphone"]'),
  ).toBeVisible();
  await b.page.getByRole("tab", { name: /People/ }).click();
  await expect(b.page.getByLabel("In the voice call, muted")).toHaveCount(1);
  await a.page.locator('header button[aria-label="Unmute microphone"]').click();
  await expect(b.page.getByLabel("In the voice call, muted")).toHaveCount(0);
  await expect(
    b.page.getByLabel("In the voice call", { exact: true }),
  ).toHaveCount(2);
});

test("two people with cameras on before joining", async ({ join, baseURL }) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  await joinCall(a, { cameraFirst: true });
  await joinCall(b, { cameraFirst: true });
  await expectCall([a, b], () => 1, "both cameras before joining");
});

test("two people turning their cameras on at the same moment", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  await joinCall(a);
  await joinCall(b);
  await expectCall([a, b], () => 0, "joined");
  await Promise.all([cameraKey(a), cameraKey(b)]);
  await expectCall([a, b], () => 1, "simultaneous cameras");
});

test("three people: a third joins, turns the camera on, and someone reloads", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  await joinCall(a);
  await joinCall(b);
  await cameraKey(a);
  await cameraKey(b);
  await expectCall([a, b], () => 1, "A and B cameras");

  const c = await joinPage(join, room, "C");
  await joinCall(c);
  await expectCall(
    [a, b, c],
    (v) => (v === c ? 2 : 1),
    "C joined with the camera off",
  );
  await cameraKey(c);
  await expectCall([a, b, c], () => 2, "C camera on");

  // A reload rejoins the call (camera off)
  await b.page.reload();
  await expect(b.page.locator("#leftVideo")).toBeAttached();
  await expectCall([a, b, c], (v) => (v === b ? 2 : 1), "B reloaded");
  await cameraKey(b);
  await expectCall([a, b, c], () => 2, "B camera on after the reload");
});

/** How much inbound video (frames decoded) and audio (packets) this page got, over all its peer connections. */
function inbound(page: Page) {
  return page.evaluate(async () => {
    let videoFrames = 0;
    let audioPackets = 0;
    for (const pc of window.__pcs.filter(
      (p) => p.connectionState !== "closed",
    )) {
      (await pc.getStats()).forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "video") {
          videoFrames += s.framesDecoded ?? 0;
        } else if (s.type === "inbound-rtp" && s.kind === "audio") {
          audioPackets += s.packetsReceived ?? 0;
        }
      });
    }
    return { videoFrames, audioPackets };
  });
}

/** Inbound growth over `ms` */
async function inboundGrowth(page: Page, ms = 1500) {
  const before = await inbound(page);
  await page.waitForTimeout(ms);
  const after = await inbound(page);
  return {
    video: after.videoFrames - before.videoFrames,
    audio: after.audioPackets - before.audioPackets,
  };
}

/** Polls until this page gets no new video frames while audio keeps coming */
async function expectVideoStopped(v: Viewer, stage: string) {
  await expect
    .poll(
      async () => {
        const g = await inboundGrowth(v.page);
        return g.video === 0 && g.audio > 0 ? "ok" : JSON.stringify(g);
      },
      {
        message: `${stage}: ${v.label} gets audio but no video`,
        timeout: 20_000,
      },
    )
    .toBe("ok");
}

test("hidden or collapsed video tiles stop receiving camera video; voice and the others are unaffected", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  const c = await joinPage(join, room, "C");
  for (const v of [a, b, c]) {
    await joinCall(v);
  }
  await cameraKey(a);
  await cameraKey(c);
  await expectCall([a, b, c], (v) => (v === b ? 2 : 1), "A and C cameras");
  // The tile strip is there while something plays (nothing playing = the meeting grid)
  await playUrl(a.page, LONG);
  await expectMedia(b.page, playing(LONG), "B plays the video");

  // B hides the tiles: A and C stop sending B video, B still hears them, C still gets A's camera
  await b.page
    .getByRole("button", { name: "Hide video tiles on this device" })
    .click();
  await expectVideoStopped(b, "B hid the tiles");
  for (const v of [a, c]) {
    expect(await liveRemoteVideos(v.page)).toBe(1);
  }
  expect((await inboundGrowth(c.page)).video).toBeGreaterThan(0);

  // B shows them again (call panel switch): video resumes quickly
  await openCallPanel(b.page);
  await b.page.getByRole("switch", { name: /Show video tiles/ }).click();
  await openCallPanel(b.page);
  await expect
    .poll(() => liveRemoteVideos(b.page), {
      message: "B sees both cameras again",
      timeout: 10_000,
    })
    .toBe(2);

  // Collapsing the strip works the same way
  await b.page.getByRole("button", { name: "Collapse call video" }).click();
  await expectVideoStopped(b, "B collapsed the strip");
  // The pill fades out with the idle controls while the video plays
  await showControls(b.page);
  await b.page.getByRole("button", { name: "Show call video (2)" }).click();
  await expect
    .poll(() => liveRemoteVideos(b.page), {
      message: "B sees both cameras after expanding",
      timeout: 10_000,
    })
    .toBe(2);
  await expectCall([a, b, c], (v) => (v === b ? 2 : 1), "everyone again");
});

test("the video tile strip can be dragged into every corner with a quick drag", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  await joinCall(a, { cameraFirst: true });
  // The tile strip is there while something plays (nothing playing = the meeting grid)
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays the video");
  const strip = a.page.getByRole("region", { name: "Call video" });
  await expect(strip).toBeVisible();
  const player = (await strip.evaluate((el) => {
    const r = el.parentElement!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }))!;

  // Each drag is 3 big steps, so the pointer leaves the strip on the first move
  for (const [fx, fy] of [
    [1, 1],
    [1, 0],
    [0, 1],
    [0, 0],
  ]) {
    const s = (await strip.boundingBox())!;
    await a.page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
    await a.page.mouse.down();
    await a.page.mouse.move(
      player.x + player.width * (0.05 + 0.9 * fx),
      player.y + player.height * (0.05 + 0.9 * fy),
      { steps: 3 },
    );
    await a.page.mouse.up();
    await expect
      .poll(
        async () => {
          const b = (await strip.boundingBox())!;
          // Distance from the strip to the player's edges in the target corner
          const dx = fx
            ? player.x + player.width - (b.x + b.width)
            : b.x - player.x;
          const dy = fy
            ? player.y + player.height - (b.y + b.height)
            : b.y - player.y;
          // At the bottom the strip keeps clear of the control bar (~84 px)
          return dx < 40 && dy < (fy ? 110 : 40);
        },
        { message: `strip in corner ${fx},${fy}` },
      )
      .toBe(true);
  }
});

test("the collapsed video pill hides and shows with the player controls", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  await joinCall(a, { cameraFirst: true });
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays the video");

  const strip = a.page.getByRole("region", { name: "Call video" });
  await strip.hover();
  await a.page.getByRole("button", { name: "Collapse call video" }).click();
  const pill = a.page.getByRole("button", { name: /^Show call video/ });
  await expect(pill).toBeVisible();
  const opacity = () => strip.evaluate((el) => getComputedStyle(el).opacity);

  // The controls auto-hide while playing: the pill goes with them
  await expect.poll(opacity, { timeout: 15_000 }).toBe("0");
  await showControls(a.page);
  await expect.poll(opacity).toBe("1");
  await pill.click();
  await expect(
    a.page.getByRole("button", { name: "Collapse call video" }),
  ).toBeAttached();
});

/** The meeting grid: nothing playing, people in the call */
const meetingGrid = (v: Viewer) =>
  v.page.getByRole("region", { name: "Voice call" });

/** videoWidth of the live <video> in a meeting tile (0 while it shows the avatar) */
const gridVideoWidth = (v: Viewer, name: RegExp) =>
  meetingGrid(v)
    .getByRole("group", { name })
    .evaluate((el) => el.querySelector("video")?.videoWidth ?? 0);

test("meeting view: nothing playing turns the player into a grid of the call; a video brings the player and the tile strip back", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await joinPage(join, room, "A");
  const b = await joinPage(join, room, "B");
  // B hides the floating tile strip on this device: the grid still shows video, the strip later doesn't
  await b.page.evaluate(() =>
    localStorage.setItem("wp-call-tiles-hidden", "1"),
  );
  await b.page.reload();
  await expect(b.page.locator("#leftVideo")).toBeAttached();

  // Nobody in the call: the usual empty card
  await expect(a.page.getByText("Nothing playing")).toBeVisible();
  await expect(meetingGrid(a)).toHaveCount(0);

  // A joins: both see a one-tile grid; B (not in the call) gets "Join call"
  await joinCall(a);
  await expect(meetingGrid(a).getByRole("group")).toHaveCount(1);
  await expect(
    meetingGrid(a).getByRole("group", { name: /^You/ }),
  ).toBeVisible();
  await expect(meetingGrid(b).getByRole("group")).toHaveCount(1);

  // B joins from the grid (it opens the call panel)
  await meetingGrid(b).getByRole("button", { name: "Join call" }).click();
  await b.page.getByRole("button", { name: "Join voice call" }).click();
  await expect(
    b.page.getByRole("button", { name: "Leave call" }),
  ).toBeVisible();
  await openCallPanel(b.page); // toggles it closed
  for (const v of [a, b]) {
    await expect(meetingGrid(v).getByRole("group")).toHaveCount(2);
  }
  await expectCall([a, b], () => 0, "both in the grid, cameras off");
  // No floating strip while the grid is up
  await expect(a.page.getByRole("region", { name: "Call video" })).toHaveCount(
    0,
  );

  // A turns the camera on from the grid's bar: B's tile for A plays it (B hid the strip, the grid shows it anyway)
  await meetingGrid(a).getByRole("button", { name: "Turn camera on" }).click();
  await expectCall([a, b], (v) => (v === b ? 1 : 0), "A camera in the grid");
  await expect
    .poll(() => gridVideoWidth(b, /^(?!You,).*camera on/), {
      message: "B sees A's camera in the grid",
    })
    .toBeGreaterThan(0);
  await expect
    .poll(() => gridVideoWidth(a, /^You, camera on/))
    .toBeGreaterThan(0);

  // B hosts a video: the grid goes, the player and the tile strip are back as before
  await playUrl(b.page, LONG);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays the video`);
    await expect(meetingGrid(v)).toHaveCount(0);
  }
  await expect(
    a.page.getByRole("region", { name: "Call video" }),
  ).toBeVisible();
  // B's strip is hidden on that device: A stops sending B video, the voice goes on
  await expect(b.page.getByRole("region", { name: "Call video" })).toHaveCount(
    0,
  );
  await expectVideoStopped(b, "video playing, B's strip hidden");

  // Stop video: the grid is back, with A's camera for B again
  await a.page.getByRole("button", { name: "More options" }).click();
  await a.page.getByRole("menuitem", { name: "Stop video" }).click();
  for (const v of [a, b]) {
    await expect(meetingGrid(v).getByRole("group")).toHaveCount(2);
  }
  await expect
    .poll(() => gridVideoWidth(b, /^(?!You,).*camera on/), {
      message: "B sees A's camera in the grid again",
    })
    .toBeGreaterThan(0);
});

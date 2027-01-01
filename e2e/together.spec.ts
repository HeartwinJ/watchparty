import { expect, type Page } from "@playwright/test";
import {
  LONG,
  chatLog,
  createRoom,
  expectInSync,
  expectMedia,
  moreMenu,
  playUrl,
  playing,
  sendChat,
  shortcut,
  showControls,
  test,
  waitForRoom,
  type Viewer,
} from "./helpers.ts";

// Features that share the same video, panels and storage, used at the same time

async function joinCall({ page }: Viewer) {
  const panel = page.getByRole("button", { name: /^Voice call/ }).first();
  await panel.click();
  await page.getByRole("button", { name: "Join voice call" }).click();
  const leave = page.getByRole("button", { name: "Leave call" });
  await expect(leave).toBeVisible();
  // Closes the panel, not the call
  await panel.click();
  await expect(leave).toBeHidden();
}

/** Init script: keeps the call's connections, to count the voice that comes in */
function recordConnections() {
  const all: RTCPeerConnection[] = [];
  (window as any).__pcs = all;
  const Original = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Original {
    constructor(config?: RTCConfiguration) {
      super(config);
      all.push(this);
    }
  };
}

/** Voice keeps coming in */
async function expectVoice({ page, label }: Viewer, stage: string) {
  const packets = () =>
    page.evaluate(async () => {
      let n = 0;
      for (const pc of (window as any).__pcs as RTCPeerConnection[]) {
        (await pc.getStats()).forEach((s) => {
          if (s.type === "inbound-rtp" && s.kind === "audio") {
            n += s.packetsReceived ?? 0;
          }
        });
      }
      return n;
    });
  const before = await packets();
  await expect
    .poll(packets, {
      message: `${label} hears the call ${stage}`,
      timeout: 20_000,
    })
    .toBeGreaterThan(before + 20);
}

test("a call goes on while the video is in picture-in-picture, then in fullscreen with the chat open", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A", { initScript: recordConnections });
  const b = await join(room, "B", { initScript: recordConnections });
  await playUrl(a.page, LONG);
  for (const v of [a, b]) {
    await expectMedia(v.page, playing(LONG), `${v.label} plays`);
    await joinCall(v);
  }
  await expectVoice(a, "at first");

  await showControls(a.page);
  const opened = a.context.waitForEvent("page");
  await a.page.getByRole("button", { name: "Picture in picture" }).click();
  const pip = await opened;
  await expect(pip.locator("video")).toHaveCount(1);
  await expectVoice(a, "with picture-in-picture");
  await sendChat(b.page, "can you see it?");
  await expect(chatLog(a.page)).toContainText("can you see it?");
  const closed = pip.waitForEvent("close");
  await pip
    .getByRole("button", { name: "Back to tab" })
    .click()
    // The window can close before the click resolves
    .catch(() => {});
  await closed;
  await expectMedia(a.page, playing(LONG), "A plays in the page again");

  await shortcut(a.page, "f");
  await expect
    .poll(() => a.page.evaluate(() => Boolean(document.fullscreenElement)))
    .toBe(true);
  // The page knows it too
  await showControls(a.page);
  await expect(
    a.page.getByRole("button", { name: "Exit fullscreen" }),
  ).toBeVisible();
  await shortcut(a.page, "Shift+C");
  const panel = a.page.getByRole("region", { name: "Chat" });
  await panel.getByRole("textbox", { name: "Message" }).fill("in fullscreen");
  await a.page.keyboard.press("Enter");
  await expect(chatLog(b.page)).toContainText("in fullscreen");
  await expectVoice(a, "in fullscreen");
  await expectVoice(b, "to the end");
  await expectInSync([a, b]);
});

test("what someone set for themselves is still there after a reload, and only for them", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playUrl(a.page, LONG);
  await expectMedia(a.page, playing(LONG), "A plays");

  await a.page.getByRole("tab", { name: /People/ }).click();
  await a.page.getByRole("button", { name: "Change your name" }).click();
  await a.page.getByRole("textbox", { name: "Your name" }).fill("Renamed Rita");
  await a.page.keyboard.press("Enter");

  const sidebar = (page: Page) =>
    page.getByRole("separator", { name: "Resize sidebar" });
  const initial = (await sidebar(a.page).getAttribute("aria-valuenow"))!;
  await sidebar(a.page).press("ArrowLeft");
  await expect(sidebar(a.page)).not.toHaveAttribute("aria-valuenow", initial);
  const wide = (await sidebar(a.page).getAttribute("aria-valuenow"))!;

  await showControls(a.page);
  await a.page.getByRole("button", { name: "Subtitles", exact: true }).click();
  await a.page.getByRole("button", { name: "XL", exact: true }).click();
  await a.page.keyboard.press("Escape");
  await moreMenu(a.page, "Room settings");
  const sound = (page: Page) =>
    page.getByRole("switch", { name: "Message sound" });
  const before = await sound(a.page).isChecked();
  await sound(a.page).click({ force: true });
  await expect(sound(a.page)).toBeChecked({ checked: !before });
  await a.page.keyboard.press("Escape");

  await a.page.reload();
  await waitForRoom(a.page);
  await expectMedia(a.page, playing(LONG), "A plays again");
  await expect(sidebar(a.page)).toHaveAttribute("aria-valuenow", wide);
  await showControls(a.page);
  await a.page.getByRole("button", { name: "Subtitles", exact: true }).click();
  await expect(
    a.page.getByRole("button", { name: "XL", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await a.page.keyboard.press("Escape");
  await moreMenu(a.page, "Room settings");
  await expect(sound(a.page)).toBeChecked({ checked: !before });
  await a.page.keyboard.press("Escape");

  // B sees the new name, once, and keeps their own setup
  await b.page.getByRole("tab", { name: /People\s*2/ }).click();
  await expect(
    b.page
      .getByRole("tabpanel", { name: /People/ })
      .getByText("Renamed Rita", { exact: true }),
  ).toHaveCount(1);
  await expect(sidebar(b.page)).toHaveAttribute("aria-valuenow", initial);
});

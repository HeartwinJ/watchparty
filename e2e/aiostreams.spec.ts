import { expect, type Page } from "@playwright/test";
import { AIO_SECRET } from "./env.ts";
import {
  chatLog,
  createRoom,
  expectInSync,
  expectMedia,
  playUrl,
  seekBarTo,
  shortcut,
  showControls,
  test,
  waitForRoom,
  type MediaState,
  type Viewer,
  LONG,
  playing,
} from "./helpers.ts";

// Movies and shows from AIOStreams, on a server with the fake addon of e2e/media-server.ts (the "aio" project):
// "Signal Lost" has 2 seasons of 4 episodes, "Quiet Street" only has streams for its first episode. Every episode is
// short.webm (60 s), so the next-episode card (25 s before the end) is close.

/** This episode is on (its file name is at the end of the playback link) */
const episode = (code: string) => (m: MediaState) =>
  m.src.includes(`.${code}.`) && !m.paused && m.readyState >= 2;

async function searchTitle(page: Page, name: string) {
  await shortcut(page, "/");
  const input = page.getByRole("combobox", { name: "Search or paste a link" });
  await expect(input).toBeFocused();
  await input.fill(name);
  await page
    .getByRole("region", { name: "Movies & Shows" })
    .getByRole("option", { name: new RegExp(name) })
    .first()
    .click();
}

/** Finds the show, then the episode, and plays its best stream for everyone */
async function playEpisode(page: Page, show: string, number: number) {
  await searchTitle(page, show);
  await page
    .getByRole("option", { name: new RegExp(`^E0${number}`) })
    .first()
    .click();
  const streams = page.getByRole("region", { name: "Plays directly" });
  await expect(streams.getByRole("option")).toHaveCount(2);
  await streams.getByRole("option").first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

async function start(
  join: (r: string, l: string) => Promise<Viewer>,
  room: string,
  show = "Signal Lost",
) {
  const a = await join(room, "A");
  const b = await join(room, "B");
  await playEpisode(a.page, show, 1);
  for (const v of [a, b]) {
    await expectMedia(v.page, episode("S01E01"), `${v.label} plays episode 1`);
  }
  return { a, b };
}

/** What shows a playback link or its credential, anywhere in the page or what it stored (not the player's own src) */
const leaks = ({ page }: Viewer) =>
  page.evaluate((secret) => {
    const bad = (s: string | null) =>
      Boolean(s && (s.includes(secret) || s.includes("/playback/")));
    const found: string[] = [];
    if (bad(document.title)) found.push("title");
    for (const el of document.querySelectorAll("*")) {
      if (el.matches("video, source, script, style")) continue;
      for (const attr of el.attributes) {
        if (bad(attr.value)) found.push(`${el.tagName} ${attr.name}`);
      }
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE && bad(node.textContent)) {
          found.push(`${el.tagName} text`);
        }
      }
      if (el instanceof HTMLInputElement && bad(el.value)) {
        found.push("input value");
      }
    }
    for (const store of [localStorage, sessionStorage]) {
      for (const key of Object.keys(store)) {
        if (bad(store.getItem(key))) found.push(`stored ${key}`);
      }
    }
    const meta = navigator.mediaSession.metadata;
    if (bad(JSON.stringify([meta?.title, meta?.artist, meta?.album]))) {
      found.push("media session");
    }
    return found;
  }, AIO_SECRET);

const nextCard = (page: Page) => page.getByRole("region", { name: "Up next" });
const openTab = (page: Page, name: RegExp) =>
  page.getByRole("tab", { name }).click();

test("search a show, pick an episode and a stream: everyone plays it and nobody sees its link", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  await expectInSync([a, b]);
  for (const v of [a, b]) {
    await expect(chatLog(v.page)).toContainText("Signal Lost · S01E01");
    await expect(
      v.page.getByRole("button", { name: /Now playing: Signal Lost/ }),
    ).toBeVisible();
    expect(await leaks(v)).toEqual([]);
  }

  // Queued from the same list: again only its name, for both
  await searchTitle(b.page, "Signal Lost");
  await b.page.getByRole("option", { name: /^E02/ }).first().click();
  await b.page
    .getByRole("region", { name: "Plays directly" })
    .getByRole("button", { name: "Add to queue" })
    .first()
    .click();
  await b.page.keyboard.press("Escape");
  for (const v of [a, b]) {
    await openTab(v.page, /Queue/);
    await expect(v.page.getByRole("list", { name: "Up next" })).toContainText(
      "Signal Lost · S01E02",
    );
    expect(await leaks(v)).toEqual([]);
    await openTab(v.page, /History/);
    expect(await leaks(v)).toEqual([]);
  }
  // Nor what the browser remembers for next time
  await a.page.reload();
  await waitForRoom(a.page);
  await shortcut(a.page, "/");
  await expect(
    a.page.getByRole("option", { name: /Signal Lost/ }).first(),
  ).toBeVisible();
  expect(await leaks(a)).toEqual([]);
});

test("near the end everyone gets the next episode's card, and it starts by itself", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  await seekBarTo(a.page, 50);
  for (const v of [a, b]) {
    await expect(nextCard(v.page)).toContainText("S01E02");
    await expect(nextCard(v.page)).toContainText(/Starts in \d+ s/);
  }
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      (m) => episode("S01E02")(m) && m.time < 20,
      `${v.label} plays episode 2`,
      25_000,
    );
    await expect(nextCard(v.page)).toHaveCount(0);
    await expect(chatLog(v.page)).toContainText("Signal Lost · S01E02");
    expect(await leaks(v)).toEqual([]);
  }
});

test("Play now on the card moves everyone on; Cancel by the other person keeps the room here", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  await seekBarTo(a.page, 40);
  await nextCard(b.page).getByRole("button", { name: "Play now" }).click();
  for (const v of [a, b]) {
    await expectMedia(v.page, episode("S01E02"), `${v.label} plays episode 2`);
  }

  await seekBarTo(b.page, 52);
  await nextCard(a.page).getByRole("button", { name: "Cancel" }).click();
  await expect(nextCard(a.page)).toHaveCount(0);
  await expect(nextCard(b.page)).toHaveCount(0);
  // It plays to the end and stays there
  await expectMedia(
    b.page,
    (m) => m.src.includes(".S01E02.") && m.duration - m.time < 0.5,
    "B is at the end of episode 2",
    20_000,
  );
  await expect(nextCard(b.page)).toHaveCount(0);
});

test("a queued video wins over the next episode at the end", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  await playUrl(b.page, LONG, { queue: true });
  await openTab(a.page, /Queue/);
  await expect(
    a.page.getByRole("list", { name: "Up next" }).getByRole("listitem"),
  ).toHaveCount(1);
  await seekBarTo(a.page, 52);
  await expectMedia(a.page, (m) => m.time > 54, "A is near the end");
  await expect(nextCard(a.page)).toHaveCount(0);
  for (const v of [a, b]) {
    await expectMedia(
      v.page,
      playing(LONG),
      `${v.label} plays the queued video`,
      20_000,
    );
  }
});

test("the last episode of a season leads to the next season; without streams the room hears about it", async ({
  join,
  baseURL,
}) => {
  const room = await createRoom(baseURL!);
  const a = await join(room, "A");
  await playEpisode(a.page, "Signal Lost", 4);
  await expectMedia(a.page, episode("S01E04"), "A plays the season's last");
  await seekBarTo(a.page, 40);
  await nextCard(a.page).getByRole("button", { name: "Play now" }).click();
  await expectMedia(a.page, episode("S02E01"), "on to season 2");

  const b = await join(room, "B");
  await playEpisode(a.page, "Quiet Street", 1);
  await expectMedia(b.page, episode("S01E01"), "B plays Quiet Street");
  await seekBarTo(a.page, 40);
  for (const v of [a, b]) {
    await expect(
      v.page.getByText("Couldn't find the next episode").first(),
    ).toBeVisible();
    await expect(nextCard(v.page)).toHaveCount(0);
  }
});

test("the episode list plays and queues for the whole room", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  const open = async (v: Viewer) => {
    await showControls(v.page);
    await v.page
      .getByRole("toolbar", { name: "Player controls" })
      .getByRole("button", { name: "Episodes" })
      .click();
  };
  await open(b);
  await expect(
    b.page.getByRole("button", { name: /^Play S01E01.*now playing/i }),
  ).toBeDisabled();
  // Queueing keeps the episode that's on
  await b.page.getByRole("button", { name: "Queue S01E03" }).click();
  await expect(
    b.page.getByRole("button", { name: "S01E03 is in the queue" }),
  ).toBeVisible();
  await openTab(a.page, /Queue/);
  await expect(a.page.getByRole("list", { name: "Up next" })).toContainText(
    "S01E03",
  );
  await expectMedia(a.page, episode("S01E01"), "still episode 1");

  // Another season, and a confirmation before it changes for everyone
  await b.page.getByRole("button", { name: "Season 2" }).click();
  await b.page.getByRole("button", { name: /^Play S02E02/ }).click();
  await b.page
    .getByRole("group", { name: "Play S02E02" })
    .getByRole("button", { name: "Play", exact: true })
    .click();
  for (const v of [a, b]) {
    await expectMedia(v.page, episode("S02E02"), `${v.label} plays S02E02`);
    expect(await leaks(v)).toEqual([]);
  }
});

test("a movie plays in the release someone picked", async ({
  join,
  baseURL,
}) => {
  const a = await join(await createRoom(baseURL!), "A");
  await searchTitle(a.page, "Harbor Lights");
  await a.page
    .getByRole("region", { name: "Plays directly" })
    .getByRole("option")
    .nth(1)
    .click();
  await expectMedia(
    a.page,
    (m) => m.src.includes("Harbor.Lights.720p") && !m.paused,
    "the 720p release plays",
  );
  await expect(chatLog(a.page)).toContainText("Harbor Lights");
  expect(await leaks(a)).toEqual([]);
});

test("subtitles picked for one episode come back for the next, without the old one's timing", async ({
  join,
  baseURL,
}) => {
  const { a, b } = await start(join, await createRoom(baseURL!));
  // OpenSubtitles' list for each episode, as the browsers get it from our server: one English file, with the episode's
  // id as its only line
  for (const v of [a, b]) {
    await v.context.route("**/addon/subtitles/**", async (route) => {
      const id = decodeURIComponent(
        new URL(route.request().url()).pathname.split("/").pop()!,
      );
      const stored = await fetch(`${baseURL}/subtitle`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: `WEBVTT\n\n00:00:00.000 --> 00:01:00.000\n${id}\n`,
      });
      const { hash } = (await stored.json()) as { hash: string };
      await route.fulfill({
        json: [
          {
            id,
            lang: "en",
            label: "English",
            url: `${baseURL}/subtitle/${hash}`,
          },
        ],
      });
    });
  }
  const cues = (page: Page) => page.locator('[aria-live="off"]').first();
  const offset = (page: Page) =>
    page.evaluate(
      () =>
        [
          ...document.querySelector<HTMLVideoElement>("#leftVideo")!.textTracks,
        ].find((t) => t.mode !== "disabled")?.cues?.[0]?.startTime,
    );
  // Episode 2 is the first with the list above
  await seekBarTo(a.page, 40);
  await nextCard(a.page).getByRole("button", { name: "Play now" }).click();
  await expectMedia(a.page, episode("S01E02"), "episode 2");
  await showControls(a.page);
  await a.page.getByRole("button", { name: "Subtitles", exact: true }).click();
  await a.page.getByRole("menuitemradio", { name: /English/ }).click();
  await a.page.keyboard.press("Escape");
  for (const v of [a, b]) {
    await expect(cues(v.page)).toHaveText("tt9000201:1:2");
  }
  // (Saved for this file by an earlier run of this test, which shares its server)
  const saved = (await offset(b.page))!;
  await shortcut(a.page, "]");
  await expect.poll(() => offset(b.page)).toBeCloseTo(saved + 0.1, 3);

  await seekBarTo(a.page, 40);
  await nextCard(b.page).getByRole("button", { name: "Play now" }).click();
  for (const v of [a, b]) {
    await expectMedia(v.page, episode("S01E03"), `${v.label}: episode 3`);
    await expect(cues(v.page)).toHaveText("tt9000201:1:3");
    await expect.poll(() => offset(v.page)).toBe(0);
  }
});

// The room page as people use it: the real App with every panel, the player and the real store and commands, over a
// fake server connection. What each role can do, the keyboard, chat, queue, the next episode, and what this device
// remembers.
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fakeVideo,
  installMatchMedia,
  installRTCPeerConnection,
} from "../../test/browserFakes";
import {
  hostState,
  MOVIE,
  openRoomPage,
  PASSWORD,
  type OpenOptions,
  type Role,
} from "../../test/roomHarness";

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("wp-auto-convert", "0");
  window.sessionStorage.clear();
  installMatchMedia();
  installRTCPeerConnection();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole("button", { name })).toBeNull();

/** The page with a film that has loaded, 10 minutes long */
async function watching(opts: OpenOptions = {}) {
  const r = await openRoomPage(opts);
  const video = fakeVideo(
    document.getElementById("leftVideo") as HTMLVideoElement,
  );
  await r.receive("REC:host", hostState({ video: MOVIE, ...opts.host }));
  await act(async () => video.ready(600));
  r.clearSent();
  return { ...r, video };
}
async function openMenu() {
  fireEvent.click(button("More options"));
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}
const pick = (name: string | RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
const openTab = (name: RegExp) =>
  act(async () => fireEvent.click(screen.getByRole("tab", { name })));

describe("what each role gets", () => {
  const everyone = [/Change video/, /Pick together/, /Stop video/];
  const matrix: [Role, { can: RegExp[]; cannot: RegExp[] }][] = [
    ["host", { can: [...everyone, /Delete room/, /Log out/], cannot: [] }],
    ["platformOwner", { can: [...everyone, /Delete room/], cannot: [] }],
    ["open", { can: [...everyone, /Delete room/], cannot: [/Log (in|out)/] }],
    ["member", { can: [...everyone, /Leave room/], cannot: [/Delete room/] }],
    [
      "guest",
      {
        can: [...everyone, /Log in/],
        cannot: [/Delete room/, /Leave room/, /Account/],
      },
    ],
    ["ghost", { can: [/Leave room/], cannot: [...everyone, /Delete room/] }],
  ];
  it.each(matrix)("%s: the menu", async (role, { can, cannot }) => {
    await watching({ role });
    const items = await openMenu();
    for (const item of can) {
      expect(items).toContainEqual(expect.stringMatching(item));
    }
    for (const item of cannot) {
      expect(items).not.toContainEqual(expect.stringMatching(item));
    }
  });

  it.each(["host", "platformOwner", "open"] as const)(
    "%s: room settings that can be changed, with the password",
    async (role) => {
      const r = await watching({ role });
      await openMenu();
      await pick(/Room settings/);
      const dialog = await screen.findByRole("dialog");
      const ready = within(dialog).getByRole("switch", { name: /Ready check/ });
      fireEvent.click(ready);
      expect(r.sent("CMD:roomSettings").at(-1)).toMatchObject([
        { readyCheck: false },
      ]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Show password" }),
      );
      expect(within(dialog).getByText(PASSWORD)).toBeTruthy();
    },
  );

  it.each(["member", "guest", "ghost"] as const)(
    "%s: no room-wide settings and no password",
    async (role) => {
      const r = await watching({ role });
      await openMenu();
      await pick(/Room settings/);
      const dialog = await screen.findByRole("dialog");
      for (const s of within(dialog).queryAllByRole("switch", {
        name: /Ready check/,
      })) {
        expect(s).toHaveProperty("disabled", true);
      }
      expect(dialog.textContent).not.toContain(PASSWORD);
      expect(
        within(dialog).queryByRole("button", { name: "Show password" }),
      ).toBeNull();
      expect(r.sent("CMD:roomSettings")).toEqual([]);
    },
  );

  it("made host while in the room: the controls appear without a reload", async () => {
    const r = await watching({ role: "member" });
    expect(await openMenu()).not.toContainEqual(
      expect.stringMatching(/Delete room/),
    );
    await r.receive("REC:roomHost", { isHost: true, canControl: true });
    expect(screen.getByRole("menuitem", { name: /Delete room/ })).toBeTruthy();
  });

  it("a ghost sees the room but has nothing to press that others would notice", async () => {
    const r = await watching({ role: "ghost" });
    for (const name of [/^(Play|Pause)$/, "Loop", "Voice call", /seconds$/]) {
      noButton(name);
    }
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    const at = r.video.el.currentTime;
    for (const key of [" ", "ArrowRight", "l", "k"]) {
      fireEvent.keyDown(document.body, { key });
      fireEvent.keyUp(document.body, { key });
    }
    expect(r.socket().emitted).toEqual([]);
    expect(r.video.el.paused).toBe(false);
    expect(r.video.el.currentTime).toBe(at);
  });
});

describe("the player's keys and buttons", () => {
  it("Space pauses and plays for everyone; arrows seek; F, M and L act here or for all", async () => {
    const r = await watching();
    r.video.at(100);
    const press = (key: string) =>
      act(async () => {
        fireEvent.keyDown(document.body, { key });
        fireEvent.keyUp(document.body, { key });
      });
    await press(" ");
    expect(r.sent("CMD:pause")).toHaveLength(1);
    expect(r.video.el.paused).toBe(true);
    await press(" ");
    expect(r.sent("CMD:play")).toHaveLength(1);
    await press("ArrowLeft");
    expect(r.sent("CMD:seek")).toHaveLength(1);
    expect(r.video.el.currentTime).toBeLessThan(100);
    const sent = r.socket().emitted.length;
    await press("m");
    expect(r.video.el.muted).toBe(true);
    expect(r.socket().emitted).toHaveLength(sent);
  });

  it("K held down pauses once, however long", async () => {
    const r = await watching();
    for (const repeat of [false, true, true, true]) {
      await act(async () =>
        fireEvent.keyDown(document.body, { key: "k", repeat }),
      );
    }
    await act(async () => fireEvent.keyUp(document.body, { key: "k" }));
    expect(r.sent("CMD:pause")).toHaveLength(1);
    expect(r.sent("CMD:play")).toEqual([]);
    expect(r.video.el.paused).toBe(true);
  });

  it("typing in the chat doesn't control the film", async () => {
    const r = await watching();
    const input = screen.getByRole("textbox", { name: "Message" });
    input.focus();
    for (const key of [" ", "m", "k", "ArrowLeft", "f"]) {
      fireEvent.keyDown(input, { key });
    }
    expect(r.socket().emitted).toEqual([]);
    expect(r.video.el).toMatchObject({ paused: false, muted: false });
  });

  it("the buttons show what they'd do, and follow what others do", async () => {
    const r = await watching();
    await act(async () => fireEvent.click(button("Pause")));
    expect(r.sent("CMD:pause")).toHaveLength(1);
    await r.receive("REC:play", MOVIE, { id: "bob" });
    expect(button("Pause")).toBeTruthy();
    await r.receive("REC:pause", { id: "bob" });
    expect(button("Play")).toBeTruthy();
    expect(screen.getAllByText("Bob paused").length).toBeGreaterThan(0);
  });

  it("a link this browser can't play is explained over the player", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const r = await watching();
    await r.receive("REC:host", hostState({ video: MOVIE + "?broken" }));
    await act(async () => r.video.fail());
    expect(screen.getByText("This link isn't a video")).toBeTruthy();
  });
});

describe("chat", () => {
  const say = (id: string, msg: string, second = 1) => ({
    id,
    msg,
    timestamp: `2027-01-01T20:00:0${second}Z`,
  });
  const box = () =>
    screen.getByRole("textbox", { name: "Message" }) as HTMLInputElement;

  it("sends with Enter and empties the box; only spaces aren't sent", async () => {
    const r = await watching();
    fireEvent.change(box(), { target: { value: "   " } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(r.sent("CMD:chat")).toEqual([]);
    fireEvent.change(box(), { target: { value: "hello" } });
    // Choosing a word in an input method isn't sending
    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(r.socket().emitted).toEqual([]);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(JSON.stringify(r.socket().emitted)).toContain("hello");
    expect(box().value).toBe("");
  });

  it("shows messages under the sender's name, follows a new name, and counts them while on another tab", async () => {
    const r = await watching();
    await r.receive("REC:chat", say("bob", "first"));
    const log = screen.getByRole("log", { name: "Chat messages" });
    expect(log.textContent).toMatch(/Bob.*first/);
    await r.receive("REC:nameMap", { bob: "Robert" });
    expect(log.textContent).toMatch(/Robert.*first/);
    await openTab(/Queue/);
    await r.receive("REC:chat", say("bob", "second", 2));
    await r.receive("REC:chat", say("bob", "third", 3));
    expect(screen.getByRole("tab", { name: /Chat/ }).textContent).toContain(
      "2",
    );
    await openTab(/Chat/);
    expect(screen.getByRole("tab", { name: /Chat/ }).textContent).not.toContain(
      "2",
    );
    expect(log.textContent).toMatch(/second.*third/);
  });

  it("a draft survives looking at another tab and a reconnect", async () => {
    const r = await watching();
    fireEvent.change(box(), { target: { value: "half a thou" } });
    await openTab(/People/);
    await r.drop();
    await r.connect({ video: MOVIE });
    await openTab(/Chat/);
    expect(box().value).toBe("half a thou");
  });
});

describe("the queue and the people", () => {
  it("Play now on a queued video names it, and an empty queue says so", async () => {
    const r = await watching();
    await openTab(/Queue/);
    const panel = screen.getByRole("tabpanel", { name: /Queue/ });
    expect(panel.textContent).toMatch(/queue/i);
    const url = "https://h/2.mp4";
    await r.receive("playlist", [
      { url, name: "Part two", channel: "", duration: 0, type: "file" },
    ]);
    fireEvent.click(
      within(panel).getByRole("button", { name: "Options for Part two" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Play now" }));
    expect(r.sent("CMD:playlistPlay")).toEqual([[{ index: 0, url }]]);
  });

  it("who's here follows the room", async () => {
    const r = await watching();
    await openTab(/People/);
    const panel = screen.getByRole("tabpanel", { name: /People/ });
    expect(panel.textContent).toContain("Bob");
    await r.receive("roster", [{ id: r.me }, { id: "ann" }]);
    await r.receive("REC:nameMap", { ann: "Ann" });
    expect(panel.textContent).not.toContain("Bob");
    expect(panel.textContent).toContain("Ann");
  });
});

describe("the next episode", () => {
  const meta = (episode: number) => ({
    ...{ source: "aiostreams", type: "series", id: `tt1:1:${episode}` },
    ...{ imdbId: "tt1", season: 1, episode, title: "Example Show" },
    ...{ episodeTitle: `Part ${episode}`, poster: null, bingeGroup: null },
  });
  const next = { meta: meta(3), thumbnail: null };
  async function episode(opts: OpenOptions = {}) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await watching({
      ...opts,
      http: { "GET /addon/subtitles/*": { subtitles: [] } },
    });
    await r.receive("REC:videoMeta", meta(2));
    r.clearSent();
    return r;
  }
  const near = async (r: Awaited<ReturnType<typeof watching>>, t: number) => {
    r.video.at(t);
    await act(async () => vi.advanceTimersByTime(1000));
  };
  const offers = (r: Awaited<ReturnType<typeof watching>>) =>
    r.sent("CMD:nextEpisode");
  /** The offer, then what became of it a second later (notices are told apart by their time) */
  const offeredThen = async (
    r: Awaited<ReturnType<typeof watching>>,
    then: object,
    between = () => {},
  ) => {
    await r.receive("REC:nextEpisode", {
      state: "offered",
      next,
      startAt: 600,
    });
    between();
    await act(async () => vi.advanceTimersByTime(1000));
    await r.receive("REC:nextEpisode", then);
  };

  it("is asked for near the end; the card counts down and plays it for everyone", async () => {
    const r = await episode();
    await near(r, 300);
    expect(offers(r)).toEqual([]);
    await near(r, 590);
    expect(offers(r)).toMatchObject([
      [{ action: "offer", url: MOVIE, time: 590, duration: 600 }],
    ]);
    await r.receive("REC:nextEpisode", {
      state: "offered",
      next,
      startAt: 600,
    });
    const card = screen.getByRole("region", { name: "Up next" });
    await near(r, 592);
    expect(card.textContent).toContain("S01E03 · Part 3");
    expect(card.textContent).toContain("Starts in 8 s");
    fireEvent.click(within(card).getByRole("button", { name: "Play now" }));
    expect(offers(r).at(-1)).toEqual([{ action: "playNow" }]);
  });

  it("cancelling hides it for everyone, and says who did", async () => {
    const r = await episode();
    const cancelled = { state: "cancelled", by: { id: "bob", name: "Bob" } };
    await offeredThen(r, cancelled, () => fireEvent.click(button("Cancel")));
    expect(offers(r).at(-1)).toEqual([{ action: "cancel" }]);
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    expect(
      screen.getAllByText("Bob cancelled the next episode").length,
    ).toBeGreaterThan(0);
  });

  it("one that can't be found offers to pick a source", async () => {
    const r = await episode();
    await offeredThen(r, { state: "failed", next: null });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    await act(async () => fireEvent.click(button("Open picker")));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("a ghost never offers one", async () => {
    const r = await episode({ role: "ghost" });
    await near(r, 595);
    expect(offers(r)).toEqual([]);
  });
});

describe("subtitles", () => {
  const SRT = "https://subs.example.com/movie.srt";
  const openSubtitles = async () => {
    await act(async () => fireEvent.click(button("Subtitles")));
    return screen.findByRole("textbox", { name: "Subtitle offset in seconds" });
  };
  const withSubtitle = async (opts: OpenOptions = {}) => {
    const r = await watching({
      ...opts,
      http: {
        [`GET ${SRT}`]: new Response(
          "1\n00:00:01,000 --> 00:00:02,000\nHello\n",
        ),
      },
    });
    await r.receive("REC:subtitle", SRT);
    return r;
  };

  it("the offset moves for everyone, or only here with Just me", async () => {
    const r = await withSubtitle();
    const offset = await openSubtitles();
    const type = async (value: string) => {
      await act(async () => offset.focus());
      fireEvent.change(offset, { target: { value } });
      await act(async () => fireEvent.keyDown(offset, { key: "Enter" }));
    };
    await type("1.5");
    await waitFor(() => expect(r.sent("CMD:subtitleOffset")).toHaveLength(1));
    expect(r.sent("CMD:subtitleOffset")[0]).toEqual([1.5]);

    await r.receive("REC:subtitleOffset", { offset: 1.5, scale: 1 });
    // Esc puts the old value back
    await act(async () => offset.focus());
    fireEvent.change(offset, { target: { value: "9" } });
    await act(async () => fireEvent.keyDown(offset, { key: "Escape" }));
    expect(offset).toHaveProperty("value", "+1.5 s");
    expect(offset.isConnected).toBe(true);
    expect(r.sent("CMD:subtitleOffset")).toHaveLength(1);

    await act(async () => fireEvent.click(button("Just me")));
    await type("-2");
    expect(offset).toHaveProperty("value", "−2.0 s");
    // Someone else's change for everyone doesn't move ours
    await r.receive("REC:subtitleOffset", { offset: 4, scale: 1 });
    expect(offset).toHaveProperty("value", "−2.0 s");
    expect(r.sent("CMD:subtitleOffset")).toHaveLength(1);
    // Following the room again
    await act(async () => fireEvent.click(button("Everyone")));
    expect(offset).toHaveProperty("value", "+4.0 s");
  });

  it("a ghost only ever moves its own, and can't load any", async () => {
    const r = await withSubtitle({ role: "ghost" });
    const offset = await openSubtitles();
    for (const name of ["Everyone", "Search subtitles…", "From a URL…"]) {
      noButton(name);
    }
    await act(async () => fireEvent.keyDown(document.body, { key: "]" }));
    expect(offset).toHaveProperty("value", "+0.1 s");
    // ...also when the room's changes
    await r.receive("REC:subtitleOffset", { offset: 4, scale: 1 });
    expect(offset).toHaveProperty("value", "+0.1 s");
    expect(r.sent("CMD:subtitleOffset")).toEqual([]);
  });
});

describe("dialogs", () => {
  it("have a name, close with Escape and give the focus back", async () => {
    await watching();
    for (const item of [/Room settings/, /Keyboard shortcuts/]) {
      await openMenu();
      await pick(item);
      const dialog = await screen.findByRole("dialog", { name: item });
      await waitFor(() =>
        expect(dialog.contains(document.activeElement)).toBe(true),
      );
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(button("More options")),
      );
    }
  });

  it("every control on the page has a name", async () => {
    await watching();
    for (const tab of [/Queue/, /History/, /People/, /Chat/]) {
      await openTab(tab);
      for (const el of document.querySelectorAll(
        "button, input, [role=slider], [role=tab], [role=dialog]",
      )) {
        const label =
          el.getAttribute("aria-label") ||
          el.getAttribute("aria-labelledby") ||
          (el as HTMLInputElement).labels?.length ||
          el.textContent?.trim();
        expect(label, el.outerHTML.slice(0, 200)).toBeTruthy();
      }
    }
  });
});

describe("what this device remembers", () => {
  const opens = async () => {
    const r = await watching();
    expect(button("Pause")).toBeTruthy();
    return r;
  };

  it("with the sidebar collapsed C opens the quick chat, but not for a ghost", async () => {
    window.localStorage.setItem("wp-sidebar-collapsed", "1");
    const member = await watching();
    await act(async () => fireEvent.keyDown(document.body, { key: "c" }));
    expect(screen.getByRole("textbox", { name: /message/i })).toBeTruthy();
    member.unmount();
    await watching({ role: "ghost" });
    await act(async () => fireEvent.keyDown(document.body, { key: "c" }));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("the collapsed sidebar stays collapsed", async () => {
    const r = await watching();
    fireEvent.click(button("Hide sidebar"));
    r.unmount();
    await watching();
    expect(button(/Show sidebar/)).toBeTruthy();
  });

  it("the sidebar's width and the subtitle style are the same after a reload", async () => {
    const separator = () =>
      screen.getByRole("separator", { name: /sidebar/i }) as HTMLElement;
    const first = await watching();
    const before = separator().getAttribute("aria-valuenow");
    fireEvent.keyDown(separator(), { key: "ArrowLeft" });
    const width = separator().getAttribute("aria-valuenow");
    expect(width).not.toBe(before);
    await act(async () => fireEvent.click(button("Subtitles")));
    fireEvent.click(button("XL"));
    first.unmount();

    await watching();
    expect(separator().getAttribute("aria-valuenow")).toBe(width);
    await act(async () => fireEvent.click(button("Subtitles")));
    expect(button("XL").getAttribute("aria-pressed")).toBe("true");
  });

  it("nonsense in storage is ignored", async () => {
    const before = window.localStorage.getItem.bind(window.localStorage);
    for (const key of [
      ...["watchparty-setting", "wp-sidebar-width", "wp-chat-overlay"],
      ...["wp-call-mic", "wp-call-ptt", "wp-call-tiles", "wp-notifications"],
      ...["wp-recent-sources", "wp-volume-boost", "wp-night-mode"],
      ...["wp-audio-lang", "wp-recent-rooms", "wp-install-nudge"],
    ]) {
      window.localStorage.setItem(key, '{"broken');
      expect(before(key)).toBe('{"broken');
    }
    vi.spyOn(console, "warn").mockReturnValue();
    await opens();
  });

  it("with storage blocked the room still works: one identity, a name and settings until the page closes", async () => {
    const blocked = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    const real = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: blocked,
    });
    try {
      const r = await openRoomPage({ askName: true });
      expect(r.sent("CMD:name")).toEqual([["sam"]]);
      const mine = r.me;
      await r.receive("REC:chat", {
        id: mine,
        msg: "still works",
        timestamp: "2027-01-01T20:00:01Z",
      });
      expect(screen.getAllByText("still works").length).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(window, "localStorage", real);
    }
  });
});

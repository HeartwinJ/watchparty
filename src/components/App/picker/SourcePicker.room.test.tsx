// The source picker on the real room page with real requests (to fake addons): finding something and playing or
// queueing it, what shows while things load, fail or find nothing, and that no playback URL ever shows.
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAddonsConfigured } from "../../../api/addons";
import {
  fakeVideo,
  installMatchMedia,
  installRTCPeerConnection,
} from "../../../test/browserFakes";
import { offline, status, type Handler } from "../../../test/fakeHttp";
import { hostState, openRoomPage, type Role } from "../../../test/roomHarness";
import { movie, show, showMeta, stream, streamList } from "./fixtures";
import { clearPickerCache } from "./useLoad";

const found = { movies: [movie], series: [show], anime: [] };
const ADDONS: Record<string, Handler> = {
  "GET /addon/status": { streams: true },
  "GET /addon/search": found,
  "GET /addon/meta/series/*": { ...showMeta },
  "GET /addon/meta/movie/*": {
    ...{ ...showMeta, id: movie.id, type: "movie", name: movie.name },
    seasons: [],
  },
  "GET /addon/streams/*": { ...streamList },
  "GET /addon/subtitles/*": [],
  "GET /youtube": [],
  "GET https://aio.example.com/*": () => status(404),
};

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem("wp-auto-convert", "0");
  clearPickerCache();
  resetAddonsConfigured();
  installMatchMedia();
  installRTCPeerConnection();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function picker(
  opts: { role?: Role; http?: Record<string, Handler>; open?: RegExp } = {},
) {
  const r = await openRoomPage({
    role: opts.role,
    http: { ...ADDONS, ...opts.http },
  });
  fakeVideo(document.getElementById("leftVideo") as HTMLVideoElement);
  r.clearSent();
  if (opts.open) {
    fireEvent.click(screen.getByRole("tab", { name: /Queue/ }));
    fireEvent.click(await screen.findByRole("button", { name: opts.open }));
  } else {
    await act(async () => void fireEvent.keyDown(document.body, { key: "/" }));
  }
  const dialog = await screen.findByRole("dialog");
  const input = within(dialog).getByRole("combobox");
  return {
    ...r,
    dialog: within(dialog),
    input,
    search: (q: string) => fireEvent.change(input, { target: { value: q } }),
  };
}

const noUrls = () =>
  expect(document.documentElement.outerHTML).not.toContain("aio.example.com");

describe("playing something", () => {
  it.each(["host", "guest"] as const)(
    "%s: a film from search to playing, by name only",
    async (role) => {
      const r = await picker({ role });
      r.search("example");
      fireEvent.click(await r.dialog.findByText("Example Movie"));
      await r.dialog.findByText("Direct.One.mp4");
      noUrls();
      fireEvent.keyDown(r.input, { key: "Enter" });
      const [[url]] = r.sent("CMD:host") as [[string]];
      expect(url).toMatch(/^https:\/\/aio\.example\.com\/.*fake-1.*#.*Example/);
      expect(r.sent("CMD:videoMeta")).toMatchObject([
        [{ meta: { id: movie.id, title: "Example Movie", type: "movie" } }],
      ]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      // What everyone then sees is the name
      await r.receive("REC:host", hostState({ video: url }));
      await r.receive("REC:videoMeta", {
        ...{ source: "aiostreams", type: "movie", id: movie.id },
        ...{ imdbId: movie.id, season: null, episode: null },
        ...{ title: "Example Movie", episodeTitle: null, poster: null },
      });
      const playing = screen.getByRole("button", { name: /Now playing/ });
      expect(playing.getAttribute("aria-label")).toContain("Example Movie");
      // The <video> needs the link; nothing else has it, not even a tooltip
      document.getElementById("leftVideo")!.removeAttribute("src");
      noUrls();
    },
  );

  it("an episode, with Shift+Enter, goes to the queue instead", async () => {
    const r = await picker();
    r.search("example");
    fireEvent.click(await r.dialog.findByText("Example Show"));
    fireEvent.click(await r.dialog.findByText(/Second/));
    await r.dialog.findByText("Direct.One.mp4");
    fireEvent.keyDown(r.input, { key: "Enter", shiftKey: true });
    expect(r.sent("CMD:host")).toEqual([]);
    const sent = JSON.stringify(r.socket().emitted);
    expect(sent).toContain("CMD:playlistAdd");
    expect(sent).toContain('"id":"tt0000002:1:2"');
  });

  it.each(["Enter", "a click"])(
    "opened from the queue, %s on a stream queues it and the film plays on",
    async (how) => {
      const r = await picker({ open: /Add to queue/ });
      r.search("example");
      fireEvent.click(await r.dialog.findByText("Example Movie"));
      const row = await r.dialog.findByText("Direct.One.mp4");
      if (how === "Enter") {
        fireEvent.keyDown(r.input, { key: "Enter" });
      } else {
        fireEvent.click(row);
      }
      expect(r.sent("CMD:host")).toEqual([]);
      expect(r.sent("CMD:playlistAdd")).toMatchObject([
        [{ meta: { id: movie.id } }],
      ]);
    },
  );

  it("Enter that finishes a word in an input method doesn't pick anything", async () => {
    const r = await picker();
    r.search("https://media.example.com/holiday.mp4");
    fireEvent.keyDown(r.input, { key: "Enter", isComposing: true });
    expect(r.sent("CMD:host")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(r.input, { key: "Enter" });
    expect(r.sent("CMD:host")).toHaveLength(1);
  });

  it("a pasted link plays at once", async () => {
    const r = await picker();
    r.search("https://media.example.com/holiday.mp4");
    fireEvent.keyDown(r.input, { key: "Enter" });
    expect(r.sent("CMD:host")).toEqual([
      ["https://media.example.com/holiday.mp4"],
    ]);
  });
});

describe("while it loads, fails or finds nothing", () => {
  it("a slow answer to an earlier search doesn't replace a later one", async () => {
    const waiting: Record<string, (v: unknown) => void> = {};
    const r = await picker({
      http: {
        "GET /addon/search": ({ url }) =>
          new Promise((resolve) => {
            waiting[url.searchParams.get("q")!] = resolve;
          }),
      },
    });
    r.search("exam");
    await waitFor(() => expect(waiting.exam).toBeTruthy());
    r.search("example two");
    await waitFor(() => expect(waiting["example two"]).toBeTruthy());
    const named = (name: string) => ({
      ...found,
      movies: [{ ...movie, name }],
      series: [],
    });
    await act(async () => waiting["example two"](named("Example Two")));
    await r.dialog.findByText("Example Two");
    await act(async () => waiting.exam(named("Old Answer")));
    expect(r.dialog.queryByText("Old Answer")).toBeNull();
    expect(r.dialog.getByText("Example Two")).toBeTruthy();
  });

  it("nothing found says so, naming the search", async () => {
    const r = await picker({
      http: { "GET /addon/search": { movies: [], series: [], anime: [] } },
    });
    r.search("zzzz");
    expect(
      await r.dialog.findByText("No movies or shows match “zzzz”."),
    ).toBeTruthy();
  });

  it("YouTube still works while the title search is down", async () => {
    const r = await picker({
      http: {
        "GET /addon/search": () => status(502, { error: "upstream_error" }),
        "GET /youtube": [
          {
            ...{ url: "https://www.youtube.com/watch?v=aaaaaaaaaaa" },
            ...{ name: "Clip One", channel: "Chan", duration: 0, img: "" },
          },
        ],
      },
    });
    r.search("clip");
    fireEvent.click(await r.dialog.findByText("Clip One"));
    expect(r.sent("CMD:host")).toEqual([
      ["https://www.youtube.com/watch?v=aaaaaaaaaaa"],
    ]);
  });

  const failures: [string, Handler, RegExp][] = [
    ["offline", offline, /Network error/],
    [
      "a slow provider",
      () => status(504, { error: "upstream_timeout" }),
      /took too long/,
    ],
    ["an unknown error", () => new Response("<h1>", { status: 500 }), /wrong/],
  ];
  it.each(failures)(
    "streams that fail (%s) say why and can be tried again",
    async (_why, answer, text) => {
      const r = await picker({ http: { "GET /addon/streams/*": answer } });
      r.search("example");
      fireEvent.click(await r.dialog.findByText("Example Movie"));
      const alert = await r.dialog.findByRole("alert");
      expect(alert.textContent).toMatch(text);
      r.http.on("GET /addon/streams/*", { ...streamList });
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await r.dialog.findByText("Direct.One.mp4");
    },
  );

  it("a title without streams says so, and Enter does nothing", async () => {
    const r = await picker({
      http: { "GET /addon/streams/*": { streams: [], counts: {}, total: 0 } },
    });
    r.search("example");
    fireEvent.click(await r.dialog.findByText("Example Movie"));
    await r.dialog.findByText("No playable streams found for this title.");
    fireEvent.keyDown(r.input, { key: "Enter" });
    // Only what this device reports about itself
    expect(
      r
        .socket()
        .emitted.map(([event]) => event)
        .filter((event) => event !== "CMD:readyState"),
    ).toEqual([]);
  });

  it("streams without a file name don't fall back to their URL", async () => {
    const nameless = stream({ filename: null, title: null, name: "" } as never);
    const r = await picker({
      http: {
        "GET /addon/streams/*": {
          ...{ streams: [nameless], total: 1 },
          counts: { direct: 1 },
        },
      },
    });
    r.search("example");
    fireEvent.click(await r.dialog.findByText("Example Movie"));
    await r.dialog.findByText(/1080p/);
    noUrls();
  });
});

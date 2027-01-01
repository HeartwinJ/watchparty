// Someone who is kicked or leaves while their YouTube link is looked up: it must not play or queue anything.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPlaylistCache, setYoutubeClient } from "./utils/youtube.ts";
import { lockup, playlistPageHtml, vid } from "./test/youtubePage.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

const VIDEO = "https://example.com/now.mp4";
const LIST = "https://www.youtube.com/playlist?list=PLlookup";

let app: TestApp;
let roomId: string;
let owner: Person;
let sam: Person;
let answer: () => void;
let asked: boolean;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  asked = false;
  setYoutubeClient({
    apiKey: "",
    fetchFn: (() =>
      new Promise<Response>((resolve) => {
        asked = true;
        answer = () =>
          resolve(
            new Response(
              playlistPageHtml("Mix", [lockup(vid("a")), lockup(vid("b"))]),
            ),
          );
      })) as unknown as typeof fetch,
  });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  sam = await app.connect(await app.member("sam"), roomId);
  owner.emit("CMD:host", VIDEO);
  await app.settle();
});
afterEach(async () => {
  await stopApps();
  clearPlaylistCache();
  vi.restoreAllMocks();
});

const ways = {
  kicked: async () => {
    owner.emit("CMD:kickUser", { userToBeKicked: sam.clientId });
    await app.settle();
  },
  disconnected: () => app.leave(sam),
};

describe.each(["CMD:host", "CMD:playlistAdd"])("%s", (command) => {
  const send = async () => {
    sam.emit(command, LIST);
    await vi.waitFor(() => expect(asked).toBe(true));
  };
  /** The lookup answers, and everything waiting for it has run */
  const finish = async () => {
    answer();
    await new Promise((r) => setTimeout(r, 20));
    await app.settle();
  };

  it.each(["kicked", "disconnected"] as const)(
    "changes nothing once they're %s",
    async (how) => {
      await send();
      await ways[how]();
      owner.clear();
      await finish();
      const room = app.room(roomId);
      expect(room.video).toBe(VIDEO);
      expect(room.playlist).toEqual([]);
      for (const event of ["REC:host", "playlist", "REC:chat"]) {
        expect(owner.got(event)).toEqual([]);
      }
      // Later adds don't wait for the one that was dropped
      owner.emit("CMD:playlistAdd", "https://example.com/next.mp4");
      await app.settle();
      expect(room.playlist.map((v) => v.url)).toEqual([
        "https://example.com/next.mp4",
      ]);
    },
  );

  it("still works for someone who stays", async () => {
    await send();
    await finish();
    const urls = ["a", "b"].map(
      (c) => `https://www.youtube.com/watch?v=${vid(c)}`,
    );
    const room = app.room(roomId);
    expect([room.video, ...room.playlist.map((v) => v.url)]).toEqual(
      command === "CMD:host" ? urls : [VIDEO, ...urls],
    );
  });
});

describe("a single video", () => {
  const VIDEO_LINK = `https://www.youtube.com/watch?v=${vid("s")}`;

  beforeEach(() => {
    // Single videos are only looked up with an API key
    setYoutubeClient({
      apiKey: "test-key",
      fetchFn: (() =>
        new Promise<Response>((resolve) => {
          asked = true;
          answer = () => resolve(Response.json({ items: [] }));
        })) as unknown as typeof fetch,
    });
  });
  const add = async () => {
    sam.emit("CMD:playlistAdd", VIDEO_LINK);
    await vi.waitFor(() => expect(asked).toBe(true));
  };
  const finish = async () => {
    answer();
    await app.quiet();
  };

  it.each(["kicked", "disconnected"] as const)(
    "isn't queued once they're %s, and nobody hears about it",
    async (how) => {
      await add();
      await ways[how]();
      owner.clear();
      await finish();
      expect(app.room(roomId).playlist).toEqual([]);
      expect(owner.got("playlist")).toEqual([]);
      expect(owner.got("REC:chat")).toEqual([]);
      owner.emit("CMD:playlistAdd", "https://example.com/next.mp4");
      await app.settle();
      expect(app.room(roomId).playlist).toHaveLength(1);
    },
  );

  it("is when they stay", async () => {
    await add();
    await finish();
    expect(owner.last("playlist")).toMatchObject([{ url: VIDEO_LINK }]);
  });
});

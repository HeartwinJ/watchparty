// Where an anime starts for someone who already watched part of it. Kitsu has one id per season, but progress is
// stored under the show's IMDb id, which all its seasons share.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let browser: Browser;

const episode = (base: string, n: number, imdbId: string | null) => ({
  source: "aiostreams",
  type: "anime",
  id: `${base}:${n}`,
  imdbId,
  season: null,
  episode: n,
  title: "Naruto",
  episodeTitle: null,
  poster: null,
  bingeGroup: null,
});
const catalogEpisode = (id: string, n: number) => ({
  id: `${id}:${n}`,
  season: 1,
  episode: n,
  title: `Episode ${n}`,
});

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  Room.pickServices = {
    discover: { list: async () => [] },
    catalog: {
      meta: async (_type: string, id: string) => ({
        imdbId: "tt0409591",
        genres: [],
        seasons: [{ season: 1, episodes: [catalogEpisode(id, 1)] }],
      }),
      nextEpisode: async (_type: string, id: string) => {
        const at = id.lastIndexOf(":");
        return catalogEpisode(id.slice(0, at), Number(id.slice(at + 1)) + 1);
      },
    },
  } as unknown as typeof Room.pickServices;
  browser = await app.owner();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** Watches an episode up to `position` of 1400 s, in a room of its own */
async function watch(meta: ReturnType<typeof episode>, position: number) {
  const url = `https://example.com/${encodeURIComponent(meta.id)}.mkv`;
  const person = await app.connect(browser, await app.createRoom(browser));
  person.emit("CMD:host", url);
  person.emit("CMD:videoMeta", { url, meta });
  person.emit("CMD:duration", 1400);
  await app.settle();
  await app.advance(1100);
  person.emit("CMD:ts", position);
  person.emit("CMD:pause");
  await app.settle();
  await app.leave(person);
}

const save = async (person: Person, catalogId: string) => {
  person.emit("CMD:watchlist", {
    action: "add",
    item: { type: "anime", catalogId, title: "Naruto" },
  });
  await app.settle();
  return person
    .last<WatchlistItem[]>("REC:watchlist")!
    .find((i) => i.catalogId === catalogId)!.id;
};

/** Where a saved title opens, asked in a room that never played it */
async function opensAt(catalogId: string) {
  const person = await app.connect(browser, await app.createRoom(browser));
  const id = await save(person, catalogId);
  person.emit("CMD:watchlist", { action: "open", id });
  await vi.waitFor(async () => {
    await app.settle();
    expect(person.last("REC:watchlistOpen")).toBeDefined();
  });
  await app.leave(person);
  return person.last<WatchlistOpen>("REC:watchlistOpen")!.meta?.id;
}

describe.each([
  ["with an IMDb id", "tt0409591"],
  ["without an IMDb id", null],
])("an anime watched %s", (_name, imdbId) => {
  it("opens from Watch later at the episode reached", async () => {
    await watch(episode("kitsu:11", 5, imdbId), 600);
    expect(await opensAt("kitsu:11")).toBe("kitsu:11:5");
  });

  it("opens at the next episode once that one is finished", async () => {
    await watch(episode("kitsu:11", 5, imdbId), 1390);
    expect(await opensAt("kitsu:11")).toBe("kitsu:11:6");
  });

  it("never opens another season's episode", async () => {
    await watch(episode("kitsu:11", 5, imdbId), 600);
    expect(await opensAt("kitsu:12")).toBe("kitsu:12:1");
    // Not a prefix match either
    expect(await opensAt("kitsu:1")).toBe("kitsu:1:1");
  });

  it("continues there when Pick together picks it", async () => {
    await watch(episode("kitsu:11", 5, imdbId), 600);
    const person = await app.connect(browser, await app.createRoom(browser));
    await save(person, "kitsu:11");
    person.emit("CMD:pick", { action: "start", types: ["anime"] });
    person.emit("CMD:pick", {
      action: "genres",
      genres: [],
      types: ["anime"],
    });
    await app.settle();
    person.emit("CMD:pick", { action: "swipe", id: "kitsu:11", vote: "yes" });
    await vi.waitFor(async () => {
      await app.settle();
      expect(person.last("REC:pick").result.play).toMatchObject({
        kind: "streams",
        resolving: false,
        meta: { id: "kitsu:11:5" },
      });
    });
  });
});

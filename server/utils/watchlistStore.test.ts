// Each account's Watch later list in SQLite (watchlistStore.ts) and migration 11, which moves the old per-room lists
// (in the room JSON) to the rooms' host accounts.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, openDatabase, SCHEMA_VERSION } from "./db.ts";
import {
  addWatchlistLink,
  addWatchlistTitle,
  deleteUserWatchlist,
  getWatchlistItem,
  hasWatchlistUrl,
  listWatchlist,
  moveWatchlistItem,
  removeWatchlistItem,
} from "./watchlistStore.ts";
import { publicItem, WATCHLIST_LIMITS } from "../watchlist.ts";

const movie = (catalogId: string, title = catalogId): WatchlistTitleInput => ({
  type: "movie",
  catalogId,
  title,
});

describe("watchlistStore", () => {
  it("adds titles and links once per account, in order, never showing URLs, up to the limit", () => {
    const db = openDatabase(":memory:");
    const a = addWatchlistTitle(db, "u1", movie("tt1", "One"), 5);
    expect(a).toEqual({
      result: "added",
      item: expect.objectContaining({
        kind: "title",
        type: "movie",
        catalogId: "tt1",
        title: "One",
        year: null,
        poster: null,
        addedAt: 5,
      }),
    });
    expect(addWatchlistTitle(db, "u1", movie("tt1", "Again"))).toEqual({
      result: "duplicate",
      item: null,
    });
    // Another account has its own list
    expect(addWatchlistTitle(db, "u2", movie("tt1")).result).toBe("added");
    const link = addWatchlistLink(db, "u1", {
      url: "https://youtu.be/dQw4w9WgXcQ",
      title: "Clip",
      poster: null,
    });
    expect(link.item).toMatchObject({ kind: "youtube", type: null });
    expect(hasWatchlistUrl(db, "u1", "https://youtu.be/dQw4w9WgXcQ")).toBe(
      true,
    );
    expect(hasWatchlistUrl(db, "u2", "https://youtu.be/dQw4w9WgXcQ")).toBe(
      false,
    );
    expect(
      addWatchlistLink(db, "u1", {
        url: "https://youtu.be/dQw4w9WgXcQ",
        title: "x",
        poster: null,
      }).result,
    ).toBe("duplicate");
    const list = listWatchlist(db, "u1");
    expect(list.map((i) => i.title)).toEqual(["One", "Clip"]);
    expect(list[1].url).toBe("https://youtu.be/dQw4w9WgXcQ");
    expect(list[0]).not.toHaveProperty("url");
    expect(JSON.stringify(list.map(publicItem))).not.toContain("youtu.be");

    for (let i = list.length; i < WATCHLIST_LIMITS.max; i++) {
      addWatchlistTitle(db, "u1", movie(`tt${100 + i}`));
    }
    expect(listWatchlist(db, "u1")).toHaveLength(WATCHLIST_LIMITS.max);
    expect(addWatchlistTitle(db, "u1", movie("tt99999")).result).toBe("full");
    expect(
      addWatchlistLink(db, "u1", {
        url: "https://example.com/b.mp4",
        title: "b",
        poster: null,
      }).result,
    ).toBe("full");
    db.close();
  });

  it("gets, removes and moves only the account's own items", () => {
    const db = openDatabase(":memory:");
    const ids = ["tt1", "tt2", "tt3"].map(
      (id) => addWatchlistTitle(db, "u1", movie(id)).item!.id,
    );
    expect(getWatchlistItem(db, "u2", ids[0])).toBeUndefined();
    expect(removeWatchlistItem(db, "u2", ids[0])).toBeNull();
    expect(moveWatchlistItem(db, "u2", ids[0], 2)).toBe(false);
    expect(moveWatchlistItem(db, "u1", ids[0], 99)).toBe(true);
    expect(listWatchlist(db, "u1").map((i) => i.catalogId)).toEqual([
      "tt2",
      "tt3",
      "tt1",
    ]);
    expect(moveWatchlistItem(db, "u1", ids[1], 0)).toBe(false);
    expect(moveWatchlistItem(db, "u1", "nope", 0)).toBe(false);
    expect(getWatchlistItem(db, "u1", ids[2])?.catalogId).toBe("tt3");
    expect(removeWatchlistItem(db, "u1", ids[2])?.catalogId).toBe("tt3");
    expect(removeWatchlistItem(db, "u1", ids[2])).toBeNull();
    // A new item goes at the end
    addWatchlistTitle(db, "u1", movie("tt4"));
    expect(listWatchlist(db, "u1").map((i) => i.catalogId)).toEqual([
      "tt2",
      "tt1",
      "tt4",
    ]);
    addWatchlistTitle(db, "u2", movie("tt1"));
    deleteUserWatchlist(db, "u1");
    expect(listWatchlist(db, "u1")).toEqual([]);
    expect(listWatchlist(db, "u2")).toHaveLength(1);
    db.close();
  });
});

describe("migration 11: room lists move to the host's account", () => {
  /** A database at schema 10 (before account lists) with these rooms */
  function before(rooms: { id: string; host: string; data: unknown }[]) {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    db.exec(
      "DROP TABLE watchlist; DROP TABLE ended_sessions; PRAGMA user_version = 10",
    );
    for (const r of rooms) {
      db.prepare(
        "INSERT INTO rooms (roomId, data, lastUpdateTime, createdAt, hostUserId) VALUES (?, ?, 1, 1, ?)",
      ).run(
        r.id,
        typeof r.data === "string" ? r.data : JSON.stringify(r.data),
        r.host,
      );
    }
    return db;
  }
  const title = (id: string, catalogId: string, addedAt: number) => ({
    id,
    kind: "title",
    type: "movie",
    catalogId,
    title: catalogId,
    year: null,
    poster: null,
    addedBy: { id: "c1", name: "Alex" },
    addedAt,
  });
  const link = (id: string, url: string, addedAt: number) => ({
    ...title(id, "x", addedAt),
    kind: "link",
    type: null,
    catalogId: null,
    title: "a link",
    url,
  });

  it("merges every room's list into its host's, oldest first, once each, and drops it from the room JSON", () => {
    const db = before([
      {
        id: "/a",
        host: "u1",
        data: {
          video: "v",
          watchlist: [
            title("1", "tt2", 20),
            title("2", "tt1", 10),
            link("3", "https://example.com/a.mp4", 30),
          ],
        },
      },
      {
        id: "/b",
        host: "u1",
        data: {
          watchlist: [
            title("4", "tt1", 5),
            link("5", "https://example.com/a.mp4", 1),
            // AIOStreams playback links never made it, and never will
            link("6", "https://aio.example.com/api/v1/x/playback/y", 2),
            { broken: true },
          ],
        },
      },
      {
        id: "/c",
        host: "owner",
        data: { watchlist: [title("7", "tt9", 1)] },
      },
      { id: "/d", host: "u2", data: { video: "old room, no list" } },
      { id: "/e", host: "u2", data: "not json {watchlist" },
    ]);
    expect(migrate(db)).toBe(SCHEMA_VERSION);
    const u1 = listWatchlist(db, "u1");
    expect(u1.map((i) => [i.catalogId ?? i.url, i.addedAt])).toEqual([
      ["https://example.com/a.mp4", 1],
      ["tt1", 5],
      ["tt2", 20],
    ]);
    expect(listWatchlist(db, "owner").map((i) => i.catalogId)).toEqual(["tt9"]);
    expect(listWatchlist(db, "u2")).toEqual([]);
    const data = (id: string) =>
      (
        db.prepare("SELECT data FROM rooms WHERE roomId = ?").get(id) as {
          data: string;
        }
      ).data;
    expect(JSON.parse(data("/a"))).toEqual({ video: "v" });
    expect(JSON.parse(data("/b"))).toEqual({});
    expect(data("/e")).toBe("not json {watchlist");
    // Runs once: migrating again changes nothing
    expect(migrate(db)).toBe(SCHEMA_VERSION);
    expect(listWatchlist(db, "u1")).toHaveLength(3);
    db.close();
  });

  it("keeps every saved link", () => {
    const urls = ["a", "b", "c"].map((n) => `https://example.com/${n}.mp4`);
    const db = before([
      {
        id: "/a",
        host: "u1",
        data: { watchlist: urls.map((url, i) => link(`${i}`, url, i + 1)) },
      },
    ]);
    migrate(db);
    expect(listWatchlist(db, "u1").map((i) => i.url)).toEqual(urls);
    db.close();
  });

  it("leaves a room whose data is damaged as it is, and moves the others' lists", () => {
    const damaged = '{"video":"v","watchlist":[{"id":"1","kind":"ti';
    const db = before([
      { id: "/a", host: "u1", data: damaged },
      { id: "/b", host: "u1", data: { watchlist: [title("2", "tt2", 1)] } },
    ]);
    expect(migrate(db)).toBe(SCHEMA_VERSION);
    expect(listWatchlist(db, "u1").map((i) => i.catalogId)).toEqual(["tt2"]);
    expect(
      db.prepare("SELECT data FROM rooms WHERE roomId = '/a'").get(),
    ).toEqual({ data: damaged });
    db.close();
  });

  it("keeps at most the limit per account", () => {
    const many = Array.from({ length: 70 }, (_, i) =>
      title(`i${i}`, `tt${i + 1}`, i),
    );
    const more = Array.from({ length: 70 }, (_, i) =>
      title(`j${i}`, `tt${i + 1000}`, 100 + i),
    );
    const db = before([
      { id: "/a", host: "u1", data: { watchlist: many } },
      { id: "/b", host: "u1", data: { watchlist: more } },
    ]);
    migrate(db);
    const list = listWatchlist(db, "u1");
    expect(list).toHaveLength(WATCHLIST_LIMITS.max);
    // The oldest are kept
    expect(list[0].catalogId).toBe("tt1");
    expect(list.at(-1)!.catalogId).toBe("tt1029");
    db.close();
  });
});

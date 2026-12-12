// GET/DELETE /history/series and POST /history/series/:seriesId/resume (historyRoutes.ts)
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express, { type RequestHandler } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insertRoom, openDatabase } from "./db.ts";
import { describeHistoryItem, listHistory, upsertHistory } from "./history.ts";
import { createHistoryRouter } from "./historyRoutes.ts";
import { getSeriesProgress, recordSeriesProgress } from "./seriesProgress.ts";
import type { NextEpisodeResult } from "../addons/nextEpisode.ts";

const SECRET = "eyFAKEBLOBsecret";
const AIO = `https://aio.example.com/api/v1/debrid/playback/${SECRET}/file.mkv`;
const ep = (episode: number): VideoMeta => ({
  source: "aiostreams",
  type: "series",
  id: `tt0000001:1:${episode}`,
  imdbId: "tt0000001",
  season: 1,
  episode,
  title: "Example Show",
  episodeTitle: `Episode ${episode}`,
  poster: null,
  bingeGroup: null,
});
const SERIES = encodeURIComponent("meta:tt0000001");

const requireAuth: RequestHandler = (req, res, next) => {
  const who = req.headers["x-test-user"];
  if (typeof who !== "string") {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  res.locals.user = { id: who, username: who, platformOwner: false };
  next();
};

let server: Server | undefined;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server!.close(r));
  }
  server = undefined;
});

async function setup(
  opts: {
    nextEpisode?: (m: VideoMeta) => Promise<SeriesProgressItem["next"]>;
    resolver?: ((m: VideoMeta) => Promise<NextEpisodeResult>) | null;
    limit?: boolean;
  } = {},
) {
  const db = openDatabase(":memory:");
  const createRoom = vi.fn(
    (_o: { video: string; meta: VideoMeta | null; position: number }) =>
      (opts.limit ? { limit: 3 } : "/fresh") as
        string | { limit: number } | undefined,
  );
  const app = express();
  app.use(
    createHistoryRouter({
      db,
      requireAuth,
      createRoom,
      nextEpisode: opts.nextEpisode,
      resolveNext:
        opts.resolver === undefined ? undefined : () => opts.resolver ?? null,
    }),
  );
  server = app.listen(0);
  await new Promise((r) => server!.once("listening", r));
  const port = (server!.address() as AddressInfo).port;
  const call = async (method: string, path: string, user?: string) => {
    const resp = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: user ? { "x-test-user": user } : {},
    });
    const text = await resp.text();
    return { status: resp.status, text, body: text ? JSON.parse(text) : null };
  };
  const watch = (
    user: string,
    episode: number,
    over: { position?: number; finished?: boolean } = {},
    at = 10,
  ) =>
    recordSeriesProgress(
      db,
      [user],
      {
        meta: ep(episode),
        url: AIO + "?e=" + episode,
        title: "Example Show",
        poster: null,
        position: over.position ?? 300,
        duration: 1200,
        finished: over.finished ?? false,
      },
      at,
    );
  return { db, call, watch, createRoom };
}

describe("series progress routes", () => {
  it("require an account and a valid series id", async () => {
    const { call } = await setup();
    expect((await call("GET", "/history/series")).status).toBe(401);
    expect((await call("DELETE", `/history/series/${SERIES}`)).status).toBe(
      401,
    );
    expect(
      (await call("POST", `/history/series/${SERIES}/resume`)).status,
    ).toBe(401);
    expect((await call("DELETE", "/history/series/nope", "a")).status).toBe(
      400,
    );
    expect(
      (await call("POST", "/history/series/nope/resume", "a")).status,
    ).toBe(400);
    expect(
      (await call("DELETE", `/history/series/${SERIES}`, "a")).status,
    ).toBe(404);
    expect(
      (await call("POST", `/history/series/${SERIES}/resume`, "a")).status,
    ).toBe(404);
  });

  it("lists only the caller's progress, with the next episode of finished ones and no URL", async () => {
    const nextEpisode = vi.fn(async (m: VideoMeta) => ({
      season: 1,
      episode: (m.episode ?? 0) + 1,
      title: "Next one",
    }));
    const { call, watch } = await setup({ nextEpisode });
    watch("alice", 3, { position: 1190, finished: true });
    watch("bob", 1);
    const { status, body, text } = await call(
      "GET",
      "/history/series",
      "alice",
    );
    expect(status).toBe(200);
    expect(body).toEqual([
      expect.objectContaining({
        seriesId: "meta:tt0000001",
        episode: 3,
        finished: true,
        next: { season: 1, episode: 4, title: "Next one" },
      }),
    ]);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("aio.example.com");
    const bob = await call("GET", "/history/series", "bob");
    expect(bob.body[0]).toMatchObject({ episode: 1, next: null });
    expect(nextEpisode).toHaveBeenCalledTimes(1);
  });

  it("gives no next episode when the lookup fails or isn't configured", async () => {
    const failing = await setup({
      nextEpisode: async () => {
        throw new Error("down");
      },
    });
    failing.watch("a", 3, { finished: true, position: 1199 });
    expect(
      (await failing.call("GET", "/history/series", "a")).body[0].next,
    ).toBe(null);
    const none = await setup();
    none.watch("a", 3, { finished: true, position: 1199 });
    expect((await none.call("GET", "/history/series", "a")).body[0].next).toBe(
      null,
    );
  });

  it("answers 500 when the progress can't be read", async () => {
    const { db, call } = await setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.exec("DROP TABLE series_progress");
    expect((await call("GET", "/history/series", "a")).status).toBe(500);
    warn.mockRestore();
  });

  it("resumes an unfinished episode where the caller left off", async () => {
    const { call, watch, createRoom } = await setup();
    watch("a", 2, { position: 444 });
    const { status, body } = await call(
      "POST",
      `/history/series/${SERIES}/resume`,
      "a",
    );
    expect(status).toBe(200);
    expect(body).toEqual({ roomId: "fresh" });
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({ video: AIO + "?e=2", position: 444 }),
    );
  });

  it("starts the next episode of a finished one through the resolver", async () => {
    const resolver = vi.fn(
      async (m: VideoMeta): Promise<NextEpisodeResult> => ({
        kind: "found",
        meta: ep((m.episode ?? 0) + 1),
        thumbnail: null,
        url: AIO + "?next",
      }),
    );
    const { call, watch, createRoom } = await setup({ resolver });
    watch("a", 2, { finished: true, position: 1199 });
    const { body } = await call(
      "POST",
      `/history/series/${SERIES}/resume`,
      "a",
    );
    expect(body).toEqual({ roomId: "fresh" });
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        video: AIO + "?next",
        meta: ep(3),
        position: 0,
      }),
    );
  });

  it("explains why the next episode can't start", async () => {
    const off = await setup({ resolver: null });
    off.watch("a", 2, { finished: true, position: 1199 });
    expect(
      (await off.call("POST", `/history/series/${SERIES}/resume`, "a")).body,
    ).toEqual({ error: "aiostreams_not_configured" });
    for (const [result, status, error] of [
      [{ kind: "none" }, 404, "no_next_episode"],
      [{ kind: "failed", meta: null, thumbnail: null }, 502, "no_stream"],
    ] as const) {
      const t = await setup({ resolver: async () => result });
      t.watch("a", 2, { finished: true, position: 1199 });
      const r = await t.call("POST", `/history/series/${SERIES}/resume`, "a");
      expect(r.status).toBe(status);
      expect(r.body).toEqual({ error });
      server!.closeAllConnections();
      await new Promise((r) => server!.close(r));
      server = undefined;
    }
    const throwing = await setup({
      resolver: async () => {
        throw new Error("x");
      },
    });
    throwing.watch("a", 2, { finished: true, position: 1199 });
    expect(
      (await throwing.call("POST", `/history/series/${SERIES}/resume`, "a"))
        .status,
    ).toBe(502);
  });

  it("answers 403 at the room limit", async () => {
    const { call, watch } = await setup({ limit: true });
    watch("a", 2);
    const r = await call("POST", `/history/series/${SERIES}/resume`, "a");
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ error: "room_limit", limit: 3 });
  });

  it("removing a series forgets the progress and its entries in the caller's rooms", async () => {
    const { db, call, watch } = await setup();
    insertRoom(db, "/mine", 1, "a");
    insertRoom(db, "/theirs", 1, "b");
    for (const roomId of ["/mine", "/theirs"]) {
      upsertHistory(db, {
        ...describeHistoryItem(AIO, ep(2))!,
        roomId,
        url: AIO,
        meta: ep(2),
        position: 100,
        duration: 1200,
        finished: false,
      });
    }
    watch("a", 2);
    expect(
      (await call("DELETE", `/history/series/${SERIES}`, "a")).status,
    ).toBe(204);
    expect(getSeriesProgress(db, "a", "meta:tt0000001")).toBeUndefined();
    expect(listHistory(db).map((h) => h.roomId)).toEqual(["/theirs"]);
    // Only room entries left: still removable
    upsertHistory(db, {
      ...describeHistoryItem(AIO, ep(2))!,
      roomId: "/mine",
      url: AIO,
      meta: ep(2),
      position: 100,
      duration: 1200,
      finished: false,
    });
    expect(
      (await call("DELETE", `/history/series/${SERIES}`, "a")).status,
    ).toBe(204);
  });
});

import type { AddressInfo } from "node:net";
import http from "node:http";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Room } from "./room.ts";
import { openDatabase } from "./utils/db.ts";
import {
  createVideoDownloadRouter,
  contentDisposition,
  inferExtension,
  sanitizeFilename,
} from "./videoDownload.ts";

describe("sanitizeFilename", () => {
  it("removes path separators, reserved and control characters", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("etc passwd");
    expect(sanitizeFilename('a<b>c:d"e|f?g*h\\i')).toBe("a b c d e f g h i");
    expect(sanitizeFilename("line\r\nbreak\u0000\u007f")).toBe("line break");
    expect(sanitizeFilename("  ..hidden.  ")).toBe("hidden");
  });

  it("falls back to video and caps the length", () => {
    expect(sanitizeFilename("")).toBe("video");
    expect(sanitizeFilename(null)).toBe("video");
    expect(sanitizeFilename("///")).toBe("video");
    expect(sanitizeFilename("é".repeat(300))).toHaveLength(150);
  });

  it("drops a video extension the title already has", () => {
    expect(sanitizeFilename("Movie.2020.mkv")).toBe("Movie.2020");
    expect(sanitizeFilename("Mr. Robot")).toBe("Mr. Robot");
  });
});

describe("contentDisposition", () => {
  it("has an ASCII fallback and an RFC 5987 UTF-8 name", () => {
    expect(contentDisposition("Amélie · S01E02", "mkv")).toBe(
      `attachment; filename="Amelie _ S01E02.mkv"; filename*=UTF-8''Am%C3%A9lie%20%C2%B7%20S01E02.mkv`,
    );
    expect(contentDisposition("It's (100%) *fun*", null)).toBe(
      `attachment; filename="It's (100_) fun"; filename*=UTF-8''It%27s%20%28100%25%29%20fun`,
    );
    expect(contentDisposition(undefined, "mp4")).toBe(
      `attachment; filename="video.mp4"; filename*=UTF-8''video.mp4`,
    );
  });

  it("never lets a quote or header break out", () => {
    const header = contentDisposition(
      'evil"; filename="x.html\r\nSet-Cookie: a',
      null,
    );
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.match(/"/g)).toHaveLength(2);
  });
});

describe("inferExtension", () => {
  it("uses the URL path first, then the redirect, Content-Disposition and Content-Type", () => {
    expect(
      inferExtension({
        urls: ["https://aio.example.com/playback/BLOB/Movie.2020.1080p.MKV"],
      }),
    ).toBe("mkv");
    expect(
      inferExtension({
        urls: [
          "https://aio.example.com/playback/BLOB",
          "https://cdn.example.com/d/x/file%20name.mp4",
        ],
      }),
    ).toBe("mp4");
    expect(
      inferExtension({
        urls: ["https://aio.example.com/playback/BLOB"],
        contentDisposition: `attachment; filename*=UTF-8''Some%20Show.webm`,
      }),
    ).toBe("webm");
    expect(
      inferExtension({
        urls: ["https://aio.example.com/playback/BLOB"],
        contentType: "video/x-matroska; charset=binary",
      }),
    ).toBe("mkv");
  });

  it("only gives known video extensions", () => {
    expect(
      inferExtension({
        urls: ["https://aio.example.com/a/payload.html", "not a url"],
        contentType: "text/html",
      }),
    ).toBeNull();
  });
});

describe("createVideoDownloadRouter", () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    servers.splice(0).forEach((s) => s.closeAllConnections());
  });

  async function serve(
    aioFetch: (url: URL, init: RequestInit) => Promise<Response>,
  ) {
    const room = {
      roomId: "/r",
      destroyed: false,
      hostUserId: "u1",
      video: "https://aio.example.com/playback/BLOB/stream#wp-name=Clip",
      videoMeta: null,
      videoIsAioStream: true,
    } as unknown as Room;
    const log = vi.fn();
    const app = express();
    app.use(
      createVideoDownloadRouter({
        db: openDatabase(":memory:"),
        requireAccount: (_req, res, next) => {
          res.locals.user = { id: "u1", platformOwner: false };
          next();
        },
        loadRoom: (key) => (key === "/r" ? room : undefined),
        configured: true,
        aioOrigin: "https://aio.example.com",
        aioFetch,
        publicFetch: async () => {
          throw new Error("not used");
        },
        headersTimeoutMs: 30,
        log,
      }),
    );
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { base, log };
  }

  it("gives up when upstream doesn't answer in time", async () => {
    const { base, log } = await serve(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal!.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        ),
    );
    const resp = await fetch(base + "/rooms/r/download");
    expect(resp.status).toBe(504);
    expect(await resp.json()).toEqual({ error: "upstream_timeout" });
    expect(log).toHaveBeenCalledWith("[download] failed: timeout");
  });

  it("answers HEAD without a body, and hides odd content types", async () => {
    const aioFetch = vi.fn(
      async (_url: URL, _init: RequestInit) =>
        new Response("<html>", {
          headers: { "Content-Type": "text/html", "Content-Length": "6" },
        }),
    );
    const { base } = await serve(aioFetch);
    const head = await fetch(base + "/rooms/r/download", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(aioFetch.mock.calls[0][1]).toMatchObject({ method: "HEAD" });
    expect(head.headers.get("content-type")).toBe("application/octet-stream");
    expect(head.headers.get("content-disposition")).toBe(
      `attachment; filename="Clip"; filename*=UTF-8''Clip`,
    );
    const get = await fetch(base + "/rooms/r/download");
    expect(get.headers.get("content-type")).toBe("application/octet-stream");
    expect(get.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await get.text()).toBe("<html>");
  });

  it("follows redirects on the AIOStreams host by hand, up to a limit", async () => {
    const aioFetch = vi.fn(
      async (_url: URL, _init: RequestInit) =>
        new Response(null, { status: 302, headers: { Location: "/again" } }),
    );
    const { base } = await serve(aioFetch);
    const resp = await fetch(base + "/rooms/r/download");
    expect(resp.status).toBe(502);
    expect(aioFetch).toHaveBeenCalledTimes(6);
    expect(String(aioFetch.mock.calls[1][0])).toBe(
      "https://aio.example.com/again",
    );
  });
});

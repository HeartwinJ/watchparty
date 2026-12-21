/**
 * "Download video" (the room top bar's menu): GET /rooms/:roomId/download streams the room's current video to the
 * room's host or the platform owner as a file. Only AIOStreams streams (`Room.videoIsAioStream`, decided on the
 * server when the video was set), never YouTube, HLS, pasted links or shares.
 *
 * The URL always comes from the room on the server (the client never sends one) and carries a reusable debrid
 * credential: it never appears in a response, header, log line, error or audit event. The file goes through this
 * server (and the Cloudflare tunnel in the compose stack), streamed, never buffered.
 */
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DatabaseSync } from "node:sqlite";
import express, { type RequestHandler, type Response } from "express";
import { recordAudit } from "./audit.ts";
import { nowPlayingTitle } from "./nowPlaying.ts";
import type { Room } from "./room.ts";
import { safeFetch } from "./utils/ssrf.ts";

type FetchLike = (url: URL, init: RequestInit) => Promise<Response_>;
type Response_ = globalThis.Response;

const ROOM_ID_RE = /^[\w.~-]{1,200}$/;
const RANGE_RE = /^bytes=\d*-\d*(\s*,\s*\d*-\d*)*$/;
const CONTENT_RANGE_RE = /^bytes (\d+-\d+|\*)\/(\d+|\*)$/;
const VIDEO_EXTS = new Set([
  "mkv",
  "mp4",
  "m4v",
  "webm",
  "mov",
  "avi",
  "ts",
  "m2ts",
  "wmv",
  "flv",
  "mpg",
  "mpeg",
  "ogv",
  "3gp",
]);
const TYPE_EXTS: Record<string, string> = {
  "video/mp4": "mp4",
  "video/x-matroska": "mkv",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
  "video/mp2t": "ts",
  "video/ogg": "ogv",
};
const MAX_REDIRECTS = 5;
const NAME_MAX = 150;

/** A known video extension ("mkv") at the end of `name`, else null */
function extOf(name: string): string | null {
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(name.trim());
  const ext = m?.[1].toLowerCase();
  return ext && VIDEO_EXTS.has(ext) ? ext : null;
}

/** The last path segment of a URL, decoded ("" if none) */
function lastSegment(url: string): string {
  try {
    const seg = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(seg);
  } catch {
    return "";
  }
}

/**
 * The file's extension: from the video's URL path (AIOStreams playback links end in the file name), the URL it
 * redirected to, the upstream Content-Disposition or Content-Type. Only known video extensions, else null.
 */
export function inferExtension(sources: {
  urls: string[];
  contentDisposition?: string | null;
  contentType?: string | null;
}): string | null {
  for (const url of sources.urls) {
    const ext = extOf(lastSegment(url));
    if (ext) {
      return ext;
    }
  }
  const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(
    sources.contentDisposition ?? "",
  );
  if (named) {
    let file = named[1];
    try {
      file = decodeURIComponent(file);
    } catch {
      // keep it as is
    }
    const ext = extOf(file);
    if (ext) {
      return ext;
    }
  }
  const type = (sources.contentType ?? "").split(";")[0].trim().toLowerCase();
  return TYPE_EXTS[type] ?? null;
}

/**
 * A safe file name (without extension) from a readable title: no path separators, control or reserved characters,
 * no leading/trailing dots or spaces, at most 150 characters. "video" when nothing is left.
 */
export function sanitizeFilename(title: string | null | undefined): string {
  let name = String(title ?? "")
    .normalize("NFC")
    // Controls, path separators and characters Windows/macOS refuse
    .replace(/[\u0000-\u001f\u007f-\u009f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // A title that already ends in a video extension gets it from inferExtension instead
  if (extOf(name)) {
    name = name.replace(/\.[A-Za-z0-9]{2,5}$/, "");
  }
  name = Array.from(name).slice(0, NAME_MAX).join("");
  name = name.replace(/^[.\s]+|[.\s]+$/g, "");
  return name || "video";
}

/** RFC 5987 value: percent-encode everything but attr-chars */
const encodeRfc5987 = (s: string) =>
  encodeURIComponent(s).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );

/**
 * `attachment; filename="ascii fallback.mkv"; filename*=UTF-8''readable%20name.mkv` for a readable title and an
 * extension (or none).
 */
export function contentDisposition(
  title: string | null | undefined,
  ext: string | null,
): string {
  const base = sanitizeFilename(title);
  const file = ext ? `${base}.${ext}` : base;
  const ascii =
    file
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\%]/g, "_") || "video";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(file)}`;
}

/** Drops a response body we won't read */
async function discard(resp: Response_) {
  try {
    await resp.body?.cancel();
  } catch {
    // already closed
  }
}

export interface VideoDownloadOptions {
  db: DatabaseSync;
  /** Only accounts can host a room or be the platform owner */
  requireAccount: RequestHandler;
  /** The room with namespace id "/name", loaded from SQLite if needed (app.ts loadRoom) */
  loadRoom: (key: string) => Room | undefined;
  /** Whether AIOStreams is configured (nothing is downloadable without it) */
  configured: boolean;
  /** The owner's AIOStreams host ("https://aio.example.com"), fetched without the SSRF guard */
  aioOrigin: string | null;
  /** For the AIOStreams host (owner-configured, may be on a private network); default: fetch */
  aioFetch?: FetchLike;
  /** For everything else (the debrid CDN it redirects to); default: utils/ssrf.ts safeFetch, no size limit */
  publicFetch?: FetchLike;
  /** How long to wait for the upstream's response headers (ms) */
  headersTimeoutMs?: number;
  log?: (msg: string) => void;
}

export function createVideoDownloadRouter(opts: VideoDownloadOptions) {
  const router = express.Router();
  const aioFetch: FetchLike =
    opts.aioFetch ?? ((url, init) => fetch(url, init));
  const publicFetch: FetchLike =
    opts.publicFetch ??
    ((url, init) =>
      safeFetch(url, init, { maxContentLength: Infinity, allowStatus: [416] }));
  const headersTimeoutMs = opts.headersTimeoutMs ?? 30_000;
  const log = opts.log ?? ((msg: string) => console.warn(msg));

  /**
   * GETs the stream: hops on the AIOStreams host go straight there (redirects followed by hand), anything else
   * (the debrid CDN) through the SSRF guard.
   */
  async function fetchUpstream(start: URL, init: RequestInit) {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (opts.aioOrigin && url.origin === opts.aioOrigin) {
        const resp = await aioFetch(url, { ...init, redirect: "manual" });
        const location = resp.headers.get("location");
        if (resp.status >= 300 && resp.status < 400 && location) {
          await discard(resp);
          url = new URL(location, url);
          continue;
        }
        return { resp, url };
      }
      // safeFetch follows (and re-checks) the rest of the redirects itself
      return { resp: await publicFetch(url, init), url };
    }
    throw new Error("Too many redirects");
  }

  const fail = (res: Response, status: number, error: string) => {
    if (!res.headersSent) {
      res.status(status).json({ error });
    } else {
      res.destroy();
    }
  };

  router.get(
    "/rooms/:roomId/download",
    opts.requireAccount,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const raw = req.params.roomId;
      if (typeof raw !== "string" || !ROOM_ID_RE.test(raw)) {
        fail(res, 400, "invalid_params");
        return;
      }
      const room = opts.loadRoom("/" + raw);
      if (!room || room.destroyed) {
        fail(res, 404, "not_found");
        return;
      }
      // Fail closed: the room's host account or the platform owner (like the room controls)
      const user = res.locals.user as { id?: unknown; platformOwner?: unknown };
      const allowed =
        user?.platformOwner === true ||
        (typeof user?.id === "string" && user.id === room.hostUserId);
      if (!allowed) {
        fail(res, 403, "forbidden");
        return;
      }
      const video = room.video;
      if (!opts.configured || !video || !room.videoIsAioStream) {
        fail(res, 409, "not_downloadable");
        return;
      }
      let target: URL;
      try {
        target = new URL(video);
        target.hash = "";
        if (target.protocol !== "https:" && target.protocol !== "http:") {
          throw new Error("protocol");
        }
      } catch {
        fail(res, 409, "not_downloadable");
        return;
      }
      const title = nowPlayingTitle(video, room.videoMeta) ?? null;
      // The menu asks first, so it can show why a download can't start
      if (req.query.check === "1") {
        res.json({ ok: true });
        return;
      }

      const range =
        typeof req.headers.range === "string" &&
        req.headers.range.length <= 200 &&
        RANGE_RE.test(req.headers.range)
          ? req.headers.range
          : null;
      const ifRange =
        typeof req.headers["if-range"] === "string" &&
        req.headers["if-range"].length <= 200
          ? req.headers["if-range"]
          : null;
      const headers: Record<string, string> = {
        // Compressed bodies would break Content-Length and ranges
        "Accept-Encoding": "identity",
      };
      if (range) {
        headers.Range = range;
        if (ifRange) {
          headers["If-Range"] = ifRange;
        }
      }

      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, headersTimeoutMs);
      // The person cancelled (or lost the connection): stop pulling from upstream
      res.on("close", () => {
        clearTimeout(timer);
        if (!res.writableFinished) {
          ac.abort();
        }
      });

      let upstream: Awaited<ReturnType<typeof fetchUpstream>>;
      try {
        upstream = await fetchUpstream(target, {
          method: req.method === "HEAD" ? "HEAD" : "GET",
          headers,
          signal: ac.signal,
        });
      } catch (e) {
        clearTimeout(timer);
        if (ac.signal.aborted && !timedOut) {
          return;
        }
        // Never the error message: it can name the upstream
        log(
          `[download] failed: ${timedOut ? "timeout" : ((e as Error)?.name ?? "error")}`,
        );
        fail(
          res,
          timedOut ? 504 : 502,
          timedOut ? "upstream_timeout" : "upstream_error",
        );
        return;
      }
      clearTimeout(timer);
      const { resp } = upstream;
      if (resp.status !== 200 && resp.status !== 206 && resp.status !== 416) {
        await discard(resp);
        log(`[download] failed: upstream status ${resp.status}`);
        fail(res, 502, "upstream_error");
        return;
      }

      res.status(resp.status);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      const contentRange = resp.headers.get("content-range");
      if (contentRange && CONTENT_RANGE_RE.test(contentRange)) {
        res.setHeader("Content-Range", contentRange);
      }
      if (resp.status === 416) {
        await discard(resp);
        res.end();
        return;
      }
      const type = (resp.headers.get("content-type") ?? "")
        .trim()
        .toLowerCase();
      res.setHeader(
        "Content-Type",
        /^(video|audio)\/[\w.+-]+$/.test(type.split(";")[0])
          ? type.split(";")[0]
          : "application/octet-stream",
      );
      const length = resp.headers.get("content-length");
      if (length && /^\d+$/.test(length)) {
        res.setHeader("Content-Length", length);
      }
      const acceptRanges = resp.headers.get("accept-ranges");
      if (acceptRanges === "bytes" || acceptRanges === "none") {
        res.setHeader("Accept-Ranges", acceptRanges);
      }
      // Resuming sends If-Range with one of these
      const etag = resp.headers.get("etag");
      if (etag && etag.length <= 200 && /^(W\/)?"[^"\r\n]*"$/.test(etag)) {
        res.setHeader("ETag", etag);
      }
      const modified = resp.headers.get("last-modified");
      if (
        modified &&
        modified.length <= 100 &&
        !Number.isNaN(Date.parse(modified))
      ) {
        res.setHeader("Last-Modified", modified);
      }
      res.setHeader(
        "Content-Disposition",
        contentDisposition(
          title,
          inferExtension({
            urls: [target.href, upstream.url.href, resp.url].filter(Boolean),
            contentDisposition: resp.headers.get("content-disposition"),
            contentType: type,
          }),
        ),
      );

      // Once per download, not for every resumed range
      if (req.method !== "HEAD" && (!range || /^bytes=0-$/.test(range))) {
        recordAudit(opts.db, {
          kind: "room.download",
          actorId: typeof user.id === "string" ? user.id : null,
          roomId: room.roomId,
          ip: req.ip ?? null,
          detail: title ?? "a video",
        });
      }

      if (req.method === "HEAD" || !resp.body) {
        await discard(resp);
        res.end();
        return;
      }
      try {
        await pipeline(
          Readable.fromWeb(
            resp.body as import("node:stream/web").ReadableStream,
          ),
          res,
        );
      } catch {
        // The person cancelled, or upstream broke off mid-file: the browser shows the download as failed
        ac.abort();
        res.destroy();
      }
    },
  );

  return router;
}

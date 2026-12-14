// Static server for the e2e video fixtures (a separate origin, like a real video host).
// Supports Range requests and one test hook: a request with the header
// `x-e2e-throttle: <token>:<bytes>` gets only the first <bytes> of the file, then the
// rest is held back until `GET /__release?token=<token>`, so one browser can be made
// to stall while the others keep playing. `?nocors` serves a file without CORS headers
// (a video host that doesn't allow other sites to read its files).
// It also fakes the Cinemeta and Kitsu catalogs under /cinemeta and /kitsu for Pick together, and IntroDB's
// /segments under /introdb (tt9000101: an intro at 0:03–0:40 and credits at the end; anything else: nothing)
// (e2e/serve.ts points CINEMETA_URL / KITSU_URL here), so no test reaches the real addons.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const port = Number(process.env.E2E_MEDIA_PORT ?? 18573);
const dir = path.join(import.meta.dirname, "fixtures");
const released = new Set<string>();

/** A small fixed catalog: every movie list (any genre) has the same few films, so two people's decks overlap */
const FAKE_MOVIES = [
  ["tt9000001", "Harbor Lights", 2019, ["Drama", "Romance"]],
  ["tt9000002", "The Long Orbit", 2021, ["Sci-Fi", "Adventure"]],
  ["tt9000003", "Pocket Thieves", 2017, ["Comedy", "Crime"]],
  ["tt9000004", "Night Garden", 2022, ["Mystery", "Thriller"]],
] as const;

function fakeCatalog(pathname: string): unknown {
  if (
    /^\/cinemeta\/catalog\/movie\/top(\/genre=[^/]+)?\.json$/.test(pathname)
  ) {
    return {
      metas: FAKE_MOVIES.map(([id, name, year, genres]) => ({
        id,
        type: "movie",
        name,
        releaseInfo: String(year),
        genres,
        imdbRating: "7.4",
        runtime: "104 min",
        description: `${name}: a film made up for the e2e tests.`,
      })),
    };
  }
  if (/^\/(cinemeta|kitsu)\/catalog\//.test(pathname)) {
    return { metas: [] };
  }
  return null;
}

/** IntroDB's /segments answer for the e2e episode */
function fakeIntroDb(url: URL): unknown {
  if (url.pathname !== "/introdb/segments") {
    return null;
  }
  const known = url.searchParams.get("imdb_id") === "tt9000101";
  const seg = (start: number, end: number) => ({
    start_sec: start,
    end_sec: end,
    start_ms: start * 1000,
    end_ms: end * 1000,
    confidence: 1,
    submission_count: 1,
  });
  return {
    imdb_id: url.searchParams.get("imdb_id"),
    intro: known ? seg(3, 40) : null,
    recap: null,
    outro: known ? seg(570, 600) : null,
    post_credits: null,
    no_intro: false,
    no_recap: false,
    no_outro: false,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!url.searchParams.has("nocors")) {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("access-control-expose-headers", "*");
  }
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (url.pathname === "/__release") {
    released.add(url.searchParams.get("token") ?? "");
    res.end("ok");
    return;
  }
  const catalog = fakeCatalog(url.pathname) ?? fakeIntroDb(url);
  if (catalog) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(catalog));
    return;
  }
  if (url.pathname === "/ping") {
    res.end("ok");
    return;
  }
  const file = path.join(dir, path.basename(url.pathname));
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    res.statusCode = 404;
    res.end();
    return;
  }
  let start = 0;
  let end = stat.size - 1;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? "");
  if (range) {
    if (range[1]) start = Number(range[1]);
    if (range[2]) end = Math.min(Number(range[2]), end);
    if (start > end) {
      res.statusCode = 416;
      res.setHeader("content-range", `bytes */${stat.size}`);
      res.end();
      return;
    }
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${stat.size}`);
  }
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("content-type", "video/webm");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", end - start + 1);
  const data = fs.readFileSync(file).subarray(start, end + 1);

  // Only the <video> element's own requests are held, not the app's probes (fetch)
  console.log(
    req.method,
    url.pathname,
    req.headers.range,
    req.headers["sec-fetch-dest"],
    req.headers["x-e2e-throttle"],
  );
  const throttle =
    req.headers["sec-fetch-dest"] === "video"
      ? String(req.headers["x-e2e-throttle"] ?? "")
      : "";
  const [token, limitText] = throttle.split(":");
  const limit = Number(limitText);
  // Reads of the file's tail (the WebM index) are never held, so the player can open the file
  const tail = stat.size - 16 * 1024;
  if (
    !token ||
    !limit ||
    released.has(token) ||
    start >= tail ||
    start + data.length <= limit
  ) {
    res.end(data);
    return;
  }
  // Send what's below the limit, then wait for the release
  const head = Math.max(0, limit - start);
  res.write(data.subarray(0, head));
  while (!released.has(token) && !res.destroyed) {
    await new Promise((r) => setTimeout(r, 100));
  }
  res.end(data.subarray(head));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`e2e media server on :${port}`);
});

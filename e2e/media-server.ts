// Static server for the e2e video fixtures (a separate origin, like a real video host).
// Supports Range requests and one test hook: a request with the header
// `x-e2e-throttle: <token>:<bytes>` gets only the first <bytes> of the file, then the
// rest is held back until `GET /__release?token=<token>`, so one browser can be made
// to stall while the others keep playing. `?nocors` serves a file without CORS headers
// (a video host that doesn't allow other sites to read its files).
// It also fakes the Cinemeta and Kitsu catalogs and metadata under /cinemeta and /kitsu (Pick together, Home's
// Explore and its detail modal; their art comes from /img/), and IntroDB's
// /segments under /introdb (tt9000101: an intro at 0:03–0:40 and credits at the end; anything else: nothing)
// (e2e/serve.ts points CINEMETA_URL / KITSU_URL here), so no test reaches the real addons.
// And a fake AIOStreams addon under /aio/<config>/ (see fakeAioStreams), HLS and DASH (/stream/master.m3u8,
// /stream/stream.mpd: 60 s of VP9 + Opus, the same segments) and a live HLS stream (/live.m3u8?t0=<ms>).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { AIO_SECRET } from "./env.ts";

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

/** Home's Explore only (Pick together's default lists stay the four films): Cinemeta's rated series, Kitsu's anime */
const FAKE_SERIES = [
  ["tt9000201", "Signal Lost", 2020, ["Sci-Fi", "Drama"]],
  ["tt9000202", "Quiet Street", 2023, ["Crime", "Mystery"]],
] as const;
const FAKE_ANIME = [
  ["kitsu:900001", "Star Harbor", 2021, ["Adventure", "Fantasy"]],
  ["kitsu:900002", "Lantern Club", 2024, ["Comedy"]],
] as const;

/**
 * E2E_FULL_CATALOG=1 (screenshots, not the tests): every list has two dozen made-up titles, so Home looks lived in.
 */
const FULL = process.env.E2E_FULL_CATALOG === "1";
const GENRES = [
  "Action",
  "Comedy",
  "Drama",
  "Sci-Fi",
  "Thriller",
  "Fantasy",
  "Crime",
  "Romance",
];
const WORDS = [
  "Amber",
  "Northern",
  "Silent",
  "Paper",
  "Glass",
  "Hollow",
  "Velvet",
  "Iron",
  "Last",
  "Midnight",
  "Wild",
  "Golden",
];
const NOUNS = [
  "Coast",
  "Season",
  "Signal",
  "Kingdom",
  "Engine",
  "Letters",
  "Orchard",
  "Divide",
  "Tide",
  "Circuit",
  "Harvest",
  "Hour",
];
function generated(prefix: string, n: number, offset: number) {
  return Array.from({ length: n }, (_, i) => {
    const k = i + offset;
    const id = prefix === "kitsu" ? `kitsu:${910000 + k}` : `tt${9100000 + k}`;
    return [
      id,
      `${WORDS[k % WORDS.length]} ${NOUNS[(k * 5) % NOUNS.length]}`,
      2000 + (k % 25),
      [GENRES[k % GENRES.length], GENRES[(k + 3) % GENRES.length]],
    ] as const;
  });
}

type Fake = readonly [string, string, number, readonly string[]];
const img = (kind: string, id: string) =>
  `http://127.0.0.1:${port}/img/${kind}/${encodeURIComponent(id)}.svg`;
const toMeta = (type: string, [id, name, year, genres]: Fake, i = 0) => ({
  id,
  type,
  name,
  releaseInfo: String(year),
  genres,
  imdbRating: (6.4 + ((i * 7) % 25) / 10).toFixed(1),
  runtime: type === "movie" ? "104 min" : "45 min",
  description: `${name}: a ${type === "movie" ? "film" : "show"} made up for the e2e tests.`,
  poster: img("poster", id),
  background: img("bg", id),
  ...(i === 0 ? { logo: img("logo", id) } : {}),
});

function fakeCatalog(pathname: string): unknown {
  // Pick together's lists (and Explore's popular movies): the same four films for any genre
  if (
    /^\/cinemeta\/catalog\/movie\/top(\/genre=[^/&]+)?\.json$/.test(pathname)
  ) {
    return {
      metas: [...FAKE_MOVIES, ...(FULL ? generated("tt", 20, 0) : [])].map(
        (m, i) => {
          const meta = toMeta("movie", m, i);
          return { ...meta, imdbRating: "7.4" };
        },
      ),
    };
  }
  const list = pathname.match(
    /^\/(cinemeta|kitsu)\/catalog\/(movie|series|anime)\/([a-zA-Z-]+)(?:\/([^/]+))?\.json$/,
  );
  if (list) {
    const [, , type, catalog, extra = ""] = list;
    // One page per list
    if (/(^|&)skip=[1-9]/.test(extra)) {
      return { metas: [] };
    }
    let items: Fake[] = [];
    const search = extra.match(/(?:^|&)search=([^&]+)/);
    if (search) {
      // Title search: the fakes of that type whose name has the query
      const q = decodeURIComponent(search[1]).toLowerCase();
      const pool: readonly Fake[] =
        type === "movie"
          ? FAKE_MOVIES
          : type === "series"
            ? FAKE_SERIES
            : FAKE_ANIME;
      return {
        metas: pool
          .filter((m) => m[1].toLowerCase().includes(q))
          .map((m, i) => toMeta(type, m, i + 1)),
      };
    }
    if (type === "movie" && catalog === "imdbRating") {
      items = [...FAKE_MOVIES];
    } else if (type === "series" && catalog === "imdbRating") {
      items = [...FAKE_SERIES];
    } else if (
      type === "anime" &&
      catalog !== "kitsu-anime-popular" &&
      catalog !== "kitsu-anime-list"
    ) {
      items = [...FAKE_ANIME];
    }
    if (FULL && !/search=/.test(extra)) {
      const offset = { movie: 30, series: 60, anime: 90 }[type] ?? 0;
      items = [
        ...items,
        ...generated(
          type === "anime" ? "kitsu" : "tt",
          22,
          offset + catalog.length,
        ),
      ];
    }
    return { metas: items.map((m, i) => toMeta(type, m, i + 1)) };
  }
  const meta = pathname.match(
    /^\/(cinemeta|kitsu)\/meta\/(movie|series|anime)\/([^/]+)\.json$/,
  );
  if (meta) {
    const [, , type, id] = meta;
    const all: Fake[] = [
      ...FAKE_MOVIES,
      ...FAKE_SERIES,
      ...FAKE_ANIME,
      ...generated("tt", 120, 0),
      ...generated("kitsu", 120, 0),
    ];
    const found = all.find((m) => m[0] === decodeURIComponent(id));
    if (!found) {
      return { meta: null };
    }
    const base = toMeta(type, found, 0);
    const videos =
      type === "movie"
        ? []
        : [1, 2].flatMap((season) =>
            [1, 2, 3, 4].map((episode) => ({
              id:
                type === "anime"
                  ? `${found[0]}:${(season - 1) * 4 + episode}`
                  : `${found[0]}:${season}:${episode}`,
              season,
              episode,
              name: `Episode ${episode} of season ${season}`,
              released: "2021-01-01T00:00:00.000Z",
            })),
          );
    return { meta: { ...base, videos } };
  }
  if (/^\/(cinemeta|kitsu)\//.test(pathname)) {
    return { metas: [] };
  }
  return null;
}

/** Made-up art for the fake catalog: a poster, a wide background or a logo, coloured from the id */
function fakeImage(pathname: string): string | null {
  const m = pathname.match(/^\/img\/(poster|bg|logo)\/(.+)\.svg$/);
  if (!m) {
    return null;
  }
  const [, kind, raw] = m;
  const id = decodeURIComponent(raw);
  let h = 0;
  for (const c of id) {
    h = (h * 31 + c.charCodeAt(0)) % 360;
  }
  const title =
    [
      ...FAKE_MOVIES,
      ...FAKE_SERIES,
      ...FAKE_ANIME,
      ...generated("tt", 120, 0),
      ...generated("kitsu", 120, 0),
    ].find((f) => f[0] === id)?.[1] ?? id;
  if (kind === "logo") {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="160"><text x="0" y="110" font-family="Georgia, serif" font-size="96" font-weight="700" fill="#f4efe6">${title}</text></svg>`;
  }
  const [w, hgt] = kind === "poster" ? [300, 450] : [1280, 720];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hgt}" viewBox="0 0 ${w} ${hgt}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="hsl(${h} 55% 42%)"/><stop offset="1" stop-color="hsl(${(h + 60) % 360} 45% 14%)"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${w * 0.72}" cy="${hgt * 0.35}" r="${Math.min(w, hgt) * 0.28}" fill="hsl(${(h + 30) % 360} 70% 70% / 0.35)"/>
  ${kind === "poster" ? `<text x="20" y="${hgt - 30}" font-family="sans-serif" font-size="24" fill="#fff">${id}</text>` : ""}
</svg>`;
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

/**
 * AIOStreams' stream lookups for the fake catalog: a 1080p and a 720p release of everything, except "Quiet Street",
 * which only has its first episode. The playback links carry a made-up credential and redirect to the file, like the
 * real ones do; no page may ever show them.
 */
function fakeAioStreams(pathname: string): unknown {
  const m = pathname.match(
    /^\/aio\/([^/]+)\/stream\/(movie|series|anime)\/([^/]+)\.json$/,
  );
  if (!m || m[1] !== AIO_SECRET) {
    return null;
  }
  const id = decodeURIComponent(m[3]);
  const [base, season, episode] = id.split(":");
  const title = [...FAKE_MOVIES, ...FAKE_SERIES].find(
    (f) => f[0] === base,
  )?.[1];
  if (!title || (base === "tt9000202" && episode !== "1")) {
    return { streams: [] };
  }
  const code = episode
    ? `.S${season.padStart(2, "0")}E${episode.padStart(2, "0")}`
    : "";
  return {
    streams: ["1080p", "720p"].map((res) => {
      const filename = `${title.replace(/ /g, ".")}${code}.${res}.WEB-DL.VP9.Opus-E2E.webm`;
      return {
        name: `Fake ${res}`,
        description: `🎬 ${title}\n🎥 WEB-DL 🎞️ VP9\n🎧 Opus\n📦 1.2 GB\n⚡ Ready (TB)\n📄 ${filename}`,
        url: `http://127.0.0.1:${port}/api/v1/debrid/playback/${AIO_SECRET}/${encodeURIComponent(id)}/${filename}`,
        behaviorHints: { bingeGroup: `e2e|${res}`, filename },
      };
    }),
  };
}

/** A live HLS playlist (video only): the last 24 s of a stream that started at `t0`, from the /stream segments */
function livePlaylist(t0: number) {
  const SEGMENT = 4;
  const COUNT = 15;
  const next = Math.floor((Date.now() - t0) / 1000 / SEGMENT);
  const first = Math.max(0, next - 6);
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    `#EXT-X-TARGETDURATION:${SEGMENT}`,
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${Math.ceil(first / COUNT)}`,
    '#EXT-X-MAP:URI="/stream/init-0.m4s"',
  ];
  for (let n = first; n < next; n++) {
    if (n > 0 && n % COUNT === 0) {
      lines.push("#EXT-X-DISCONTINUITY");
    }
    lines.push(`#EXTINF:${SEGMENT},`, `/stream/0-${(n % COUNT) + 1}.m4s`);
  }
  return lines.join("\n") + "\n";
}

const TYPES: Record<string, string> = {
  ".webm": "video/webm",
  ".m4s": "video/iso.segment",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".mpd": "application/dash+xml",
  ".srt": "text/plain; charset=utf-8",
};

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
  const svg = fakeImage(url.pathname);
  if (svg) {
    res.setHeader("content-type", "image/svg+xml");
    res.end(svg);
    return;
  }
  if (url.pathname === "/live.m3u8") {
    res.setHeader("content-type", TYPES[".m3u8"]);
    res.setHeader("cache-control", "no-store");
    res.end(livePlaylist(Number(url.searchParams.get("t0"))));
    return;
  }
  // An AIOStreams playback link: on to the "debrid CDN", a file of its own per link
  const playback = url.pathname.match(
    /^\/api\/v1\/debrid\/playback\/[^/]+\/(.+)$/,
  );
  if (playback) {
    res.statusCode = 307;
    res.setHeader("location", `/short.webm?${encodeURIComponent(playback[1])}`);
    res.end();
    return;
  }
  const catalog =
    fakeCatalog(url.pathname) ??
    fakeIntroDb(url) ??
    fakeAioStreams(url.pathname);
  if (catalog) {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(catalog));
    return;
  }
  if (url.pathname === "/ping") {
    res.end("ok");
    return;
  }
  const file = path.join(
    dir,
    url.pathname.startsWith("/stream/") ? "stream" : "",
    path.basename(url.pathname),
  );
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
  res.setHeader(
    "content-type",
    TYPES[path.extname(file)] ?? "application/octet-stream",
  );
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", end - start + 1);
  const data = fs.readFileSync(file).subarray(start, end + 1);

  // Only the <video> element's own requests are held, not the app's probes (fetch)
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

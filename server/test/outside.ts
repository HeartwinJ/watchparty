// The outside world for scenario tests: every request the server makes with the global fetch is answered here, so the
// real clients (addons, SponsorBlock, IntroDB, …) run, parsers and caches included. `serve` answers a site, `hold` keeps
// it waiting until the test says so, `down` makes it fail. Nothing reaches the network.
//
// Call `outsideWorld()` before startApp and pass OUTSIDE_CONFIG (or parts of it). With the fake clock, the requests'
// own timeouts run on it too.
import { vi } from "vitest";

const AIO = "https://aio.example.com";
/** The "credential" in the manifest URL: must never show up anywhere */
export const AIO_SECRET = "CONFIGSECRET";

export const SITES = {
  aio: `${AIO}/stremio/u/${AIO_SECRET}/stream/`,
  cinemeta: "https://cinemeta.example.com",
  kitsu: "https://kitsu.example.com",
  sponsorBlock: "https://sponsorblock.example.com",
  introDb: "https://introdb.example.com",
  theIntroDb: "https://theintrodb.example.com",
};

/** Every integration on, at the fake sites (mirrors, so nothing goes through the SSRF guard's own connections) */
export const OUTSIDE_CONFIG = {
  AIOSTREAMS_MANIFEST_URL: `${AIO}/stremio/u/${AIO_SECRET}/manifest.json`,
  CINEMETA_URL: SITES.cinemeta,
  KITSU_URL: SITES.kitsu,
  SPONSORBLOCK_URL: SITES.sponsorBlock,
  INTRODB_URL: SITES.introDb,
  THEINTRODB_URL: SITES.theIntroDb,
};

/** JSON, an HTTP error status, a Response, or a function of the URL returning one of them (undefined = 404) */
type Answer =
  object | number | Response | ((url: string) => object | number | undefined);

const toResponse = (answer: Answer, url: string): Response => {
  const a = typeof answer === "function" ? answer(url) : answer;
  if (a instanceof Response) {
    return a.clone();
  }
  return typeof a === "object"
    ? Response.json(a)
    : new Response("upstream says no", { status: a ?? 404 });
};

interface Site {
  prefix: string;
  answer: Answer | "down" | null;
  waiting: (() => void)[];
}

export class Outside {
  /** Every URL requested, oldest first */
  readonly requests: string[] = [];
  private sites: Site[] = [];
  private before = globalThis.fetch;

  constructor() {
    globalThis.fetch = ((input, init) =>
      this.request(String(input), init)) as typeof fetch;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const ac = new AbortController();
      // setTimeout of the moment, so that it's the fake one under a fake clock
      const timer = setTimeout(
        () => ac.abort(new DOMException("timed out", "TimeoutError")),
        ms,
      );
      (timer as { unref?: () => void }).unref?.();
      return ac.signal;
    });
  }

  /** Answers requests whose URL starts with `prefix` (later calls replace earlier ones, longer prefixes win) */
  serve(prefix: string, answer: Answer) {
    return this.set(prefix, answer);
  }

  /** The site can't be reached */
  down(prefix: string) {
    return this.set(prefix, "down");
  }

  /** Keeps requests waiting until the site is served (or taken down), or the request times out */
  hold(prefix: string) {
    return this.set(prefix, null);
  }

  /** What was asked of a site, without the prefix */
  asked(prefix: string): string[] {
    return this.requests
      .filter((u) => u.startsWith(prefix))
      .map((u) => u.slice(prefix.length));
  }

  forget() {
    this.requests.length = 0;
  }

  close() {
    globalThis.fetch = this.before;
    vi.mocked(AbortSignal.timeout).mockRestore?.();
  }

  private set(prefix: string, answer: Site["answer"]) {
    const site = this.sites.find((s) => s.prefix === prefix);
    if (!site) {
      this.sites.push({ prefix, answer, waiting: [] });
      this.sites.sort((a, b) => b.prefix.length - a.prefix.length);
      return;
    }
    site.answer = answer;
    if (answer !== null) {
      site.waiting.splice(0).forEach((go) => go());
    }
  }

  private async request(url: string, init?: RequestInit): Promise<Response> {
    this.requests.push(url);
    const site = this.sites.find((s) => url.startsWith(s.prefix));
    if (!site) {
      // Like the real one: the reason isn't in the message
      throw new TypeError("fetch failed");
    }
    if (site.answer === null) {
      await new Promise<void>((resolve, reject) => {
        site.waiting.push(resolve);
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal!.reason),
        );
      });
    }
    if (site.answer === "down" || site.answer === null) {
      throw new TypeError("fetch failed");
    }
    return toResponse(site.answer, url);
  }
}

export const outsideWorld = () => new Outside();

// --- A small catalog ---

export const SHOW_ID = "tt0903747";
/** A show with two seasons of three episodes; the last one hasn't aired */
export const SHOW = {
  id: SHOW_ID,
  type: "series",
  name: "Example Show",
  imdb_id: SHOW_ID,
  poster: "https://images.example/show.jpg",
  genres: ["Drama"],
  releaseInfo: "2008–",
  videos: [1, 2].flatMap((season) =>
    [1, 2, 3].map((episode) => ({
      id: `${SHOW_ID}:${season}:${episode}`,
      season,
      episode,
      name: `Part ${season}.${episode}`,
      released:
        season === 2 && episode === 3
          ? "2099-01-01T00:00:00.000Z"
          : "2010-01-01T00:00:00.000Z",
      thumbnail: `https://images.example/${season}x${episode}.jpg`,
    })),
  ),
};

export const episodeMeta = (season: number, episode: number): VideoMeta => ({
  source: "aiostreams",
  type: "series",
  id: `${SHOW_ID}:${season}:${episode}`,
  imdbId: SHOW_ID,
  season,
  episode,
  title: SHOW.name,
  episodeTitle: `Part ${season}.${episode}`,
  poster: SHOW.poster,
  bingeGroup: "web-1080p",
});

/** AIOStreams' answer for an id: one stream that plays as it is, whose link holds a (fake) credential */
export const streamsFor = (id: string) => ({
  streams: [
    {
      name: "FHD",
      description: "🎞️ AVC\n🎧 AAC 🔊 2.0\n📦 1.6 GB",
      url: playbackUrl(id),
      behaviorHints: {
        bingeGroup: "web-1080p",
        filename: "Example.1080p.WEB-DL.x264.AAC.mp4",
        videoSize: 1_634_872_655,
      },
    },
  ],
});
export const playbackUrl = (id: string) =>
  `${AIO}/api/v1/debrid/playback/STREAMSECRET/${id.replaceAll(":", "-")}.mp4`;

/** The catalog and AIOStreams, answering for SHOW */
export function serveShow(outside: Outside) {
  outside.serve(SITES.cinemeta, (url) =>
    url.endsWith(`/meta/series/${SHOW_ID}.json`) ? { meta: SHOW } : undefined,
  );
  outside.serve(SITES.aio, (url) =>
    streamsFor(
      decodeURIComponent(url.slice(url.lastIndexOf("/") + 1)).replace(
        /\.json$/,
        "",
      ),
    ),
  );
}

/** One film of a catalog list */
export const film = (
  n: number,
  genres: string[] = ["Drama"],
  more: object = {},
) => ({
  id: `tt900000${n}`,
  type: "movie",
  name: `Film ${n}`,
  releaseInfo: "2001",
  poster: `https://images.example/film-${n}.jpg`,
  genres,
  ...more,
});

/** Cinemeta's popular list of a type, and of one genre if given */
export const popular = (type: "movie" | "series", genre?: string) =>
  `${SITES.cinemeta}/catalog/${type}/top${genre ? `/genre=${genre}` : ""}.json`;

import dns from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertPublicUrl,
  isPrivateIP,
  publicLookup,
  safeFetch,
} from "./ssrf.ts";

/** Every refused range: its first and last address, and the public neighbours on both sides (null: none) */
const RANGES: [
  name: string,
  first: string,
  last: string,
  before: string | null,
  after: string | null,
][] = [
  ["this network", "0.0.0.0", "0.255.255.255", null, "1.0.0.0"],
  ["10/8", "10.0.0.0", "10.255.255.255", "9.255.255.255", "11.0.0.0"],
  ["CGNAT", "100.64.0.0", "100.127.255.255", "100.63.255.255", "100.128.0.0"],
  ["loopback", "127.0.0.0", "127.255.255.255", "126.255.255.255", "128.0.0.0"],
  [
    "link-local",
    "169.254.0.0",
    "169.254.255.255",
    "169.253.255.255",
    "169.255.0.0",
  ],
  ["172.16/12", "172.16.0.0", "172.31.255.255", "172.15.255.255", "172.32.0.0"],
  ["192.0.0/24", "192.0.0.0", "192.0.0.255", "191.255.255.255", "192.0.1.0"],
  [
    "6to4 relays",
    "192.88.99.0",
    "192.88.99.255",
    "192.88.98.255",
    "192.88.100.0",
  ],
  [
    "192.168/16",
    "192.168.0.0",
    "192.168.255.255",
    "192.167.255.255",
    "192.169.0.0",
  ],
  [
    "benchmarks",
    "198.18.0.0",
    "198.19.255.255",
    "198.17.255.255",
    "198.20.0.0",
  ],
  ["multicast", "224.0.0.0", "239.255.255.255", "223.255.255.255", null],
  ["reserved", "240.0.0.0", "255.255.255.255", null, null],
  [
    "NAT64 inside a network",
    "64:ff9b:1::",
    "64:ff9b:1:ffff:ffff:ffff:ffff:ffff",
    "64:ff9b:0:ffff:ffff:ffff:ffff:ffff",
    "64:ff9b:2::",
  ],
  [
    "unique local",
    "fc00::",
    "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    "fbff:ffff::",
    "fe00::",
  ],
  [
    "link-local v6",
    "fe80::",
    "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    "fe7f:ffff::",
    null,
  ],
  [
    "site-local v6",
    "fec0::",
    "feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    null,
    null,
  ],
  [
    "multicast v6",
    "ff00::",
    "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    null,
    null,
  ],
];

/** Ways to write an IPv4 address inside an IPv6 one; the last column is the same address in hex groups */
const hexPair = (v4: string) => {
  const [a, b, c, d] = v4.split(".").map(Number);
  return [(a << 8) | b, (c << 8) | d].map((n) => n.toString(16)).join(":");
};
const EMBEDDED: [name: string, wrap: (v4: string) => string[]][] = [
  [
    "IPv4-mapped",
    (v4) => [
      `::ffff:${v4}`,
      `::FFFF:${hexPair(v4)}`,
      `0:0:0:0:0:ffff:${hexPair(v4)}`,
      `0000:0000:0000:0000:0000:ffff:${v4}`,
    ],
  ],
  ["IPv4-compatible", (v4) => [`::${v4}`, `0:0:0:0:0:0:${hexPair(v4)}`]],
  ["IPv4-translated", (v4) => [`::ffff:0:${v4}`, `::ffff:0:${hexPair(v4)}`]],
  ["NAT64", (v4) => [`64:ff9b::${v4}`, `0064:FF9B::${hexPair(v4)}`]],
  [
    "6to4",
    (v4) => [
      `2002:${hexPair(v4)}::`,
      `2002:${hexPair(v4)}:1:2:3:4:5`,
      `2002:${hexPair(v4)}::1`,
    ],
  ],
];
const PUBLIC_V4 = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1"];
const PRIVATE_V4 = RANGES.filter(([, first]) => !first.includes(":")).flatMap(
  ([, first, last]) => [first, last],
);

describe("isPrivateIP", () => {
  it.each(RANGES)("refuses all of %s", (_name, first, last, before, after) => {
    expect([first, isPrivateIP(first)]).toEqual([first, true]);
    expect([last, isPrivateIP(last)]).toEqual([last, true]);
    for (const neighbour of [before, after]) {
      if (neighbour) {
        expect([neighbour, isPrivateIP(neighbour)]).toEqual([neighbour, false]);
      }
    }
  });

  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "::",
    "fc00::1",
    "fd00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
  ])("refuses %s", (ip) => {
    expect(isPrivateIP(ip)).toBe(true);
  });

  it.each([
    ...PUBLIC_V4,
    "2606:4700:4700::1111",
    "2a00:1450:4001:81b::200e",
    "2001:4860:4860:0:0:0:0:8888",
    // Ends in what would be a private address, without standing for one
    "2606:4700::7f00:1",
    "2606:4700::10.0.0.1",
    "2003:7f00:1::",
  ])("allows %s", (ip) => {
    expect(isPrivateIP(ip)).toBe(false);
  });

  it.each(EMBEDDED)(
    "%s addresses count as the IPv4 they stand for",
    (_name, wrap) => {
      const wrong = [
        ...PRIVATE_V4.flatMap(wrap).filter((ip) => !isPrivateIP(ip)),
        ...PUBLIC_V4.flatMap(wrap).filter((ip) => isPrivateIP(ip)),
      ];
      expect(wrong).toEqual([]);
    },
  );

  it.each(["not-an-ip", "", "127.1", "0x7f.0.0.1", "[::1]"])(
    "fails closed for %j, which isn't an address",
    (ip) => {
      expect(isPrivateIP(ip)).toBe(true);
    },
  );
});

describe("assertPublicUrl", () => {
  it.each([
    "https://example.com/video.mp4",
    "http://93.184.216.34:8080/",
    "https://[2606:4700:4700::1111]/",
    "https://localhost.example.com/",
  ])("accepts %s", (url) => {
    expect(assertPublicUrl(url).href).toBe(url);
  });

  it.each([
    "file:///etc/passwd",
    "ftp://example.com/x",
    "data:text/plain,x",
    "http://localhost:8080/",
    "http://LOCALHOST/",
    "http://foo.localhost/",
    "http://127.0.0.1/",
    // Forms the URL parser turns into 127.0.0.1
    "http://2130706433/",
    "http://0x7f.1/",
    "http://0177.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[2002:7f00:1::]/",
    "http://user:pw@10.0.0.1/",
    "http://169.254.169.254/latest/meta-data",
  ])("rejects %s", (url) => {
    expect(() => assertPublicUrl(url)).toThrow();
  });
});

describe("safeFetch", () => {
  const fetchMock =
    vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>();
  let lookup: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    lookup = vi
      .spyOn(dns.promises, "lookup")
      .mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches a public URL without following redirects automatically", async () => {
    fetchMock.mockResolvedValue(new Response("ok"));
    const resp = await safeFetch("https://cdn.example.com/a.m3u8", {
      headers: { A: "1" },
    });
    expect(await resp.text()).toBe("ok");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://cdn.example.com/a.m3u8");
    expect(init).toMatchObject({ redirect: "manual", headers: { A: "1" } });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(lookup).toHaveBeenCalledWith("cdn.example.com", { all: true });
  });

  it("refuses hostnames that resolve to a private address", async () => {
    lookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ] as never);
    await expect(safeFetch("https://evil.example.com/")).rejects.toThrow(
      "Blocked address 10.0.0.5",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["public first", ["93.184.216.34", "127.0.0.1"]],
    ["private first", ["127.0.0.1", "93.184.216.34"]],
    ["IPv6 among public IPv4", ["93.184.216.34", "1.1.1.1", "::1"]],
    ["an embedded private address", ["93.184.216.34", "64:ff9b::a9fe:a9fe"]],
    ["only private", ["192.168.1.1"]],
  ])("refuses a name with mixed answers: %s", async (_name, ips) => {
    lookup.mockResolvedValue(ips.map((address) => ({ address })) as never);
    await expect(safeFetch("https://evil.example.com/")).rejects.toThrow(
      "Blocked address",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("doesn't resolve IP literals", async () => {
    fetchMock.mockResolvedValue(new Response("ok"));
    await safeFetch("https://93.184.216.34/");
    expect(lookup).not.toHaveBeenCalled();
  });

  it("follows up to 3 redirects, re-checking each target", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "/b" } }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: { location: "https://other.example.com/c" },
        }),
      )
      .mockResolvedValueOnce(new Response("done"));
    const resp = await safeFetch("https://cdn.example.com/a");
    expect(await resp.text()).toBe("done");
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual([
      "https://cdn.example.com/a",
      "https://cdn.example.com/b",
      "https://other.example.com/c",
    ]);
  });

  it.each([
    ["http://169.254.169.254/latest", "Blocked address"],
    ["http://[::ffff:10.0.0.1]/", "Blocked address"],
    ["http://localhost/", "Blocked host"],
    ["file:///etc/passwd", "Unsupported protocol"],
  ])("refuses a redirect to %s", async (location, message) => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location } }),
    );
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      message,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a name that resolves to a private address", async () => {
    lookup.mockImplementation((async (host: string) => [
      { address: host === "cdn.example.com" ? "93.184.216.34" : "10.0.0.5" },
    ]) as never);
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://internal.example.com/" },
      }),
    );
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      "Blocked address 10.0.0.5",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after too many redirects", async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(null, { status: 302, headers: { location: "/loop" } }),
    );
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      "Too many redirects",
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("throws on HTTP errors and oversized responses", async () => {
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 404 }));
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      "HTTP 404",
    );
    // A 3xx without a Location is an error too
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      "HTTP 304",
    );
    fetchMock.mockResolvedValueOnce(
      new Response("x", {
        headers: { "content-length": String(51 * 1024 * 1024) },
      }),
    );
    await expect(safeFetch("https://cdn.example.com/a")).rejects.toThrow(
      "Response too large",
    );
  });

  it("can allow bigger responses and extra statuses (the video download)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("x", {
        headers: { "content-length": String(4 * 1024 * 1024 * 1024) },
      }),
    );
    const big = await safeFetch("https://cdn.example.com/a", undefined, {
      maxContentLength: Infinity,
    });
    expect(big.status).toBe(200);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 416 }));
    const unsatisfiable = await safeFetch(
      "https://cdn.example.com/a",
      undefined,
      { allowStatus: [416] },
    );
    expect(unsatisfiable.status).toBe(416);
  });

  it("keeps a caller's abort signal", async () => {
    fetchMock.mockResolvedValue(new Response("ok"));
    const signal = new AbortController().signal;
    await safeFetch("https://cdn.example.com/a", { signal });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(signal);
  });

  it("refuses non-public URLs before any lookup", async () => {
    await expect(safeFetch("http://127.0.0.1/")).rejects.toThrow();
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("safeFetch: bodies without a Content-Length", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const CHUNK = 64 * 1024;
  /** A body without an end, as far as the limits here can tell: bounded, so a missing limit fails at once */
  const stubBody = (chunks: number) => {
    const body = { sent: 0 };
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new ReadableStream({
            pull(c) {
              if (body.sent < chunks) {
                body.sent++;
                c.enqueue(new Uint8Array(CHUNK));
              } else {
                c.close();
              }
            },
          }),
        ),
    );
    return body;
  };
  const get = (maxContentLength?: number) =>
    safeFetch("https://93.184.216.34/", undefined, { maxContentLength });

  it("stops reading past the limit", async () => {
    const body = stubBody(200);
    const resp = await get(10 * CHUNK);
    // Only the length: a failing test would print the whole buffer, which takes gigabytes
    await expect(
      resp.arrayBuffer().then((buffer) => buffer.byteLength),
    ).rejects.toThrow("Response too large");
    expect(body.sent).toBeLessThan(20);
  });

  it("passes a body of exactly the limit on", async () => {
    stubBody(10);
    const resp = await get(10 * CHUNK);
    expect((await resp.arrayBuffer()).byteLength).toBe(10 * CHUNK);
  });

  it("has a limit of 50 MB unless told otherwise", async () => {
    const chunks = (60 * 1024 * 1024) / CHUNK;
    const body = stubBody(chunks);
    const reader = (await get()).body!.getReader();
    // Read without keeping it
    await expect(
      (async () => {
        while (!(await reader.read()).done);
      })(),
    ).rejects.toThrow("Response too large");
    expect(body.sent).toBeLessThan(chunks);
  });

  it("has none for Infinity (the video download)", async () => {
    stubBody(20);
    const resp = await get(Infinity);
    expect((await resp.arrayBuffer()).byteLength).toBe(20 * CHUNK);
  });
});

describe("safeFetch: DNS rebinding", () => {
  afterEach(() => vi.restoreAllMocks());

  // The real fetch and dispatcher against a real local server: only the check before connecting sees a public address
  it("doesn't connect when the name resolves to a private address the second time", async () => {
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      res.end("secret");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    vi.spyOn(dns.promises, "lookup").mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ] as never);
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (e: null, a: unknown) => void,
    ) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as never);
    try {
      const error = await safeFetch(`http://rebind.example.com:${port}/`).catch(
        (e) => e,
      );
      expect(String(error.cause)).toContain("Blocked address 127.0.0.1");
      expect(requests).toBe(0);
    } finally {
      server.close();
    }
  });

  it.each([
    ["public first", ["93.184.216.34", "127.0.0.1"], "Blocked address"],
    ["private first", ["10.0.0.1", "93.184.216.34"], "Blocked address"],
    ["no addresses", [], "Blocked address (none)"],
  ])("refuses the whole answer: %s", (_name, ips, message) => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (e: null, a: unknown) => void,
    ) =>
      cb(
        null,
        ips.map((address) => ({ address, family: 4 })),
      )) as never);
    for (const options of [{}, { all: true }]) {
      const cb = vi.fn();
      publicLookup("mixed.example.com", options, cb);
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0][0].message).toContain(message);
      expect(cb.mock.calls[0][1]).toBe("");
    }
  });

  it("hands public addresses to the connection in the shape it asked for", () => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (e: null, a: unknown) => void,
    ) => cb(null, [{ address: "93.184.216.34", family: 4 }])) as never);
    const one = vi.fn();
    publicLookup("cdn.example.com", {}, one);
    expect(one).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    const all = vi.fn();
    publicLookup("cdn.example.com", { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  it("passes lookup errors on", () => {
    vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (e: Error) => void,
    ) => cb(new Error("ENOTFOUND"))) as never);
    const cb = vi.fn();
    publicLookup("nope.example.com", {}, cb);
    expect(cb.mock.calls[0][0].message).toBe("ENOTFOUND");
  });
});

import dns from "node:dns";
import net from "node:net";
import { Agent } from "undici";

/**
 * Helpers for making server-side requests to URLs that users control.
 * Blocks loopback, private, link-local and other non-public addresses.
 */

const blocked = new net.BlockList();
// IPv4
for (const [net_, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
] as const) {
  blocked.addSubnet(net_, prefix, "ipv4");
}
// IPv6
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6"); // unique local
blocked.addSubnet("fe80::", 10, "ipv6"); // link-local
blocked.addSubnet("fec0::", 10, "ipv6"); // site-local (old)
blocked.addSubnet("64:ff9b:1::", 48, "ipv6"); // NAT64 inside a network
blocked.addSubnet("ff00::", 8, "ipv6"); // multicast

/** The 8 groups of a valid IPv6 address */
function ipv6Groups(ip: string): number[] {
  // A dotted IPv4 at the end is the last two groups
  const hex = ip.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_, a, b, c, d) =>
      `${(Number(a) * 256 + Number(b)).toString(16)}:${(Number(c) * 256 + Number(d)).toString(16)}`,
  );
  const [head, tail] = hex
    .split("::")
    .map((part) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []));
  return tail
    ? [
        ...head,
        ...Array<number>(8 - head.length - tail.length).fill(0),
        ...tail,
      ]
    : head;
}

/**
 * The IPv4 address an IPv6 one stands for, if any: a translator or tunnel on the way would connect to that one.
 * IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), IPv4-translated (::ffff:0:a.b.c.d), NAT64
 * (64:ff9b::a.b.c.d) and 6to4 (2002:aabb:ccdd::).
 */
function embeddedIPv4(ip: string): string | null {
  const g = ipv6Groups(ip);
  const prefix = g.slice(0, 6).join(":");
  let pair: number[];
  if (g[0] === 0x2002) {
    pair = g.slice(1, 3);
  } else if (
    [
      "0:0:0:0:0:0",
      `0:0:0:0:0:${0xffff}`,
      `0:0:0:0:${0xffff}:0`,
      `${0x64}:${0xff9b}:0:0:0:0`,
    ].includes(prefix)
  ) {
    pair = g.slice(6);
  } else {
    return null;
  }
  return pair.flatMap((n) => [n >> 8, n & 255]).join(".");
}

export function isPrivateIP(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    return blocked.check(ip, "ipv4");
  }
  if (family === 6) {
    // Without the zone of a link-local address (fe80::1%eth0)
    const address = ip.split("%")[0];
    const v4 = embeddedIPv4(address);
    return (
      blocked.check(address, "ipv6") ||
      (v4 !== null && blocked.check(v4, "ipv4"))
    );
  }
  // Not an IP at all, fail closed
  return true;
}

/**
 * Throws unless the URL is http(s) and doesn't point at a non-public IP literal or localhost.
 */
export function assertPublicUrl(input: string | URL): URL {
  const url = typeof input === "string" ? new URL(input) : input;
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Unsupported protocol");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new Error("Blocked host");
  }
  if (net.isIP(host) && isPrivateIP(host)) {
    throw new Error("Blocked address");
  }
  return url;
}

const MAX_CONTENT_LENGTH = 50 * 1024 * 1024;

/**
 * dns.lookup for the connection itself: fails when any address isn't public. Checking only before fetch() isn't
 * enough, since fetch() resolves the name again and a hostile DNS server can answer differently (DNS rebinding).
 */
export const publicLookup: net.LookupFunction = (
  hostname,
  options,
  callback,
) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      callback(err, "");
      return;
    }
    const bad = addresses.find((a) => isPrivateIP(a.address));
    if (bad || !addresses.length) {
      callback(new Error(`Blocked address ${bad?.address ?? "(none)"}`), "");
      return;
    }
    if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

/** Connects only to addresses `publicLookup` accepted (IP literals never reach a lookup: see assertPublicUrl) */
const publicAgent = new Agent({ connect: { lookup: publicLookup } });

/** The same response, erroring once its body passes `maxBytes` (a chunked one has no Content-Length to check) */
export function limitBody(resp: Response, maxBytes: number): Response {
  if (!resp.body || !Number.isFinite(maxBytes)) {
    return resp;
  }
  let total = 0;
  const body = resp.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          throw new Error("Response too large");
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers,
  });
}

/**
 * fetch() for user-controlled URLs: refuses non-public addresses (after DNS, again when connecting, and on every
 * redirect, at most 3). Throws on a non-2xx answer (unless its status is in `opts.allowStatus`) or one that says it's
 * bigger than `opts.maxContentLength`; reading the body throws once it passes that (default 50 MB; the video download
 * passes Infinity and streams the body).
 */
export async function safeFetch(
  input: string | URL,
  init?: RequestInit,
  opts: { maxContentLength?: number; allowStatus?: number[] } = {},
): Promise<Response> {
  const maxContentLength = opts.maxContentLength ?? MAX_CONTENT_LENGTH;
  let url = assertPublicUrl(input);
  for (let redirects = 0; redirects <= 3; redirects++) {
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!net.isIP(host)) {
      const addresses = await dns.promises.lookup(host, { all: true });
      const bad = addresses.find((a) => isPrivateIP(a.address));
      if (bad) {
        throw new Error(`Blocked address ${bad.address}`);
      }
    }
    const guarded: RequestInit & { dispatcher: Agent } = {
      ...init,
      redirect: "manual",
      signal: init?.signal ?? AbortSignal.timeout(15000),
      dispatcher: publicAgent,
    };
    const resp = await fetch(url, guarded);
    if (
      resp.status >= 300 &&
      resp.status < 400 &&
      resp.headers.get("location")
    ) {
      if (redirects === 3) {
        throw new Error("Too many redirects");
      }
      url = assertPublicUrl(new URL(resp.headers.get("location")!, url));
      continue;
    }
    if (!resp.ok && !opts.allowStatus?.includes(resp.status)) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const contentLength = Number(resp.headers.get("content-length"));
    if (contentLength > maxContentLength) {
      throw new Error("Response too large");
    }
    return limitBody(resp, maxContentLength);
  }
  throw new Error("Too many redirects");
}

import type { IncomingMessage } from "node:http";

/** Whether `address` may speak for the browser with X-Forwarded-* (Express's compiled "trust proxy" setting) */
export type TrustsProxy = (
  address: string | undefined,
  hops: number,
) => boolean;

/** The first value: what the proxy closest to the browser said */
const first = (header: string | string[] | undefined) =>
  String(header ?? "")
    .split(",")[0]
    .trim();

/** "host:port", with the scheme's default port filled in; null when it isn't a host */
function hostPort(scheme: string, host: string): string | null {
  try {
    const url = new URL(`${scheme}//${host}`);
    return `${url.hostname}:${url.port || (scheme === "https:" ? 443 : 80)}`;
  } catch {
    return null;
  }
}

/**
 * Whether a WebSocket request comes from this app's own pages: browsers always send the Origin of the page that opens
 * it, and nothing else (CORS, a preflight) stops other websites from connecting. Without an Origin it isn't a browser.
 *
 * The Origin has to name the host and port this request was sent to. Behind a proxy (only one the "trust proxy"
 * setting trusts) that's X-Forwarded-Host, or else the Host it passed on, which cloudflared leaves as it was.
 */
export function isOwnOrigin(
  req: Pick<IncomingMessage, "headers" | "socket">,
  trustsProxy: TrustsProxy,
): boolean {
  const { origin } = req.headers;
  if (origin === undefined) {
    return true;
  }
  const scheme = /^https?:(?=\/\/)/.exec(origin)?.[0];
  if (!scheme) {
    // "null" (a sandboxed frame, a file), an extension
    return false;
  }
  const trusted = trustsProxy(req.socket.remoteAddress, 0);
  const forwarded = (name: string) => (trusted ? first(req.headers[name]) : "");
  const host = forwarded("x-forwarded-host") || first(req.headers.host);
  // A Host without a port means the default one of the browser's scheme. Some proxies end HTTPS without saying so:
  // a page on https:// then counts too, but never one on http:// when the request came over HTTPS.
  const secure =
    "encrypted" in req.socket ||
    /^(https|wss)$/i.test(forwarded("x-forwarded-proto"));
  const own = hostPort(secure ? "https:" : scheme, host);
  return (
    own !== null && own === hostPort(scheme, origin.slice(scheme.length + 2))
  );
}

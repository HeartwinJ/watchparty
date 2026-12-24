import crypto from "node:crypto";

/**
 * Signed session tokens for accounts.
 * Format: v2.<userId>.<sessionEpoch>.<expiresAtMs>.<nonce>.<base64url HMAC-SHA256 of the preceding parts>
 * The signature only proves we issued it; the caller still checks that the account exists, isn't disabled and that
 * `epoch` equals the account's current sessionEpoch (bumping it logs the account out everywhere).
 * Tokens from before accounts ("v1") no longer verify, so everyone logs in once more.
 */

export const SESSION_COOKIE = "wp_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface SessionClaims {
  userId: string;
  epoch: number;
}

/** A verified token: `sid` (its nonce) names this one session, so logging out can end just that */
export interface VerifiedSession extends SessionClaims {
  sid: string;
  expiresAt: number;
}

/**
 * The part of an address that rate limits count by: IPv4 whole, IPv6 by its /64, since one connection usually has a
 * whole /64 to pick addresses from.
 */
export function limitKey(ip: string | undefined): string {
  if (!ip) {
    return "unknown";
  }
  // Also IPv4-mapped addresses (::ffff:1.2.3.4)
  const v4 = ip.match(/\d+\.\d+\.\d+\.\d+$/);
  if (v4) {
    return v4[0];
  }
  if (!ip.includes(":")) {
    return ip;
  }
  const [head, tail] = ip.toLowerCase().split("::");
  const start = head ? head.split(":") : [];
  const end = tail ? tail.split(":") : [];
  const zeros = Array<string>(Math.max(0, 8 - start.length - end.length));
  const groups =
    tail === undefined ? start : [...start, ...zeros.fill("0"), ...end];
  return `${groups.slice(0, 4).join(":")}::/64`;
}

function hmac(secret: string, payload: string) {
  return crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
}

export function signSession(
  secret: string,
  claims: SessionClaims,
  now = Date.now(),
  ttlMs = SESSION_TTL_MS,
): string {
  if (!USER_ID_RE.test(claims.userId) || !Number.isSafeInteger(claims.epoch)) {
    throw new Error("invalid session claims");
  }
  const payload = `v2.${claims.userId}.${claims.epoch}.${now + ttlMs}.${crypto.randomBytes(12).toString("base64url")}`;
  return `${payload}.${hmac(secret, payload)}`;
}

/** The token's claims if it's ours and unexpired, else null */
export function verifySession(
  secret: string,
  token: string | undefined,
  now = Date.now(),
): VerifiedSession | null {
  if (!token || token.length > 300) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 6 || parts[0] !== "v2") {
    return null;
  }
  const payload = parts.slice(0, 5).join(".");
  const expected = Buffer.from(hmac(secret, payload));
  const actual = Buffer.from(parts[5]);
  if (
    expected.length !== actual.length ||
    !crypto.timingSafeEqual(expected, actual)
  ) {
    return null;
  }
  const epoch = Number(parts[2]);
  const expiresAt = Number(parts[3]);
  if (
    !USER_ID_RE.test(parts[1]) ||
    !Number.isSafeInteger(epoch) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now
  ) {
    return null;
  }
  return { userId: parts[1], epoch, sid: parts[4], expiresAt };
}

/** Constant-time password comparison (hashing first makes the lengths equal). */
export function checkPassword(input: unknown, expected: string): boolean {
  if (typeof input !== "string" || input.length > 1000) {
    return false;
  }
  const a = crypto.createHash("sha256").update(input).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(header: string | undefined): StringDict {
  const out: StringDict = {};
  if (!header) {
    return out;
  }
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name || Object.hasOwn(out, name)) {
      continue;
    }
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function createRateLimiter(opts: { max: number; windowMs: number }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    /** Record an attempt. Returns false if the key is over the limit. */
    hit(key: string, now = Date.now()): boolean {
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        // Opportunistically drop expired entries so the map can't grow forever
        if (hits.size > 10000) {
          for (const [k, v] of hits) {
            if (v.resetAt <= now) {
              hits.delete(k);
            }
          }
        }
        entry = { count: 0, resetAt: now + opts.windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      return entry.count <= opts.max;
    },
    reset(key: string) {
      hits.delete(key);
    },
    /** Takes one attempt back: it succeeded, and only failures should count. Earlier failures stay. */
    refund(key: string) {
      const entry = hits.get(key);
      if (entry && entry.count > 0) {
        entry.count -= 1;
      }
    },
    /**
     * For limiters that only count failures: whole seconds until the key may try again once it has used up all
     * `max` attempts in the window (0 while it still has attempts left). Doesn't record anything.
     */
    blockedSec(key: string, now = Date.now()): number {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now || entry.count < opts.max) {
        return 0;
      }
      return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    },
    /** Whole seconds until the key's window resets (0 if it isn't limited). */
    retryAfterSec(key: string, now = Date.now()): number {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now || entry.count <= opts.max) {
        return 0;
      }
      return Math.ceil((entry.resetAt - now) / 1000);
    },
  };
}

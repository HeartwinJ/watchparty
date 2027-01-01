import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SESSION_TTL_MS,
  checkPassword,
  createRateLimiter,
  limitKey,
  parseCookies,
  signSession,
  verifySession,
} from "./session.ts";

describe("session tokens", () => {
  const secret = "test-secret";
  const claims = { userId: "abc_DEF-1", epoch: 3 };

  it("verifies a freshly signed token and returns its account and epoch", () => {
    expect(verifySession(secret, signSession(secret, claims))).toEqual({
      ...claims,
      sid: expect.stringMatching(/^[\w-]{16}$/),
      expiresAt: expect.any(Number),
    });
  });

  it("refuses to sign bad claims", () => {
    expect(() => signSession(secret, { userId: "a.b", epoch: 0 })).toThrow();
    expect(() => signSession(secret, { userId: "a", epoch: 1.5 })).toThrow();
  });

  it("expires after the TTL", () => {
    const token = signSession(secret, claims, 1000);
    expect(
      verifySession(secret, token, 1000 + SESSION_TTL_MS - 1),
    ).toMatchObject(claims);
    expect(verifySession(secret, token, 1000 + SESSION_TTL_MS)).toBeNull();
  });

  it("rejects tampered tokens, old v1 tokens and other secrets", () => {
    const token = signSession(secret, claims, 0);
    const [v, id, epoch, exp, nonce, mac] = token.split(".");
    // Extending the expiry, changing the account or the epoch invalidates the signature
    for (const parts of [
      [v, id, epoch, Number(exp) + 1e12, nonce, mac],
      [v, "owner", epoch, exp, nonce, mac],
      [v, id, Number(epoch) + 1, exp, nonce, mac],
    ]) {
      expect(verifySession(secret, parts.join("."), 0)).toBeNull();
    }
    const flipped = mac.slice(0, -1) + (mac.endsWith("A") ? "B" : "A");
    expect(
      verifySession(secret, [v, id, epoch, exp, nonce, flipped].join("."), 0),
    ).toBeNull();
    expect(verifySession("other-secret", token, 0)).toBeNull();
    expect(verifySession(secret, "v1.99999999999999.nonce.mac")).toBeNull();
    expect(verifySession(secret, undefined)).toBeNull();
    expect(verifySession(secret, "")).toBeNull();
    expect(verifySession(secret, "garbage")).toBeNull();
    expect(verifySession(secret, "x".repeat(400))).toBeNull();
  });

  it("rejects validly signed tokens with malformed claims", () => {
    const sign = (payload: string) =>
      `${payload}.${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}`;
    expect(verifySession(secret, sign("v2.a!b.0.9999999999999.n"))).toBeNull();
    expect(verifySession(secret, sign("v2.ab.x.9999999999999.n"))).toBeNull();
    expect(verifySession(secret, sign("v2.ab.0.never.n"))).toBeNull();
  });
});

describe("checkPassword", () => {
  it("compares passwords", () => {
    expect(checkPassword("hunter2", "hunter2")).toBe(true);
    expect(checkPassword("hunter3", "hunter2")).toBe(false);
    expect(checkPassword("", "hunter2")).toBe(false);
    expect(checkPassword(undefined, "hunter2")).toBe(false);
    expect(checkPassword({ toString: () => "hunter2" }, "hunter2")).toBe(false);
  });
});

describe("parseCookies", () => {
  it("parses a cookie header", () => {
    expect(parseCookies("a=1; wp_session=v1.x.y.z; b=%20c")).toEqual({
      a: "1",
      wp_session: "v1.x.y.z",
      b: " c",
    });
    expect(parseCookies(undefined)).toEqual({});
    // First occurrence wins
    expect(parseCookies("a=1; a=2").a).toBe("1");
  });
});

describe("createRateLimiter", () => {
  it("allows max attempts per window per key", () => {
    const limiter = createRateLimiter({ max: 10, windowMs: 600_000 });
    for (let i = 0; i < 10; i++) {
      expect(limiter.hit("1.2.3.4", 0)).toBe(true);
    }
    expect(limiter.hit("1.2.3.4", 1000)).toBe(false);
    // Other IPs are unaffected
    expect(limiter.hit("5.6.7.8", 1000)).toBe(true);
    // The window resets
    expect(limiter.hit("1.2.3.4", 600_000)).toBe(true);
  });

  it("reports how long until a limited key can retry", () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000 });
    expect(limiter.hit("k", 0)).toBe(true);
    expect(limiter.retryAfterSec("k", 0)).toBe(0);
    expect(limiter.hit("k", 1000)).toBe(false);
    expect(limiter.retryAfterSec("k", 1000)).toBe(59);
    expect(limiter.retryAfterSec("k", 59_500)).toBe(1);
    expect(limiter.retryAfterSec("k", 60_000)).toBe(0);
    expect(limiter.retryAfterSec("other", 1000)).toBe(0);
  });

  it("blockedSec only reports a wait once all attempts are used up", () => {
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000 });
    expect(limiter.blockedSec("k", 0)).toBe(0);
    limiter.hit("k", 0);
    expect(limiter.blockedSec("k", 0)).toBe(0);
    limiter.hit("k", 0);
    expect(limiter.blockedSec("k", 1000)).toBe(59);
    expect(limiter.blockedSec("k", 59_999)).toBe(1);
    expect(limiter.blockedSec("k", 60_000)).toBe(0);
  });
});

describe("parseCookies edge cases", () => {
  it("skips parts without a name or '=', keeps the first of duplicates and tolerates bad encoding", () => {
    expect(parseCookies("flag; =x; a=1; a=2; b=%E0%A4%A; c=%20ok")).toEqual({
      a: "1",
      b: "%E0%A4%A",
      c: " ok",
    });
  });
});

describe("createRateLimiter housekeeping", () => {
  it("drops expired keys once it tracks many", () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    for (let i = 0; i < 10001; i++) {
      limiter.hit("k" + i, 0);
    }
    // All of those expired: a new key sweeps them, and an old key starts over
    expect(limiter.hit("fresh", 5000)).toBe(true);
    expect(limiter.hit("k1", 5000)).toBe(true);
    expect(limiter.hit("k1", 5000)).toBe(false);
  });
});

describe("limitKey", () => {
  it("keeps IPv4 whole and IPv6 by its /64", () => {
    expect(limitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:DB8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:db8::9")).toBe("2001:db8:0:0::/64");
    expect(limitKey("::1")).toBe("0:0:0:0::/64");
    expect(limitKey(undefined)).toBe("unknown");
    expect(limitKey("weird")).toBe("weird");
  });
});

describe("createRateLimiter refund", () => {
  it("takes one attempt back, keeping earlier failures", () => {
    const l = createRateLimiter({ max: 2, windowMs: 1000 });
    l.refund("a");
    l.hit("a", 0);
    l.hit("a", 0);
    l.refund("a");
    expect(l.hit("a", 0)).toBe(true);
    expect(l.hit("a", 0)).toBe(false);
  });
});

describe("limits of the inputs", () => {
  it("never accepts a password over 1000 characters, even the right one", () => {
    expect(checkPassword("x".repeat(1000), "x".repeat(1000))).toBe(true);
    expect(checkPassword("x".repeat(1001), "x".repeat(1001))).toBe(false);
  });

  it("a refund without an attempt doesn't give extra ones", () => {
    const l = createRateLimiter({ max: 2, windowMs: 1000 });
    l.refund("a");
    l.hit("a", 0);
    l.refund("a");
    l.refund("a");
    l.refund("a");
    expect([l.hit("a", 0), l.hit("a", 0), l.hit("a", 0)]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

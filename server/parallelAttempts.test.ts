// Attempt limits when the guesses arrive all at once: none may slip past while another one's password check runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUBTITLE_UPLOADS_MAX } from "./app.ts";
import { createPasswordReset } from "./utils/passwordResets.ts";
import {
  MEMBER_PASSWORD,
  OWNER_PASSWORD,
  startApp,
  stopApps,
  type Reply,
  type TestApp,
} from "./test/harness.ts";

const NEW_PASSWORD = "brand-new-password";

let app: TestApp;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** How often each status came back */
const tally = (replies: Reply[]) => {
  const out: Record<number, number> = {};
  for (const { status } of replies) {
    out[status] = (out[status] ?? 0) + 1;
  }
  return out;
};
const times = <T>(n: number, fn: (i: number) => T) =>
  Array.from({ length: n }, (_, i) => fn(i));

describe("changing a password", () => {
  const change = (currentPassword: string, newPassword = NEW_PASSWORD) => ({
    currentPassword,
    newPassword,
  });

  it("lets 10 of 60 simultaneous guesses through, and not the right one after them", async () => {
    const sam = await app.member("sam");
    const replies = await Promise.all(
      times(60, (i) =>
        sam.post(
          "/account/password",
          change(i === 50 ? MEMBER_PASSWORD : `guess-${i}`),
        ),
      ),
    );
    expect(tally(replies)).toEqual({ 401: 10, 429: 50 });
    const limited = replies.find((r) => r.status === 429)!;
    expect(limited.json).toEqual({
      error: "rate_limited",
      retryAfter: expect.any(Number),
    });
    expect(limited.headers.get("retry-after")).toBe(
      String(limited.json.retryAfter),
    );
    // The password is still the old one
    await app.signIn("sam");
  });

  it("holds for the account when the guesses come from different addresses", async () => {
    const sam = await app.member("sam");
    const replies = await Promise.all(
      times(15, (i) => {
        const device = app.browser(`203.0.113.${i + 1}`);
        sam.cookies.forEach((v, k) => device.cookies.set(k, v));
        return device.post("/account/password", change(`guess-${i}`));
      }),
    );
    expect(tally(replies)).toEqual({ 401: 10, 429: 5 });
  });

  it("holds for the address when the guesses are for different accounts", async () => {
    const people = [await app.member("sam"), await app.member("kim")];
    const replies = await Promise.all(
      times(16, (i) =>
        people[i % 2].post("/account/password", change(`guess-${i}`)),
      ),
    );
    expect(tally(replies)).toEqual({ 401: 10, 429: 6 });
  });

  it("an unusable new password doesn't use up an attempt", async () => {
    const sam = await app.member("sam");
    const replies = await Promise.all(
      times(15, () =>
        sam.post("/account/password", change(MEMBER_PASSWORD, "short")),
      ),
    );
    expect(tally(replies)).toEqual({ 400: 15 });
    expect(
      (await sam.post("/account/password", change(MEMBER_PASSWORD))).status,
    ).toBe(204);
  });

  it("a successful change doesn't count, for the account or the address", async () => {
    const sam = await app.member("sam");
    let current = MEMBER_PASSWORD;
    for (let i = 0; i < 11; i++) {
      const next = `password-number-${i}`;
      const r = await sam.post("/account/password", change(current, next));
      expect(r.status).toBe(204);
      current = next;
    }
  });
});

describe("other limits", () => {
  it("login: 10 of 60 simultaneous guesses, the right one among the rest is refused", async () => {
    const browser = app.browser("203.0.113.9");
    const replies = await Promise.all(
      times(60, (i) =>
        browser.post("/login", {
          username: "admin",
          password: i === 50 ? OWNER_PASSWORD : `guess-${i}`,
        }),
      ),
    );
    expect(tally(replies)).toEqual({ 401: 10, 429: 50 });
    expect(browser.cookies.size).toBe(0);
  });

  it("invites: 20 unknown tokens through accept, then a good one is refused too", async () => {
    const invite = (await (await app.owner()).post("/admin/invites")).json;
    const accept = (token: string) =>
      app.browser().post(`/invites/${token}/accept`, {
        username: "sam",
        password: MEMBER_PASSWORD,
      });
    const replies = await Promise.all(
      times(30, (i) => accept(String(i).padStart(32, "A"))),
    );
    expect(tally(replies)).toEqual({ 404: 20, 429: 10 });
    expect((await accept(invite.token)).status).toBe(429);
  });

  it("password resets: 20 unknown tokens, then a good one is refused too", async () => {
    const { userId } = await app.member("sam");
    const { token } = createPasswordReset(app.db, userId);
    const reset = (t: string) =>
      app.browser().post(`/passwordReset/${t}`, { password: NEW_PASSWORD });
    const replies = await Promise.all(
      times(30, (i) => reset(String(i).padStart(32, "A"))),
    );
    expect(tally(replies)).toEqual({ 404: 20, 429: 10 });
    expect((await reset(token)).status).toBe(429);
    await app.signIn("sam");
  });

  it("room passwords: 10 per address, 30 per room from any address", async () => {
    const roomId = await app.createRoom(await app.owner());
    const join = (ip: string) =>
      app.browser(ip).post(`/rooms${roomId}/join`, { password: "nope" });
    expect(
      tally(await Promise.all(times(15, () => join("203.0.113.200")))),
    ).toEqual({ 401: 10, 429: 5 });
    expect(
      tally(await Promise.all(times(30, (i) => join(`203.0.113.${i + 1}`)))),
    ).toEqual({ 401: 20, 429: 10 });
  });

  it("subtitle uploads", async () => {
    const sam = await app.member("sam");
    const replies = await Promise.all(
      times(SUBTITLE_UPLOADS_MAX + 5, () =>
        // An empty upload is refused after it was counted
        sam.post("/subtitle"),
      ),
    );
    expect(tally(replies)).toEqual({ 400: SUBTITLE_UPLOADS_MAX, 429: 5 });
  });
});

import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase } from "./db.ts";
import { getUserById, insertUser } from "./users.ts";
import {
  createPasswordReset,
  createPasswordResetRouter,
  deletePasswordResets,
  passwordResetState,
  redeemPasswordReset,
  RESET_TTL_MS,
} from "./passwordResets.ts";

let db: DatabaseSync;
let time = 1_000_000;

beforeEach(() => {
  db = openDatabase(":memory:");
  time = 1_000_000;
  insertUser(db, { id: "u1", username: "alex", passwordHash: "old" });
});
afterEach(() => db.close());

describe("password reset links", () => {
  it("is valid until used or expired, and only stores a hash", () => {
    const { token, expiresAt } = createPasswordReset(db, "u1", time);
    expect(expiresAt).toBe(time + RESET_TTL_MS);
    expect(
      JSON.stringify(db.prepare("SELECT * FROM password_resets").all()),
    ).not.toContain(token);
    expect(passwordResetState(db, token, time)).toEqual({
      state: "valid",
      userId: "u1",
      username: "alex",
      expiresAt,
    });
    expect(passwordResetState(db, token, expiresAt).state).toBe("expired");
    expect(redeemPasswordReset(db, token, "new", expiresAt)).toBe(false);
    expect(redeemPasswordReset(db, token, "new", time)).toBe(true);
    expect(getUserById(db, "u1")).toMatchObject({
      passwordHash: "new",
      sessionEpoch: 1,
    });
    expect(passwordResetState(db, token, time).state).toBe("used");
    expect(redeemPasswordReset(db, token, "newer", time)).toBe(false);
  });

  it("refuses malformed and unknown tokens", () => {
    expect(passwordResetState(db, 5, time).state).toBe("not_found");
    expect(passwordResetState(db, "short", time).state).toBe("not_found");
    expect(passwordResetState(db, "a".repeat(32), time).state).toBe(
      "not_found",
    );
  });

  it("replaces an account's unused links with a new one", () => {
    const first = createPasswordReset(db, "u1", time);
    const second = createPasswordReset(db, "u1", time);
    expect(passwordResetState(db, first.token, time).state).toBe("not_found");
    expect(passwordResetState(db, second.token, time).state).toBe("valid");
    deletePasswordResets(db, "u1");
    expect(passwordResetState(db, second.token, time).state).toBe("not_found");
  });

  it("rolls back when the account update fails", () => {
    const { token } = createPasswordReset(db, "u1", time);
    db.exec(
      "CREATE TRIGGER no_updates BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT, 'nope'); END",
    );
    expect(() => redeemPasswordReset(db, token, "new", time)).toThrow();
    expect(passwordResetState(db, token, time).state).toBe("valid");
  });

  it("rolls back when creating fails", () => {
    db.exec("DROP INDEX password_resets_userId");
    db.exec(
      "CREATE TRIGGER no_inserts BEFORE INSERT ON password_resets BEGIN SELECT RAISE(ABORT, 'nope'); END",
    );
    expect(() => createPasswordReset(db, "u1", time)).toThrow();
  });
});

describe("routes", () => {
  it("rate limits bad tokens per IP", async () => {
    const app = express();
    app.use(express.json());
    app.use(createPasswordResetRouter({ db, now: () => time, maxFailures: 2 }));
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const bad = "b".repeat(32);
    expect((await fetch(`${base}/passwordReset/${bad}`)).status).toBe(404);
    const post = await fetch(`${base}/passwordReset/${bad}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "long enough password" }),
    });
    expect(post.status).toBe(404);
    const limited = await fetch(`${base}/passwordReset/${bad}`);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
    expect(
      (
        await fetch(`${base}/passwordReset/${bad}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(429);
    server.close();
  });

  it("answers invalid_link when the link was used while hashing", async () => {
    const app = express();
    app.use(express.json());
    const reset: string[] = [];
    app.use(
      createPasswordResetRouter({
        db,
        now: () => time,
        onReset: (userId) => reset.push(userId),
      }),
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const { token } = createPasswordReset(db, "u1", time);
    const send = () =>
      fetch(`${base}/passwordReset/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "long enough password" }),
      });
    const statuses = (await Promise.all([send(), send()])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 404]);
    // The account's sockets are dropped once
    expect(reset).toEqual(["u1"]);
    server.close();
  });
});

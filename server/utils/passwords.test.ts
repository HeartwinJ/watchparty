import { describe, expect, it } from "vitest";
import {
  getDummyHash,
  hashPassword,
  hashPasswordSync,
  verifyPassword,
  verifyPasswordSync,
} from "./passwords.ts";

describe("password hashing", () => {
  it("hashes with scrypt and a random salt, and verifies", async () => {
    const a = await hashPassword("correct horse");
    const b = await hashPassword("correct horse");
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$[\w-]+\$[\w-]+$/);
    // Per-password salt: the same password never hashes the same
    expect(a).not.toBe(b);
    expect(await verifyPassword("correct horse", a)).toBe(true);
    expect(await verifyPassword("correct horse", b)).toBe(true);
    expect(await verifyPassword("Correct horse", a)).toBe(false);
    expect(await verifyPassword("", a)).toBe(false);
  });

  it("sync and async hashes are interchangeable", async () => {
    const sync = hashPasswordSync("pw-1234567");
    expect(await verifyPassword("pw-1234567", sync)).toBe(true);
    expect(
      verifyPasswordSync("pw-1234567", await hashPassword("pw-1234567")),
    ).toBe(true);
    expect(verifyPasswordSync("nope", sync)).toBe(false);
  });

  it("uses the parameters stored with the hash", async () => {
    const cheap = await hashPassword("pw", { N: 1024, r: 8, p: 1, keylen: 32 });
    expect(cheap.startsWith("scrypt$1024$8$1$")).toBe(true);
    expect(await verifyPassword("pw", cheap)).toBe(true);
  });

  it("refuses non-strings, huge inputs and malformed hashes", async () => {
    const h = hashPasswordSync("pw");
    expect(await verifyPassword(undefined, h)).toBe(false);
    expect(await verifyPassword({ toString: () => "pw" }, h)).toBe(false);
    expect(await verifyPassword("x".repeat(1001), h)).toBe(false);
    for (const bad of [
      "",
      "bcrypt$1$2$3$4$5",
      "scrypt$x$8$1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
      "scrypt$16384$8$1$c2E$a2V5a2V5a2V5a2V5a2V5",
      "scrypt$16384$8$1$c2FsdHNhbHQ$a2V5",
      "scrypt$4194304$8$1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5",
    ]) {
      expect(await verifyPassword("pw", bad)).toBe(false);
      expect(verifyPasswordSync("pw", bad)).toBe(false);
    }
  });

  it("has a stable dummy hash for unknown users", async () => {
    expect(getDummyHash()).toBe(getDummyHash());
    expect(await verifyPassword("anything", getDummyHash())).toBe(false);
  });
});

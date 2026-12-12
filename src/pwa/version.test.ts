import { describe, expect, it } from "vitest";
import {
  BUILD_ID,
  MIN_CHECK_GAP_MS,
  isNewBuild,
  parseVersion,
  shouldCheck,
} from "./version";

describe("version", () => {
  it("has a build id", () => {
    expect(BUILD_ID).toBeTruthy();
  });

  it("parses version.json", () => {
    expect(parseVersion({ buildId: "abc" })).toBe("abc");
    expect(parseVersion({ buildId: "" })).toBeNull();
    expect(parseVersion({ buildId: 3 })).toBeNull();
    expect(parseVersion({ buildId: "x".repeat(101) })).toBeNull();
    expect(parseVersion(null)).toBeNull();
    expect(parseVersion("abc")).toBeNull();
  });

  it("is a new build only when another id is known", () => {
    expect(isNewBuild("a", "b")).toBe(true);
    expect(isNewBuild("a", "a")).toBe(false);
    expect(isNewBuild("a", null)).toBe(false);
  });

  it("throttles focus checks", () => {
    expect(shouldCheck(null, 5)).toBe(true);
    expect(shouldCheck(1000, 1000 + MIN_CHECK_GAP_MS - 1)).toBe(false);
    expect(shouldCheck(1000, 1000 + MIN_CHECK_GAP_MS)).toBe(true);
  });
});

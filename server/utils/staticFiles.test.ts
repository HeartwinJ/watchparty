import { describe, expect, it } from "vitest";
import { staticCacheControl } from "./staticFiles.ts";

describe("staticCacheControl", () => {
  it("caches hashed assets for a year", () => {
    expect(staticCacheControl("assets/index-abc123.js")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(staticCacheControl("assets\\index-abc123.css")).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("revalidates the shell, the service worker, the manifest and version.json", () => {
    for (const file of [
      "index.html",
      "sw.js",
      "version.json",
      "manifest.webmanifest",
    ]) {
      expect(staticCacheControl(file)).toBe("no-cache");
    }
  });

  it("leaves everything else to express.static", () => {
    expect(staticCacheControl("favicon.svg")).toBeNull();
    expect(staticCacheControl("icons/icon-192.png")).toBeNull();
  });
});

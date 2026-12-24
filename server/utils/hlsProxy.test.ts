import { describe, expect, it } from "vitest";
import { proxyVodSegments } from "./hlsProxy.ts";

describe("proxyVodSegments", () => {
  it("adds the host to segment lines only, keeping line endings", () => {
    expect(
      proxyVodSegments("#EXTM3U\r\n#EXTINF:10,\r\na/1.ts\r\n2.ts\n", "h.com"),
    ).toBe("#EXTM3U\r\n#EXTINF:10,\r\na/1.ts?host=h.com\r\n2.ts?host=h.com\n");
  });

  it("is quick on one very long line", () => {
    const line = "a".repeat(2_000_000);
    const start = performance.now();
    expect(proxyVodSegments(line, "h.com")).toBe(line);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

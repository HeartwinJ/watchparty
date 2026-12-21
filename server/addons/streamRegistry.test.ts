import { describe, expect, it } from "vitest";
import { createStreamRegistry, streamKey } from "./streamRegistry.ts";

const URL_A = "https://aio.example.com/api/v1/debrid/playback/BLOB/a.mkv";

describe("streamKey", () => {
  it("drops the fragment and refuses anything but http(s)", () => {
    expect(streamKey(URL_A + "#wp-name=Big%20Movie")).toBe(URL_A);
    expect(streamKey("ftp://x.example.com/a")).toBeNull();
    expect(streamKey("screenshare://abc")).toBeNull();
    expect(streamKey("not a url")).toBeNull();
    expect(streamKey("")).toBeNull();
  });
});

describe("createStreamRegistry", () => {
  it("remembers the stream URLs AIOStreams returned, ignoring fragments", () => {
    const reg = createStreamRegistry();
    reg.addStreams([{ url: URL_A }, { infoHash: "abc" }, null, { url: 5 }]);
    expect(reg.has(URL_A)).toBe(true);
    expect(reg.has(URL_A + "#wp-name=Big%20Movie")).toBe(true);
    expect(reg.has("https://aio.example.com/other.mkv")).toBe(false);
    expect(reg.size).toBe(1);
  });

  it("forgets entries after the TTL", () => {
    let t = 1000;
    const reg = createStreamRegistry({ ttlMs: 100, now: () => t });
    reg.add(URL_A);
    t = 1099;
    expect(reg.has(URL_A)).toBe(true);
    t = 1100;
    expect(reg.has(URL_A)).toBe(false);
    expect(reg.size).toBe(0);
  });

  it("drops the oldest entries beyond the cap (re-adding refreshes)", () => {
    const reg = createStreamRegistry({ maxEntries: 2 });
    reg.add("https://aio.example.com/1");
    reg.add("https://aio.example.com/2");
    reg.add("https://aio.example.com/1");
    reg.add("https://aio.example.com/3");
    expect(reg.has("https://aio.example.com/2")).toBe(false);
    expect(reg.has("https://aio.example.com/1")).toBe(true);
    expect(reg.has("https://aio.example.com/3")).toBe(true);
  });
});

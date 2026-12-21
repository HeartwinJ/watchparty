/**
 * The playback URLs the owner's AIOStreams instance has handed out (provenance for "Download video", see
 * server/videoDownload.ts). Every `rawStreams` answer registers its stream URLs here, so the room can tell an
 * AIOStreams pick from any other link someone pasted (a `#wp-name=` fragment alone proves nothing).
 *
 * Only a SHA-256 of each URL (without its `#fragment`) is kept, never the URL itself. In memory, bounded, and each
 * entry expires after `ttlMs`; the room stores the answer with its video (`Room.videoIsAioStream`), so a restart
 * doesn't forget the video that's on.
 */
import { createHash } from "node:crypto";

export const STREAM_REGISTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const STREAM_REGISTRY_MAX = 20_000;

/** The URL without its `#fragment`, normalized, or null unless it's an http(s) URL */
export function streamKey(url: string): string | null {
  if (typeof url !== "string" || !url || url.length > 50_000) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

const digest = (key: string) => createHash("sha256").update(key).digest("hex");

export function createStreamRegistry(
  opts: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
) {
  const ttlMs = opts.ttlMs ?? STREAM_REGISTRY_TTL_MS;
  const maxEntries = opts.maxEntries ?? STREAM_REGISTRY_MAX;
  const now = opts.now ?? Date.now;
  // Insertion order = oldest first, so eviction drops the oldest
  const entries = new Map<string, number>();

  const add = (url: string) => {
    const key = streamKey(url);
    if (!key) {
      return;
    }
    const hash = digest(key);
    entries.delete(hash);
    entries.set(hash, now() + ttlMs);
    while (entries.size > maxEntries) {
      entries.delete(entries.keys().next().value!);
    }
  };

  return {
    add,
    /** Registers the `url` of every stream object in an AIOStreams `streams` array */
    addStreams(streams: unknown[]) {
      for (const s of streams) {
        const url = (s as { url?: unknown } | null)?.url;
        if (typeof url === "string") {
          add(url);
        }
      }
    },
    /** Whether AIOStreams handed out this URL (ignoring its fragment) within the TTL */
    has(url: string): boolean {
      const key = streamKey(url);
      if (!key) {
        return false;
      }
      const hash = digest(key);
      const expires = entries.get(hash);
      if (expires === undefined) {
        return false;
      }
      if (expires <= now()) {
        entries.delete(hash);
        return false;
      }
      return true;
    },
    get size() {
      return entries.size;
    },
  };
}

export type StreamRegistry = ReturnType<typeof createStreamRegistry>;

/** Largest playlist /proxy reads (a long VOD's is well under 1 MB) */
export const PROXY_PLAYLIST_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Points a VOD playlist's .ts segments back at /proxy. Line by line, without a regex: the playlist is untrusted, and
 * a slow pattern on one long line would hold up every room.
 */
export function proxyVodSegments(playlist: string, host: string): string {
  return playlist
    .split("\n")
    .map((line) => {
      const text = line.trimEnd();
      return text.endsWith(".ts")
        ? `${text}?host=${host}${line.slice(text.length)}`
        : line;
    })
    .join("\n");
}

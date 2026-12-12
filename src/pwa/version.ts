// Pure helpers for the "A newer version is available" toast (see pwa.ts).

declare const __WP_BUILD_ID__: string | undefined;

/** This client's build id, baked in by vite.config.ts ("dev" outside a production build) */
export const BUILD_ID: string =
  typeof __WP_BUILD_ID__ === "string" ? __WP_BUILD_ID__ : "dev";

/** How often an open tab checks for a new deploy (also on focus / becoming visible) */
export const CHECK_INTERVAL_MS = 30 * 60_000;
/** Focus and visibility checks at most this often */
export const MIN_CHECK_GAP_MS = 60_000;

/** The build id in /version.json ({buildId}), or null for anything else */
export function parseVersion(json: unknown): string | null {
  const id = (json as { buildId?: unknown } | null)?.buildId;
  return typeof id === "string" && id.length > 0 && id.length <= 100
    ? id
    : null;
}

/** Whether `other` (a server's or a waiting service worker's build) is a different build than this page's */
export function isNewBuild(current: string, other: string | null): boolean {
  return other !== null && other !== current;
}

/** Whether a focus/visibility check should run now */
export function shouldCheck(
  lastCheck: number | null,
  now: number,
  gap = MIN_CHECK_GAP_MS,
): boolean {
  return lastCheck === null || now - lastCheck >= gap;
}

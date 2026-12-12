// Caching rules for the built client (build/), served by express.static in app.ts.

/**
 * Paths that are files of the build, never app pages: a missing one answers 404 instead of the SPA shell (an old tab
 * asking for a chunk of a previous build must not get index.html as JavaScript, and the browser must not install
 * index.html as the service worker).
 */
export const NO_SPA_FALLBACK = [
  "/assets",
  "/sw.js",
  "/version.json",
  "/manifest.webmanifest",
];

/**
 * The Cache-Control header for a file of the build, by its path relative to the build directory (null: express.static's
 * default). Hashed assets never change; the shell, the service worker, the manifest and version.json are revalidated on
 * every request, so a new deploy is picked up (and proxies such as Cloudflare don't keep an old sw.js).
 */
export function staticCacheControl(relativePath: string): string | null {
  const file = relativePath.split("\\").join("/");
  if (file.startsWith("assets/")) {
    return "public, max-age=31536000, immutable";
  }
  if (
    file === "index.html" ||
    file === "sw.js" ||
    file === "version.json" ||
    file === "manifest.webmanifest"
  ) {
    return "no-cache";
  }
  return null;
}

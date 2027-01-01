import { loadEnvFile } from "node:process";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { build as viteBuild, type Plugin } from "vite";

try {
  loadEnvFile();
} catch (e) {
  console.log(e);
}

// Identifies this client build: baked into the app and the service worker, and written to build/version.json, so open
// tabs can tell a new deploy is out (src/pwa/)
const buildId =
  process.env.WP_BUILD_ID ||
  `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

/**
 * Production builds only: bundles src/pwa/sw.ts to build/sw.js (with the build id and the build's file lists baked in)
 * and writes build/version.json. `npm run ui` never has a service worker.
 */
function pwaPlugin(): Plugin {
  let outDir = "build";
  return {
    name: "watchparty-pwa",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
      // What index.html loads right away: stored when the worker installs
      const precache = [
        ...new Set(
          [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(
            (m) => m[1],
          ),
        ),
      ];
      const assets = fs
        .readdirSync(path.join(outDir, "assets"), { recursive: true })
        .map((f) => "/assets/" + String(f).split(path.sep).join("/"));
      await viteBuild({
        configFile: false,
        logLevel: "warn",
        publicDir: false,
        define: {
          __WP_SW_CONFIG__: JSON.stringify({ buildId, precache, assets }),
        },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          minify: true,
          lib: {
            entry: path.resolve("src/pwa/sw.ts"),
            formats: ["iife"],
            name: "wpServiceWorker",
            fileName: () => "sw.js",
          },
        },
      });
      fs.writeFileSync(
        path.join(outDir, "version.json"),
        JSON.stringify({ buildId }),
      );
    },
  };
}

export default {
  plugins: [pwaPlugin()],
  define: { __WP_BUILD_ID__: JSON.stringify(buildId) },
  build: {
    outDir: "build",
    // sourcemap: true,
    rolldownOptions: {
      onwarn(warning: { code?: string }, warn: (w: unknown) => void) {
        // Mantine marks its modules "use client" (for React Server Components); harmless in a client-only app
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") {
          return;
        }
        warn(warning);
      },
    },
  },
  // Module workers (subtitle auto-sync) can code-split, so the AC-3 decoder only loads for Dolby audio
  worker: { format: "es" },
  server: {
    https:
      process.env.SSL_CRT_FILE && process.env.SSL_KEY_FILE
        ? {
            key: fs.readFileSync(process.env.SSL_KEY_FILE),
            cert: fs.readFileSync(process.env.SSL_CRT_FILE),
          }
        : null,
    allowedHosts: true,
  },
  test: {
    // `npm run coverage` (CI enforces the thresholds, set just below the current levels so coverage can't silently drop)
    coverage: {
      provider: "v8",
      include: ["server/**/*.ts", "src/**/*.{ts,tsx}"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "words/**",
        "build/**",
        "dist-server/**",
        // Shared test fakes (socket, browser APIs, mediabunny)
        "src/test/**",
        "server/test/**",
        // The process entry point (listen, timers, signals); the app itself is createApp() in server/app.ts
        "server/server.ts",
        // The restore-check CLI entry (its logic is utils/backups.ts runRestoreCheck)
        "server/restoreCheck.ts",
      ],
      reporter: ["text-summary", "html", "json-summary"],
      reportsDirectory: "coverage",
      // Just below the current levels; raise them as coverage goes up
      thresholds: {
        "server/**": {
          lines: 98,
          statements: 98,
          functions: 99,
          branches: 95,
        },
        "src/**": {
          lines: 98,
          statements: 98,
          functions: 97,
          branches: 94,
        },
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "server",
          include: ["server/**/*.test.ts"],
          environment: "node",
        },
      },
      {
        extends: true,
        test: {
          name: "client",
          include: ["src/**/*.test.{ts,tsx}"],
          // No real requests: one that a test doesn't answer fails it
          setupFiles: ["src/test/setup.ts"],
          // Longer than a waitFor in it (setup.ts), so a busy machine doesn't fail a test
          testTimeout: 20_000,
          environment: "happy-dom",
          // One bundled file instead of hundreds of small ones, which every test file would load again
          deps: {
            optimizer: {
              client: {
                enabled: true,
                include: [
                  "@mantine/core",
                  "@mantine/hooks",
                  "@mantine/notifications",
                  "@testing-library/react",
                  "@testing-library/dom",
                  "react",
                  "react/jsx-runtime",
                  "react/jsx-dev-runtime",
                  "react-dom",
                  "react-dom/client",
                ],
              },
            },
          },
          environmentOptions: {
            happyDOM: {
              // Scripts such as the YouTube iframe API aren't loaded in tests; don't log an error for each
              settings: { handleDisabledFileLoadingAsSuccess: true },
            },
          },
        },
      },
    ],
  },
};

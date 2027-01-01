import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
import {
  AIO_PORT,
  AUTH_PORT,
  E2E_PASSWORD,
  MEDIA_PORT,
  PORT,
} from "./e2e/env.ts";

const ARGS = [
  // Nothing leaves this machine (the room page would load YouTube's player)
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
];
const AUTOPLAY = "--autoplay-policy=no-user-gesture-required";
const open = { baseURL: `http://127.0.0.1:${PORT}` };
const phone = { ...open, isMobile: true, hasTouch: true };

/** Specs that need something other than the open-mode server at a desktop size, by project */
const SPECS = {
  // Accounts on (ADMIN_PASSWORD set)
  auth: /\/(auth|ghost|schedule|watchlist|joining|admin)\.spec\.ts/,
  // The fake AIOStreams addon
  aio: /\/aiostreams\.spec\.ts/,
  phone: /\/phone\.spec\.ts/,
  autoplay: /\/autoplay\.spec\.ts/,
};

const serve = (port: number, ...args: string[]) => ({
  command: ["node e2e/serve.ts", port, ...args].join(" "),
  url: `http://127.0.0.1:${port}/ping`,
  reuseExistingServer: false,
});

// End-to-end tests: the real server + built client (`npx vite build` first), driven by
// headless Chromium with several browser contexts per test. See docs/testing.md.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }], ["github"]]
    : [["list"]],
  use: {
    // Full Chromium in the new headless mode (closest to the real browser; fullscreen, fake media devices)
    channel: "chromium",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: { args: [AUTOPLAY, ...ARGS] },
  },
  projects: [
    { name: "open", testIgnore: Object.values(SPECS), use: open },
    {
      name: "auth",
      testMatch: SPECS.auth,
      use: { baseURL: `http://127.0.0.1:${AUTH_PORT}` },
    },
    {
      name: "aio",
      testMatch: SPECS.aio,
      use: { baseURL: `http://127.0.0.1:${AIO_PORT}` },
    },
    {
      name: "phone",
      testMatch: SPECS.phone,
      use: { ...phone, viewport: { width: 390, height: 844 } },
    },
    {
      name: "phone-landscape",
      testMatch: SPECS.phone,
      use: { ...phone, viewport: { width: 844, height: 390 } },
    },
    {
      // As browsers ship: no sound before someone touches the page
      name: "autoplay",
      testMatch: SPECS.autoplay,
      // Tracing runs scripts in the page, which Chromium takes for someone touching it
      use: { ...open, launchOptions: { args: ARGS }, trace: "off" },
    },
  ] satisfies PlaywrightTestConfig["projects"],
  webServer: [
    serve(PORT),
    serve(AUTH_PORT, E2E_PASSWORD),
    serve(AIO_PORT),
    {
      command: `node e2e/media-server.ts`,
      url: `http://127.0.0.1:${MEDIA_PORT}/ping`,
      env: { E2E_MEDIA_PORT: String(MEDIA_PORT) },
      reuseExistingServer: false,
    },
  ],
});

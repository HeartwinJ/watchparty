// Ports and secrets shared by playwright.config.ts and the tests (test-only values).
export const PORT = Number(process.env.E2E_PORT ?? 18571);
/** The second server, with accounts on (ADMIN_PASSWORD set) */
export const AUTH_PORT = PORT + 1;
/** e2e/media-server.ts */
export const MEDIA_PORT = PORT + 2;
/** The open-mode server with the fake AIOStreams addon (e2e/media-server.ts) */
export const AIO_PORT = PORT + 3;
/** Servers a test starts, stops and starts again itself (startServer in helpers.ts): one port per worker from here */
export const RESTART_PORT = PORT + 10;
/** In the fake addon's manifest and playback URLs, like a real debrid credential: no page may ever show it */
export const AIO_SECRET = "E2E-DEBRID-SECRET";
/** The platform owner seeded on the auth server */
export const E2E_ADMIN = "admin";
export const E2E_PASSWORD = "e2e-instance-password";

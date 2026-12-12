import config from "./config.ts";
import { createApp } from "./app.ts";
import { parseMaxIdleDays } from "./roomLifecycle.ts";
import { authConfigProblems } from "./utils/auth.ts";
import { parseRetentionDays } from "./usage.ts";

// Last-resort safety net: a stray rejected promise shouldn't take down every room.
// Socket handlers are individually guarded in room.ts (the wrapped on()), this catches anything we missed.
process.on("unhandledRejection", (reason) => {
  console.error("[unhandledRejection]", reason);
});

const ROOM_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ROOM_MAX_IDLE_DAYS = parseMaxIdleDays(config.ROOM_MAX_IDLE_DAYS);
const USAGE_RETENTION_DAYS = parseRetentionDays(config.USAGE_RETENTION_DAYS);

// Accounts: ADMIN_USERNAME/ADMIN_PASSWORD (utils/auth.ts). A leftover APP_PASSWORD alone stops the server, so an
// upgrade never turns a private instance into an open one.
const authProblems = authConfigProblems(config);
authProblems.warnings.forEach((w) => console.warn(w));
if (authProblems.errors.length) {
  authProblems.errors.forEach((e) => console.error(e));
  process.exit(1);
}
// Routes, Socket.IO and the in-memory rooms live in app.ts
const {
  server,
  rooms,
  persist,
  prune,
  sweepRooms,
  pruneUsageData,
  saveAndClose,
} = createApp();

// Persist active rooms every second, and unload rooms that are empty and idle (roomLifecycle.ts).
// Unloaded rooms are reloaded from SQLite when someone connects (see io.engine.use in app.ts).
const saveInterval = setInterval(persist, 1000);
const pruneInterval = setInterval(prune, 60 * 60 * 1000);

// Delete rooms nobody has been in for ROOM_MAX_IDLE_DAYS and usage older than USAGE_RETENTION_DAYS: at startup, then
// daily
function dailySweep() {
  if (ROOM_MAX_IDLE_DAYS > 0) {
    sweepRooms(ROOM_MAX_IDLE_DAYS);
  }
  // Also trims the audit log to its row cap when usage is kept forever
  pruneUsageData(USAGE_RETENTION_DAYS);
}
dailySweep();
const sweepInterval = setInterval(dailySweep, ROOM_SWEEP_INTERVAL_MS);
sweepInterval.unref();

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log("[shutdown] %s received, saving %s rooms", signal, rooms.size);
  clearInterval(saveInterval);
  clearInterval(pruneInterval);
  clearInterval(sweepInterval);
  saveAndClose();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(Number(config.PORT), config.HOST, () => {
  console.log("listening on %s:%s", config.HOST, config.PORT);
});

/**
 * Ghost spectate (GHOST_SPECTATE): the platform owner can watch any room they don't host without anyone noticing.
 * A ghost socket is in the room's namespace (so it gets the room's broadcasts and stays in sync) but:
 * - it's not in the roster, nameMap/pictureMap, tsMap, ready checks, the voice call or the socketIdMap, so it never
 *   shows up anywhere and never collides with (or kicks off) a visible session of the same person;
 * - every command it sends is dropped unless it's in GHOST_ALLOWED_EVENTS (read-only), so new commands are blocked
 *   for ghosts by default;
 * - it never receives the call state (REC:callState goes to everyone except the GHOST_ROOM);
 * - its connection logs nothing and posts no chat lines; a room it alone loads stays quiet (see Room.quiet).
 * Never with auth off (open mode makes everyone the platform owner), never in the owner's own rooms, and not when the
 * client asks to join visibly (`?visible=1` in the socket's query).
 */

/** Commands a ghost may send: pure reads, nothing that changes the room or that anyone else could notice */
export const GHOST_ALLOWED_EVENTS: ReadonlySet<string> = new Set([
  "CMD:askHost",
  // The room's History tab (titles only, like the queue they already see)
  "CMD:historyList",
]);

/** The Socket.IO room every ghost socket joins, so broadcasts that must not reach them can exclude it */
export const GHOST_ROOM = "wp:ghosts";

/** GHOST_SPECTATE from the environment: "true"/"1"/"yes"/"on" (any case) enables it, anything else doesn't */
export function parseGhostSpectate(raw: unknown): boolean {
  if (raw === true) {
    return true;
  }
  return (
    typeof raw === "string" &&
    ["true", "1", "yes", "on"].includes(raw.trim().toLowerCase())
  );
}

/** The connection asked to join visibly: `visible=1` (or `true`) in the Socket.IO handshake query */
export function wantsVisible(query: unknown): boolean {
  const v = (query as Record<string, unknown> | null | undefined)?.visible;
  return v === "1" || v === "true";
}

/**
 * Whether a connection is a ghost. `enabled` is GHOST_SPECTATE and already false in open mode (no auth), where
 * everyone is the platform owner.
 */
export function isGhostConnection(opts: {
  enabled: boolean;
  platformOwner: unknown;
  userId: unknown;
  hostUserId: string | null;
  visible: boolean;
}): boolean {
  return (
    opts.enabled &&
    opts.platformOwner === true &&
    !opts.visible &&
    !(typeof opts.userId === "string" && opts.userId === opts.hostUserId)
  );
}

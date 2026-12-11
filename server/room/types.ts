import type { Socket } from "socket.io";

/**
 * Registers a handler for one client→server event on a socket (Room.socketHandlers): errors and rejections are caught
 * and logged, and for a ghost only GHOST_ALLOWED_EVENTS are registered at all. Feature modules must register every
 * handler through this, never with socket.on directly.
 */
export type On = (event: string, handler: (...args: any[]) => unknown) => void;

/** Wraps a room-control handler: only the host and the platform owner reach it, anyone else gets an errorMessage */
export type HostOnly = (
  handler: (data: unknown) => unknown,
) => (data: unknown) => unknown;

/** What each feature module's register function gets for one connected socket */
export interface SocketHandlers {
  socket: Socket;
  on: On;
  hostOnly: HostOnly;
}

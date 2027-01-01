import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import io from "socket.io-client";
import { notifyUnauthorized } from "../../../utils/api";
import { getOrCreateSessionId, serverPath } from "../../../utils/utils";
import {
  createRoomCommands,
  isSentAfterReconnect,
  type RoomSocket,
  type ServerToClientEvents,
} from "../socketEvents";

export type RoomSocketHandlers = ServerToClientEvents & {
  connect: () => void;
  /** Connection errors other than "unauthorized" (back to the login) and "kicked" (handled like the kicked event) */
  connectError: (
    err: Error,
    /** The server couldn't be reached and socket.io keeps trying (false: the server refused us) */
    retrying: boolean,
  ) => void;
  disconnect: (reason: string) => void;
};

/**
 * Every server event the room listens to. A Record (not an array) so TypeScript fails when an event is added to
 * ServerToClientEvents but not here, which would otherwise silently drop it.
 */
const SERVER_EVENT_SET: Record<keyof ServerToClientEvents, true> = {
  errorMessage: true,
  successMessage: true,
  kicked: true,
  "REC:shareRefused": true,
  "REC:play": true,
  "REC:pause": true,
  "REC:seek": true,
  "REC:playbackRate": true,
  "REC:subtitle": true,
  "REC:subtitleOffset": true,
  "REC:subtitleSync": true,
  "REC:loop": true,
  "REC:host": true,
  "REC:chat": true,
  "REC:addReaction": true,
  "REC:removeReaction": true,
  "REC:tsMap": true,
  "REC:nameMap": true,
  "REC:pictureMap": true,
  roster: true,
  chatinit: true,
  playlist: true,
  "REC:watchlist": true,
  "REC:watchlistOpen": true,
  "REC:videoMeta": true,
  "REC:playbackIssue": true,
  "REC:nextEpisode": true,
  "REC:episodePlay": true,
  "REC:introSkip": true,
  "REC:sponsorSegments": true,
  "REC:sponsorSkip": true,
  "REC:episodeSegments": true,
  "REC:episodeSkip": true,
  signalSS: true,
  "REC:roomSettings": true,
  "REC:schedule": true,
  "REC:readyCheck": true,
  "REC:roomAccess": true,
  "REC:roomHost": true,
  "REC:accessRevoked": true,
  "REC:roomDeleted": true,
  "REC:callState": true,
  "REC:callSignal": true,
  "REC:callModerated": true,
  "REC:ghost": true,
  "REC:history": true,
  "REC:pick": true,
  "REC:pickDeck": true,
};
export const SERVER_EVENTS = Object.keys(
  SERVER_EVENT_SET,
) as (keyof ServerToClientEvents)[];

/**
 * The room's Socket.IO connection (one namespace per room). Connects once `enabled`, disconnects on unmount.
 * Handlers are read from `handlersRef` at call time, so they always see the latest closures.
 * `opts.visible` asks the server to join visibly (no ghost spectate, `?visible=1`); changing it reconnects.
 * `opts.isGhost` makes the emitters drop commands a ghost can't send.
 * Once the connection has dropped, commands are dropped too instead of being sent on reconnect (`opts.onBlocked` says
 * so; chat still goes out, see SENT_AFTER_RECONNECT). Commands from before the first connection do wait for it.
 * Returns the socket (undefined until created) and typed CMD:* emitters.
 */
export function useRoomSocket(
  roomId: string,
  clientId: string,
  enabled: boolean,
  handlersRef: RefObject<RoomSocketHandlers | null>,
  opts: {
    visible?: boolean;
    isGhost?: () => boolean;
    onBlocked?: () => void;
  } = {},
) {
  const socketRef = useRef<RoomSocket | undefined>(undefined);
  const [socket, setSocket] = useState<RoomSocket | undefined>(undefined);
  const isGhostRef = useRef(opts.isGhost);
  isGhostRef.current = opts.isGhost;
  const onBlockedRef = useRef(opts.onBlocked);
  onBlockedRef.current = opts.onBlocked;
  /** The room we've been connected to at least once */
  const joinedRoomRef = useRef<string | null>(null);
  const cmd = useMemo(
    () =>
      createRoomCommands(
        () => socketRef.current,
        () => isGhostRef.current?.() ?? false,
        {
          isOffline: () =>
            joinedRoomRef.current === roomId && !socketRef.current?.connected,
          onBlocked: () => onBlockedRef.current?.(),
        },
      ),
    [roomId],
  );
  const visible = Boolean(opts.visible);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const s: RoomSocket = io(serverPath + "/" + roomId, {
      transports: ["websocket"],
      // Send the session cookie (the dev client runs on a different port than the server)
      withCredentials: true,
      query: { clientId, roomId, ...(visible ? { visible: "1" } : {}) },
      auth: { sessionId: getOrCreateSessionId() },
    });
    socketRef.current = s;
    setSocket(s);
    const handlers = () => handlersRef.current!;
    s.on("connect", () => {
      joinedRoomRef.current = roomId;
      handlers().connect();
    });
    s.on("connect_error", (err) => {
      console.error(err);
      if (err.message === "unauthorized") {
        // Our session or room access expired or was revoked: AuthGate shows the instance login (owners) or the
        // room password screen (guests)
        s.disconnect();
        notifyUnauthorized();
      } else if (err.message === "kicked") {
        // A signed-in person the host removed: they can't come back until the password changes
        s.disconnect();
        handlers().kicked();
      } else {
        // A refusal closes the socket for good; anything else is retried
        handlers().connectError(err, s.active);
      }
    });
    s.on("disconnect", (reason) => {
      // socket.io already buffers once a ping is overdue (e.g. after sleep), a moment before it says "disconnect"
      s.sendBuffer = s.sendBuffer.filter((p) =>
        isSentAfterReconnect((p as { data?: unknown[] }).data?.[0]),
      );
      handlers().disconnect(reason);
    });
    for (const event of SERVER_EVENTS) {
      s.on(event, (...args: unknown[]) =>
        (handlers()[event] as (...a: unknown[]) => void)(...args),
      );
    }
    return () => {
      s.disconnect();
      socketRef.current = undefined;
    };
  }, [roomId, clientId, enabled, handlersRef, visible]);

  return { socket, cmd };
}

import { useEffect, useRef } from "react";
import type { Room } from "./useRoom";
import {
  SESSION_ACTIONS,
  SESSION_SEEK_SEC,
  nextTrackKind,
  positionNeedsUpdate,
  sessionActions,
  sessionMetadata,
  sessionPosition,
  type SentPosition,
  type SessionAction,
} from "../logic/mediaSession";

/** How often the position state is checked against the player (it's only re-sent when it drifted, see logic) */
const POSITION_POLL_MS = 1000;
/** A scrub on the lock screen sends many `seekto` with fastSeek: seek locally, tell the room once it settles */
const FAST_SEEK_SETTLE_MS = 400;

const getSession = (): MediaSession | null =>
  typeof navigator !== "undefined" && "mediaSession" in navigator
    ? navigator.mediaSession
    : null;

/** setActionHandler throws for actions a browser doesn't know: those are simply not offered */
function setHandler(
  session: MediaSession,
  action: SessionAction,
  handler: MediaSessionActionHandler | null,
) {
  try {
    session.setActionHandler(action, handler);
  } catch {
    // Unsupported action
  }
}

function setPosition(session: MediaSession, state: MediaPositionState | null) {
  try {
    // No argument clears it
    if (state) {
      session.setPositionState?.(state);
    } else {
      session.setPositionState?.();
    }
  } catch {
    // Older browsers, or a state the browser rejects
  }
}

/**
 * The Media Session API for the room page (logic/mediaSession.ts decides what): media keys, the lock screen,
 * headphone buttons and the OS media overlay show the room's video and act for the room exactly like the on-screen
 * controls (room.player / room.cmd). A ghost gets the metadata but no actions. Everything is cleared on leaving.
 */
export function useMediaSession(room: Room, roomName: string) {
  const { state } = room;
  const roomRef = useRef(room);
  roomRef.current = room;

  // Metadata
  const displayName = room.getMediaDisplayName(state.roomMedia);
  const meta = sessionMetadata({
    roomMedia: state.roomMedia,
    videoMeta: state.videoMeta,
    displayName,
    roomName,
  });
  const metaKey = JSON.stringify(meta);
  useEffect(() => {
    const session = getSession();
    if (!session) {
      return;
    }
    const value = JSON.parse(metaKey) as ReturnType<typeof sessionMetadata>;
    try {
      session.metadata =
        value && typeof MediaMetadata !== "undefined"
          ? new MediaMetadata(value)
          : null;
    } catch {
      session.metadata = null;
    }
  }, [metaKey]);
  useEffect(
    () => () => {
      const session = getSession();
      if (session) {
        session.metadata = null;
      }
    },
    [],
  );

  // Action handlers
  const next = nextTrackKind({
    playlistLength: state.playlist.length,
    nextEpisodeOffered:
      state.nextEpisode.state === "offered" && Boolean(state.roomMedia),
  });
  const actions = sessionActions({
    roomMedia: state.roomMedia,
    ghost: state.ghost,
    hasDuration: room.player.hasDuration(),
    next,
  });
  const actionsKey = actions.join(",");
  useEffect(() => {
    const session = getSession();
    if (!session) {
      return;
    }
    let settle: number | undefined;
    const handlers: Record<SessionAction, MediaSessionActionHandler> = {
      play: () => {
        const { player } = roomRef.current;
        // A screen share can't be paused for the room: only resume this device's stream
        if (player.isPauseDisabled()) {
          void player.localPlay();
        } else {
          player.roomPlay();
        }
      },
      pause: () => roomRef.current.player.roomPause(),
      seekbackward: () => roomRef.current.player.roomSeekBy(-SESSION_SEEK_SEC),
      seekforward: () => roomRef.current.player.roomSeekBy(SESSION_SEEK_SEC),
      seekto: (details) => {
        const { player } = roomRef.current;
        const time = details.seekTime;
        if (typeof time !== "number" || !Number.isFinite(time)) {
          return;
        }
        window.clearTimeout(settle);
        if (details.fastSeek) {
          player.current().seekVideo(Math.max(time, 0));
          settle = window.setTimeout(
            () => roomRef.current.player.roomSeek(time),
            FAST_SEEK_SETTLE_MS,
          );
        } else {
          player.roomSeek(time);
        }
      },
      nexttrack: () => {
        const { store, cmd, playlist } = roomRef.current;
        const s = store.get();
        const kind = nextTrackKind({
          playlistLength: s.playlist.length,
          nextEpisodeOffered:
            s.nextEpisode.state === "offered" && Boolean(s.roomMedia),
        });
        if (kind === "nextEpisode") {
          // The card's Play now
          cmd.nextEpisode({ action: "playNow" });
        } else if (kind === "queue") {
          // The queue's Play now on its first item
          playlist.play(0);
        }
      },
    };
    const enabled = new Set(actionsKey ? actionsKey.split(",") : []);
    for (const action of SESSION_ACTIONS) {
      setHandler(
        session,
        action,
        enabled.has(action) ? handlers[action] : null,
      );
    }
    return () => {
      window.clearTimeout(settle);
      for (const action of SESSION_ACTIONS) {
        setHandler(session, action, null);
      }
    };
  }, [actionsKey]);

  // Playback state and position, in step with the room
  const { roomMedia, roomPaused, roomPlaybackRate, loading } = state;
  useEffect(() => {
    const session = getSession();
    if (!session) {
      return;
    }
    let last: SentPosition | null = null;
    const sync = () => {
      const { store, player } = roomRef.current;
      const s = store.get();
      if (!s.roomMedia) {
        session.playbackState = "none";
        if (last?.state !== null) {
          setPosition(session, null);
          last = { state: null, at: Date.now(), playing: false };
        }
        return;
      }
      const playing = !s.roomPaused;
      session.playbackState = playing ? "playing" : "paused";
      const p = player.current();
      const next = sessionPosition({
        duration: player.getDuration(),
        position: p.getCurrentTime(),
        rate: p.getPlaybackRate() || s.roomPlaybackRate,
      });
      const now = Date.now();
      if (positionNeedsUpdate(last, next, now, playing)) {
        setPosition(session, next);
        last = { state: next, at: now, playing };
      }
    };
    sync();
    const id = window.setInterval(sync, POSITION_POLL_MS);
    return () => window.clearInterval(id);
  }, [roomMedia, roomPaused, roomPlaybackRate, loading]);
  useEffect(
    () => () => {
      const session = getSession();
      if (session) {
        session.playbackState = "none";
        setPosition(session, null);
      }
    },
    [],
  );
}

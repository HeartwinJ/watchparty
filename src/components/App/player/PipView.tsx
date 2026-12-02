import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  IconBadgeCc,
  IconBadgeCcFilled,
  IconCheck,
  IconPictureInPictureOff,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconRewindBackward10,
  IconRewindForward10,
} from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import { SubtitleCues } from "./SubtitleCues";
import { SubtitleChoiceList } from "./SubtitleChoiceList";
import { subtitleTrackChoices } from "./SubtitlesMenu";
import { describeSyncStatus } from "./SyncIndicator";
import type { PlaybackState } from "./usePlaybackState";
import type { SubtitleStyle } from "./useSubtitleStyle";
import type { useTextTracks } from "./useTextTracks";
import styles from "./Player.module.css";
import pip from "./Pip.module.css";

/** Controls hide after this long without the pointer moving over the window (while playing, no menu open) */
const IDLE_MS = 2000;

/**
 * The Document Picture-in-Picture window's content, portaled into its body by PlayerArea: the real <video> (moved into
 * the slot by `attach`, useDocumentPip.ts), our subtitle overlay with this device's style, and a few controls: play/
 * pause and ±10 s for everyone, the sync state, the subtitle list and "Back to tab". Click the video = play/pause.
 */
export function PipView(props: {
  room: Room;
  attach: (slot: Element | null) => void;
  tracks: ReturnType<typeof useTextTracks>;
  subtitleStyle: SubtitleStyle;
  playback: PlaybackState;
  /** The page's OSD text ("+10 s", "Volume 80%"), shown here too */
  osd: { text: string; key: number } | null;
  onTogglePlay: () => void;
  onBackToTab: () => void;
}) {
  const { room, attach, tracks, playback } = props;
  const { state, player } = room;
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(true);
  const idleTimer = useRef<number | undefined>(undefined);
  const slotRef = useRef<HTMLDivElement>(null);
  const getVideoEl = useCallback(() => player.html().getVideoEl(), [player]);

  // The <video> moves in on mount and back into the page before React removes this window's content
  useLayoutEffect(() => {
    attach(slotRef.current);
    return () => attach(null);
  }, [attach]);

  const poke = () => {
    setActive(true);
    const win = slotRef.current?.ownerDocument.defaultView ?? window;
    win.clearTimeout(idleTimer.current);
    idleTimer.current = win.setTimeout(() => setActive(false), IDLE_MS);
  };
  useLayoutEffect(() => {
    const win = slotRef.current?.ownerDocument.defaultView ?? window;
    return () => win.clearTimeout(idleTimer.current);
  }, []);

  const ghost = state.ghost;
  const seekable = player.hasDuration() && !player.isWebRTCShare() && !ghost;
  const subtitlesOn = tracks.selected >= 0;
  const idle = !active && !playback.paused && !menuOpen;
  const sync = describeSyncStatus(state.syncStatus);
  const { choices, pick } = subtitleTrackChoices(room, tracks);

  return (
    <div
      className={`${styles.player} ${pip.root}`}
      data-idle={idle}
      onPointerMove={poke}
      onPointerLeave={() => setActive(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && menuOpen) {
          setMenuOpen(false);
        }
      }}
    >
      <div ref={slotRef} className={pip.slot} />
      <SubtitleCues
        track={tracks.active}
        getMedia={getVideoEl}
        style={props.subtitleStyle}
        lift
      />
      <div
        className={styles.gestures}
        aria-hidden="true"
        onClick={() => {
          if (menuOpen) {
            setMenuOpen(false);
          } else {
            props.onTogglePlay();
          }
        }}
      />
      {props.osd && (
        <div key={props.osd.key} className={styles.osdTop} role="status">
          {props.osd.text}
        </div>
      )}

      {menuOpen && (
        <div
          className={`${styles.menu} ${pip.menu}`}
          role="dialog"
          aria-label="Subtitles"
        >
          <div className={styles.menuSection}>
            <div className={styles.menuLabel}>Subtitles</div>
            <SubtitleChoiceList
              choices={choices}
              onPick={(id) => {
                pick(id);
                setMenuOpen(false);
              }}
              leading={
                <button
                  className={styles.menuItem}
                  role="menuitemradio"
                  aria-checked={!subtitlesOn}
                  onClick={() => {
                    player.html().selectSubtitleTrack(-1);
                    tracks.refresh();
                    setMenuOpen(false);
                  }}
                >
                  <IconCheck size={16} className={styles.check} />
                  <span className={styles.grow}>Off</span>
                </button>
              }
            />
          </div>
        </div>
      )}

      <div className={pip.bar} role="toolbar" aria-label="Player controls">
        {!ghost && (
          <button
            className={styles.btn}
            aria-label={playback.paused ? "Play" : "Pause"}
            title={playback.paused ? "Play (k)" : "Pause (k)"}
            disabled={player.isPauseDisabled()}
            onClick={props.onTogglePlay}
          >
            {playback.paused ? (
              <IconPlayerPlayFilled size={20} />
            ) : (
              <IconPlayerPauseFilled size={20} />
            )}
          </button>
        )}
        {seekable && (
          <>
            <button
              className={styles.btn}
              aria-label="Back 10 seconds"
              title="Back 10 s (←)"
              onClick={() => player.roomSeekBy(-10)}
            >
              <IconRewindBackward10 size={20} />
            </button>
            <button
              className={styles.btn}
              aria-label="Forward 10 seconds"
              title="Forward 10 s (→)"
              onClick={() => player.roomSeekBy(10)}
            >
              <IconRewindForward10 size={20} />
            </button>
          </>
        )}
        <span
          className={pip.sync}
          role="status"
          aria-label={`Playback sync: ${sync.label}`}
        >
          <span className={pip.dot} data-tone={sync.tone} />
          {sync.short}
        </span>
        <span className={styles.spacer} />
        <button
          className={styles.btn}
          aria-label="Subtitles"
          title="Subtitles"
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-pressed={subtitlesOn}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {subtitlesOn ? (
            <IconBadgeCcFilled size={20} />
          ) : (
            <IconBadgeCc size={20} />
          )}
        </button>
        <button
          className={styles.btn}
          aria-label="Back to tab"
          title="Back to tab"
          onClick={props.onBackToTab}
        >
          <IconPictureInPictureOff size={20} />
        </button>
      </div>
    </div>
  );
}

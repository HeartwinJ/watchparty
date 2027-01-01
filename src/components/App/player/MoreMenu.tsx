import { IconPictureInPicture, IconRepeat } from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import { VolumeSlider } from "./VolumeSlider";
import { SPEEDS } from "./speeds";
import styles from "./Player.module.css";

/**
 * The phone's "More controls" menu: what the control bar has no room for there (everything `desktopOnly` in
 * ControlBar.tsx without another way in). Volume and picture-in-picture are for this device, speed and loop for
 * everyone, so a ghost doesn't get those.
 */
export function MoreMenu(props: {
  room: Room;
  /** 0 while muted */
  volume: number;
  volumeIcon: React.ReactNode;
  canSetVolume: boolean;
  /** Not given where picture-in-picture isn't possible */
  pip?: { open?: boolean; toggle: () => void };
}) {
  const { room, volume, pip } = props;
  const { state, player, cmd } = room;
  const rate = state.roomPlaybackRate || 1;
  const ghost = state.ghost;
  return (
    <>
      <div className={styles.menuSection}>
        <div className={styles.menuLabel}>Volume · just you</div>
        <div className={styles.moreVolume}>
          <button
            className={styles.btn}
            aria-label={volume === 0 ? "Unmute" : "Mute"}
            onClick={() => player.localToggleMute()}
          >
            {props.volumeIcon}
          </button>
          {props.canSetVolume ? (
            <>
              <VolumeSlider
                volume={volume}
                onChange={player.localSetVolume}
                className={styles.moreSlider}
              />
              <span className={styles.moreValue} aria-hidden="true">
                {Math.round(volume * 100)}%
              </span>
            </>
          ) : (
            <span className={styles.moreNote}>
              {volume === 0 ? "Muted" : "Use your device's volume buttons"}
            </span>
          )}
        </div>
      </div>
      {!ghost && (
        <div className={styles.menuSection}>
          <div className={styles.menuLabel} id="wp-more-speed">
            Speed · for everyone
          </div>
          <div className={styles.moreSpeeds}>
            <div
              className={styles.seg}
              role="group"
              aria-labelledby="wp-more-speed"
            >
              {SPEEDS.map((r) => (
                <button
                  key={r}
                  aria-pressed={rate === r}
                  onClick={() => cmd.setPlaybackRate(r)}
                >
                  {r}×
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {(!ghost || pip) && (
        <div className={styles.menuSection}>
          {!ghost && (
            <button
              className={`${styles.menuItem} ${styles.moreItem}`}
              aria-label="Loop, for everyone"
              aria-pressed={state.roomLoop}
              onClick={() => player.roomSetLoop(!state.roomLoop)}
            >
              <IconRepeat size={20} />
              <span className={styles.grow}>
                Loop
                <small>For everyone</small>
              </span>
              <span className={state.roomLoop ? styles.badge : styles.moreOff}>
                {state.roomLoop ? "On" : "Off"}
              </span>
            </button>
          )}
          {pip && (
            <button
              className={`${styles.menuItem} ${styles.moreItem}`}
              aria-label="Picture in picture, just you"
              aria-pressed={pip.open}
              onClick={pip.toggle}
            >
              <IconPictureInPicture size={20} />
              <span className={styles.grow}>
                Picture in picture
                <small>Just you</small>
              </span>
            </button>
          )}
        </div>
      )}
    </>
  );
}

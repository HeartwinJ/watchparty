import React, { useCallback, useEffect, useRef } from "react";
import {
  IconAdjustmentsHorizontal,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconBadgeCc,
  IconBadgeCcFilled,
  IconPictureInPicture,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconRepeat,
  IconRewindBackward10,
  IconRewindForward10,
  IconVolume,
  IconVolume2,
  IconVolumeOff,
  IconCheck,
  IconHeadphones,
  IconMessage,
  IconStack2,
} from "@tabler/icons-react";
import { formatTimestamp } from "../../../utils/utils";
import type { Room } from "../hooks/useRoom";
import { SeekBar } from "./SeekBar";
import { activeSponsorSegments } from "../logic/sponsorBlock";
import { episodeSegmentsFor } from "../logic/episodeSegments";
import { PlayerMenu } from "./PlayerMenu";
import { SubtitlesMenu } from "./SubtitlesMenu";
import { MoreMenu } from "./MoreMenu";
import { VolumeSlider } from "./VolumeSlider";
import { SPEEDS } from "./speeds";
import { useCanSetVolume } from "./useCanSetVolume";
import { AudioMenu, hasAudioMenu } from "./AudioMenu";
import { EpisodeList } from "../episodes/EpisodeList";
import { listedEpisode } from "../episodes/logic";
import { useEpisodePlay } from "../episodes/useEpisodePlay";
import { baseContentId } from "../picker/pickerLogic";
import { SyncIndicator } from "./SyncIndicator";
import type { PlaybackState } from "./usePlaybackState";
import type { SubtitleStyle } from "./useSubtitleStyle";
import type { useTextTracks } from "./useTextTracks";
import { formatUnread } from "./chatPanel";
import { describeBoost } from "../audioBoost";
import styles from "./Player.module.css";

export type MenuName = "subtitles" | "audio" | "speed" | "episodes" | "more";

/** The overlay control bar: seek bar, then play/±10 s/volume/time … sync/chat/CC/audio/speed/loop/PiP/fullscreen. On a phone, volume/speed/loop/PiP are in MoreMenu. */
export function ControlBar(props: {
  room: Room;
  playback: PlaybackState;
  menu: MenuName | null;
  setMenu: (menu: MenuName | null) => void;
  container: HTMLElement | null;
  fullscreen: boolean;
  phone: boolean;
  showMiniSync: boolean;
  tracks: ReturnType<typeof useTextTracks>;
  subtitleStyle: SubtitleStyle;
  setSubtitleStyle: (patch: Partial<SubtitleStyle>) => void;
  onTogglePlay: () => void;
  onHoverChange: (hovering: boolean) => void;
  /** Document Picture-in-Picture (useDocumentPip), where the browser has it; otherwise the video's own PiP */
  pip?: { open: boolean; toggle: () => void };
  /** The chat panel's button (only while the panel is available: fullscreen / sidebar collapsed) */
  chatPanel?: { open: boolean; unread: number; onToggle: () => void };
}) {
  const { room, playback, menu, setMenu, fullscreen, phone } = props;
  const { state, player, cmd } = room;
  const ccRef = useRef<HTMLButtonElement>(null);
  const speedRef = useRef<HTMLButtonElement>(null);
  const audioRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const episodesRef = useRef<HTMLButtonElement>(null);
  // An episode from the source picker is playing: its show's episodes can be listed
  const episode = listedEpisode(state);
  const closeMenu = useCallback(() => setMenu(null), [setMenu]);
  const episodePlay = useEpisodePlay(room, {
    open: menu === "episodes",
    onPlayed: () => {
      if (menu === "episodes") {
        closeMenu();
      }
    },
  });
  useEffect(() => {
    if (menu === "episodes" && !episode) {
      // The room moved on to something without episodes
      closeMenu();
    }
  }, [menu, episode, closeMenu]);
  useEffect(() => {
    if (menu === "more" && !phone) {
      // Turned sideways: the bar has room for everything again
      closeMenu();
    }
  }, [menu, phone, closeMenu]);
  const canSetVolume = useCanSetVolume(phone);
  const seekable = player.hasDuration() && !player.isWebRTCShare();
  const pauseDisabled = player.isPauseDisabled();
  const youtube = player.usingYoutube();
  const audioMenu = hasAudioMenu(room);
  const boosted = !youtube && state.audioBoostStatus === "on";
  const subtitlesOn = youtube
    ? player.youtube().isSubtitled()
    : props.tracks.selected >= 0;
  const roomRate = state.roomPlaybackRate || 1;
  const volume = playback.muted ? 0 : playback.volume;
  const canPip =
    !youtube &&
    (Boolean(props.pip) ||
      (typeof document !== "undefined" &&
        Boolean((document as any).pictureInPictureEnabled)));
  const sheet = phone && !fullscreen;
  // Ghost spectate: no controls that act for everyone (play/pause, seek, speed, loop)
  const ghost = state.ghost;
  const VolumeIcon =
    volume === 0 ? IconVolumeOff : volume < 0.5 ? IconVolume2 : IconVolume;

  const togglePip = async () => {
    if (props.pip) {
      props.pip.toggle();
      return;
    }
    try {
      if ((document as any).pictureInPictureElement) {
        await (document as any).exitPictureInPicture();
      } else {
        await (
          player.html().getVideoEl() as HTMLVideoElement
        ).requestPictureInPicture();
      }
    } catch (e) {
      console.warn(e);
    }
  };

  const toggleMenu = (name: MenuName) => setMenu(menu === name ? null : name);

  return (
    <div
      className={styles.controls}
      onPointerEnter={(e) =>
        e.pointerType === "mouse" && props.onHoverChange(true)
      }
      onPointerLeave={(e) =>
        e.pointerType === "mouse" && props.onHoverChange(false)
      }
      // Clicks on the controls never reach the click-to-pause layer
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {seekable && !ghost && (
        <SeekBar
          currentTime={playback.currentTime}
          duration={playback.duration}
          buffered={playback.buffered}
          onSeek={player.roomSeek}
          segments={activeSponsorSegments(
            state.sponsorSegments,
            state.roomSettings.sponsorBlock,
            state.roomMedia,
          )}
          episodeSegments={episodeSegmentsFor(
            state.episodeSegments,
            state.roomMedia,
          )}
        />
      )}
      <div className={styles.row} role="toolbar" aria-label="Player controls">
        {!ghost && (
          <button
            className={styles.btn}
            aria-label={playback.paused ? "Play" : "Pause"}
            title={playback.paused ? "Play (k)" : "Pause (k)"}
            disabled={pauseDisabled}
            onClick={props.onTogglePlay}
          >
            {playback.paused ? (
              <IconPlayerPlayFilled size={22} />
            ) : (
              <IconPlayerPauseFilled size={22} />
            )}
          </button>
        )}
        {seekable && !ghost && (
          <>
            <button
              className={`${styles.btn} ${styles.desktopOnly} ${styles.skipBtn}`}
              aria-label="Back 10 seconds"
              title="Back 10 s (←)"
              onClick={() => player.roomSeekBy(-10)}
            >
              <IconRewindBackward10 size={22} />
            </button>
            <button
              className={`${styles.btn} ${styles.desktopOnly} ${styles.skipBtn}`}
              aria-label="Forward 10 seconds"
              title="Forward 10 s (→)"
              onClick={() => player.roomSeekBy(10)}
            >
              <IconRewindForward10 size={22} />
            </button>
          </>
        )}
        <div className={`${styles.volume} ${styles.desktopOnly}`}>
          <button
            className={styles.btn}
            aria-label={volume === 0 ? "Unmute" : "Mute"}
            title="Mute (m)"
            onClick={() => player.localToggleMute()}
          >
            <VolumeIcon size={22} />
          </button>
          {boosted && (
            <span
              className={styles.boostBadge}
              title="Volume boost / Night mode (Audio menu)"
            >
              {describeBoost(state.audioBoost)}
            </span>
          )}
          <VolumeSlider
            volume={volume}
            onChange={player.localSetVolume}
            className={styles.volumeSlider}
          />
        </div>
        {seekable ? (
          <span className={styles.time}>
            {formatTimestamp(playback.currentTime) || "0:00"}
            {!state.isLiveStream && (
              <span className={styles.duration}>
                {" "}
                / {formatTimestamp(playback.duration)}
              </span>
            )}
          </span>
        ) : null}
        {state.isLiveStream && <span className={styles.live}>LIVE</span>}
        <span className={styles.spacer} />
        {state.convertProgress !== undefined && (
          <span className={`${styles.convert} ${styles.desktopOnly}`}>
            {(state.convertProgress * 100).toFixed(1)}% converted
          </span>
        )}
        {props.showMiniSync && (
          <SyncIndicator
            room={room}
            variant="mini"
            portalTarget={fullscreen ? props.container : undefined}
          />
        )}
        {props.chatPanel && (
          <button
            className={styles.btn}
            aria-label={
              props.chatPanel.open
                ? "Hide chat"
                : props.chatPanel.unread > 0
                  ? `Show chat (${props.chatPanel.unread} unread)`
                  : "Show chat"
            }
            title={
              props.chatPanel.open
                ? "Hide chat (Shift + c)"
                : "Show chat (Shift + c)"
            }
            aria-pressed={props.chatPanel.open}
            onClick={props.chatPanel.onToggle}
          >
            <IconMessage size={22} />
            {!props.chatPanel.open && props.chatPanel.unread > 0 && (
              <span className={styles.chatBadge} aria-hidden="true">
                {formatUnread(props.chatPanel.unread)}
              </span>
            )}
          </button>
        )}
        {episode && (
          <button
            ref={episodesRef}
            className={styles.btn}
            aria-label="Episodes"
            title="Episodes"
            aria-haspopup="dialog"
            aria-expanded={menu === "episodes"}
            aria-controls="wp-menu-episodes"
            onClick={() => toggleMenu("episodes")}
          >
            <IconStack2 size={22} />
          </button>
        )}
        <button
          ref={ccRef}
          className={styles.btn}
          aria-label="Subtitles"
          title="Subtitles"
          aria-haspopup="dialog"
          aria-expanded={menu === "subtitles"}
          aria-controls="wp-menu-subtitles"
          aria-pressed={subtitlesOn}
          onClick={() => toggleMenu("subtitles")}
        >
          {subtitlesOn ? (
            <IconBadgeCcFilled size={22} />
          ) : (
            <IconBadgeCc size={22} />
          )}
        </button>
        {audioMenu && (
          <button
            ref={audioRef}
            className={styles.btn}
            aria-label="Audio"
            title="Audio: track, volume boost, Night mode"
            aria-haspopup="dialog"
            aria-expanded={menu === "audio"}
            aria-controls="wp-menu-audio"
            aria-pressed={boosted}
            onClick={() => toggleMenu("audio")}
          >
            <IconHeadphones size={22} />
          </button>
        )}
        {!ghost && (
          <button
            ref={speedRef}
            className={`${styles.btn} ${styles.textBtn} ${styles.desktopOnly}`}
            aria-label={`Playback speed ${roomRate}×`}
            title="Speed (for everyone)"
            aria-haspopup="dialog"
            aria-expanded={menu === "speed"}
            aria-controls="wp-menu-speed"
            onClick={() => toggleMenu("speed")}
          >
            {roomRate}×
          </button>
        )}
        {!ghost && (
          <button
            className={`${styles.btn} ${styles.desktopOnly}`}
            aria-label="Loop"
            title="Loop (for everyone)"
            aria-pressed={state.roomLoop}
            onClick={() => player.roomSetLoop(!state.roomLoop)}
          >
            <IconRepeat size={22} />
          </button>
        )}
        {canPip && (
          <button
            className={`${styles.btn} ${styles.desktopOnly}`}
            aria-label="Picture in picture"
            title="Picture in picture"
            aria-pressed={props.pip ? props.pip.open : undefined}
            onClick={togglePip}
          >
            <IconPictureInPicture size={22} />
          </button>
        )}
        {phone && (
          <button
            ref={moreRef}
            className={`${styles.btn} ${styles.moreBtn}`}
            aria-label="More controls"
            title="More controls"
            aria-haspopup="dialog"
            aria-expanded={menu === "more"}
            aria-controls="wp-menu-more"
            onClick={() => toggleMenu("more")}
          >
            <IconAdjustmentsHorizontal size={22} />
          </button>
        )}
        <button
          className={styles.btn}
          aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
          title={fullscreen ? "Exit fullscreen (f)" : "Fullscreen (f)"}
          onClick={() => player.toggleFullscreen()}
        >
          {fullscreen ? (
            <IconArrowsMinimize size={22} />
          ) : (
            <IconArrowsMaximize size={22} />
          )}
        </button>
      </div>

      <PlayerMenu
        open={menu === "episodes" && Boolean(episode)}
        onClose={closeMenu}
        target={props.container}
        sheet={sheet}
        label="Episodes"
        id="wp-menu-episodes"
        size="drawer"
        trigger={episodesRef}
      >
        {episode && (
          <EpisodeList
            key={baseContentId(episode.id)}
            room={room}
            current={episode}
            play={episodePlay}
            onClose={closeMenu}
          />
        )}
      </PlayerMenu>
      <PlayerMenu
        open={menu === "subtitles"}
        onClose={() => setMenu(null)}
        target={props.container}
        sheet={sheet}
        label="Subtitles"
        id="wp-menu-subtitles"
        trigger={ccRef}
      >
        <SubtitlesMenu
          room={room}
          tracks={props.tracks}
          style={props.subtitleStyle}
          setStyle={props.setSubtitleStyle}
          onClose={() => setMenu(null)}
        />
      </PlayerMenu>
      <PlayerMenu
        open={menu === "audio" && audioMenu}
        onClose={() => setMenu(null)}
        target={props.container}
        sheet={sheet}
        label="Audio"
        id="wp-menu-audio"
        trigger={audioRef}
      >
        <AudioMenu room={room} />
      </PlayerMenu>
      <PlayerMenu
        open={menu === "speed" && !ghost}
        onClose={() => setMenu(null)}
        target={props.container}
        sheet={sheet}
        label="Playback speed"
        id="wp-menu-speed"
        size="small"
        trigger={speedRef}
      >
        <div className={styles.menuSection}>
          <div className={styles.menuLabel}>Speed · for everyone</div>
          <div role="menu" aria-label="Playback speed">
            {SPEEDS.map((r) => (
              <button
                key={r}
                className={styles.menuItem}
                role="menuitemradio"
                aria-checked={roomRate === r}
                onClick={() => {
                  cmd.setPlaybackRate(r);
                  setMenu(null);
                }}
              >
                <IconCheck size={16} className={styles.check} />
                <span className={styles.grow}>
                  {r === 1 ? "Normal" : `${r}×`}
                </span>
              </button>
            ))}
          </div>
        </div>
      </PlayerMenu>
      <PlayerMenu
        open={menu === "more" && phone}
        onClose={closeMenu}
        target={props.container}
        sheet={sheet}
        label="More controls"
        id="wp-menu-more"
        size="more"
        trigger={moreRef}
        returnFocus
      >
        <MoreMenu
          room={room}
          volume={volume}
          volumeIcon={<VolumeIcon size={22} />}
          canSetVolume={canSetVolume}
          pip={
            canPip
              ? {
                  open: props.pip?.open,
                  toggle: () => {
                    // First: the browser only allows it during the tap
                    void togglePip();
                    closeMenu();
                    moreRef.current?.focus();
                  },
                }
              : undefined
          }
        />
      </PlayerMenu>
    </div>
  );
}

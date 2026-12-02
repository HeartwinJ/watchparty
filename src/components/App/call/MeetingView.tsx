import { useState } from "react";
import { Button } from "@mantine/core";
import {
  IconHeadset,
  IconMicrophoneOff,
  IconVideoOff,
} from "@tabler/icons-react";
import { UserAvatar } from "../../Avatar/Avatar";
import type { Room } from "../hooks/useRoom";
import { useRoomUi } from "../ui/RoomUi";
import { inCall, memberConnection, type CallUiState } from "./callReducer";
import { CameraButton, MicButton } from "./CallControl";
import { isTransmitting } from "./logic";
import { meetingGridLayout, type Size } from "./tileLayout";
import { useCallVideo, type VideoSnapshot } from "./videoStreams";
import { TileVideo, useSize } from "./VideoTiles";
import styles from "./MeetingView.module.css";
import { openPickTogether } from "../pick/PickTogether";

/** Gap between the tiles, px (phones get a little less) */
const gapFor = (phone: boolean) => (phone ? 6 : 8);

/**
 * The meeting view: while nothing plays and people are in the voice call (showMeeting, meeting.ts), the player area
 * is a grid of the call's members, one tile each in join order, us included ("You"). A tile shows the camera when it's
 * on and frames arrive, otherwise the avatar and name; plus speaking ring, muted mic, camera off and "Reconnecting…".
 * A bar at the bottom keeps "Play something" (and Join call / mic / camera) at hand. Rendered inside PlayerArea, so
 * it works in fullscreen; the floating tile strip (VideoTiles) is hidden meanwhile. The grid itself takes no clicks
 * (double-click still goes to the player's gesture layer: fullscreen).
 */
export const MeetingView = ({
  room,
  fullscreen,
  phone,
}: {
  room: Room;
  fullscreen: boolean;
  phone: boolean;
}) => {
  const { state, clientId, call } = room;
  const ui = useRoomUi();
  const c = state.call;
  const joined = inCall(c);
  const video = useCallVideo(call.video);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const area = useSize(stageEl);
  const gap = gapFor(phone);
  const layout = meetingGridLayout(c.members.length, area, { gap });
  const count = c.members.length;
  // The phone layout already says "Nothing playing" with a Pick button right under the player: keep the bar short
  const compact = phone && !fullscreen;

  const joinCall = () => {
    // The call panel (mic picker, camera preview) lives in the top bar, which fullscreen hides: join right away there
    if (fullscreen) {
      void call.join();
    } else {
      ui.setCallPanelOpen(true);
    }
  };

  return (
    <div
      className={styles.meeting}
      data-phone={phone || undefined}
      role="region"
      aria-label="Voice call"
    >
      <div ref={setStageEl} className={styles.stage}>
        {layout.tile.width > 0 && (
          <div
            className={styles.grid}
            style={{
              gap,
              width: layout.cols * layout.tile.width + (layout.cols - 1) * gap,
            }}
          >
            {c.members.map((m) => (
              <MeetingTile
                key={m.clientId}
                member={m}
                call={c}
                selfId={clientId}
                video={video}
                size={layout.tile}
                name={state.nameMap[m.clientId] || "Someone"}
                picture={state.pictureMap[m.clientId]}
              />
            ))}
          </div>
        )}
      </div>
      <div className={styles.bar}>
        <span className={styles.summary}>
          {!compact && (
            <span className={styles.summaryTitle}>Nothing playing</span>
          )}
          <span className={styles.summaryCount}>{count} in the call</span>
        </span>
        <span className={styles.actions}>
          {joined ? (
            <>
              <MicButton room={room} />
              <CameraButton room={room} />
            </>
          ) : (
            <Button
              size={phone ? "xs" : "sm"}
              leftSection={<IconHeadset size={16} />}
              loading={c.busy}
              onClick={joinCall}
            >
              Join call
            </Button>
          )}
          {!compact && (
            <Button
              size={phone ? "xs" : "sm"}
              variant="light"
              onClick={ui.openPicker}
            >
              Play something
            </Button>
          )}
          {!compact && !state.ghost && (
            <Button
              size={phone ? "xs" : "sm"}
              variant="subtle"
              onClick={() => openPickTogether(room)}
            >
              Pick together
            </Button>
          )}
        </span>
      </div>
    </div>
  );
};

/** One person in the meeting grid */
const MeetingTile = ({
  member,
  call,
  selfId,
  video,
  size,
  name,
  picture,
}: {
  member: CallMember;
  call: CallUiState;
  selfId: string;
  video: VideoSnapshot;
  size: Size;
  name: string;
  picture?: string;
}) => {
  const isMe = member.clientId === selfId;
  const joined = inCall(call);
  // Our own tile follows this device's camera; others' video only arrives while we're in the call (peer connections)
  const camera = isMe ? call.camera : member.camera;
  const remote = joined ? video.remote[member.clientId] : undefined;
  const stream = isMe ? video.local : remote?.stream;
  const live = isMe
    ? Boolean(video.local) && call.camera
    : Boolean(remote?.live);
  const showVideo = Boolean(camera && stream && live);
  const muted = isMe ? joined && !isTransmitting(call) : member.muted;
  const reconnecting =
    member.reconnecting ||
    (joined && memberConnection(call, member, selfId) === "reconnecting") ||
    (isMe && call.status === "joining");
  const speaking = call.speaking.includes(member.clientId);
  const label = [
    isMe ? "You" : name,
    muted ? "muted" : null,
    camera ? "camera on" : "camera off",
    speaking ? "speaking" : null,
    reconnecting ? "reconnecting" : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div
      className={styles.tile}
      style={{ width: size.width, height: size.height }}
      role="group"
      aria-label={label}
      data-client-id={member.clientId}
      data-speaking={speaking || undefined}
      data-video={showVideo || undefined}
    >
      {showVideo && stream ? (
        <TileVideo stream={stream} mirrored={isMe} className={styles.video} />
      ) : (
        <span className={styles.placeholder}>
          <UserAvatar
            id={member.clientId}
            name={name}
            picture={picture}
            size={Math.round(Math.max(28, Math.min(size.height * 0.36, 112)))}
            speaking={speaking}
          />
        </span>
      )}
      {reconnecting && <span className={styles.state}>Reconnecting…</span>}
      <span className={styles.label}>
        {muted && (
          <IconMicrophoneOff
            size={14}
            className={styles.muted}
            aria-hidden="true"
          />
        )}
        {!camera && (
          <IconVideoOff
            size={14}
            className={styles.camOff}
            aria-hidden="true"
          />
        )}
        <span className={styles.name}>{isMe ? "You" : name}</span>
      </span>
    </div>
  );
};

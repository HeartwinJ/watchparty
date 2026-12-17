import React, { useCallback, useEffect, useRef, useState } from "react";
import { setRoomActivity } from "../../pwa/pwa";
import { useMediaQuery } from "@mantine/hooks";
import { useRoom, type Room } from "./hooks/useRoom";
import { useMediaSession } from "./hooks/useMediaSession";
import { RoomMessages } from "./RoomMessages";
import { PlayerArea } from "./PlayerArea";
import { RoomUiProvider, useRoomUi } from "./ui/RoomUi";
import { useWatchLaterSync } from "./watchlist/useWatchLater";
import { RoomTopBar } from "./shell/RoomTopBar";
import { SidePanels } from "./shell/SidePanels";
import { NowPlayingStrip } from "./shell/NowPlayingStrip";
import { RoomSettingsModal } from "./shell/RoomSettingsModal";
import { useScheduleAlarm } from "./shell/Schedule";
import { useRoomNotifications } from "./hooks/useRoomNotifications";
import { useNotificationPrompt } from "./shell/Notifications";
import { titleWithBadge } from "../../utils/notifications";
import { GuestNamePrompt } from "./shell/GuestNamePrompt";
import { BottomSheetHandle, useBottomSheet } from "./shell/BottomSheet";
import { SidebarResizeHandle, useSidebarWidth } from "./shell/SidebarResize";
import { useSlashShortcut } from "./shell/shortcuts";
import { shortMediaTitle } from "./shell/roomInfo";
import { recordRecentRoom } from "../../utils/recentRooms";
import { roomDisplayName } from "../../utils/rooms";
import { usePendingPicker } from "./hooks/usePendingPicker";
import { useAuth } from "../AuthGate/AuthGate";
import { RoomDeleted } from "../StatusPage/RoomDeleted";
import styles from "./App.module.css";
import { SourcePicker } from "./picker/SourcePicker";
import { PickTogether } from "./pick/PickTogether";

const noop = () => {};

/** Phone layout cut-off (design README: ≤ 768 px) */
export const PHONE_QUERY = "(max-width: 768px)";

/** The room page (/watch/:roomId). State and behavior live in hooks/useRoom.ts; see README.md. */
export const App = ({ urlRoomId }: { urlRoomId: string }) => {
  const room = useRoom(urlRoomId);
  const { role } = useAuth();
  if (room.state.roomDeleted) {
    return (
      <RoomDeleted
        by={room.state.roomDeleted.by}
        canGoHome={role === "account"}
      />
    );
  }
  return (
    <RoomUiProvider>
      <RoomLayout room={room} roomId={urlRoomId} />
    </RoomUiProvider>
  );
};

/**
 * Desktop: CSS grid with the top bar (52px) over the stage and a resizable, collapsible sidebar.
 * Phone (≤ 768px): top bar (48px), 16:9 video, now-playing strip, and the sidebar as a bottom sheet.
 * The sidebar panels stay mounted in the same place in the tree across breakpoints so chat keeps its state.
 */
const RoomLayout = ({ room, roomId }: { room: Room; roomId: string }) => {
  const { state } = room;
  const ui = useRoomUi();
  const isPhone = useMediaQuery(PHONE_QUERY, false, {
    getInitialValueInEffect: false,
  });
  const sidebar = useSidebarWidth();
  const nowStripRef = useRef<HTMLDivElement>(null);
  const sheet = useBottomSheet({
    enabled: isPhone,
    dockedEdgeRef: nowStripRef,
  });

  // A ghost (view only) can't change what's playing
  useSlashShortcut(state.ghost ? noop : ui.openPicker);
  usePendingPicker(roomId, ui.openPickerAt);
  useRecentRoom(room, roomId);
  useWatchLaterSync(room, roomId);
  useInstallNudgeActivity(room);
  const roomName = roomDisplayName(roomId, state.roomSettings.title);
  // Background notifications and the tab title's unread count (room setting, each person opts in)
  const notify = useRoomNotifications(room, roomId, roomName);
  useNotificationPrompt(notify.status, state.connection === "connected");
  useRoomDocumentTitle(room, roomId, notify.unread);
  useMediaSession(room, roomName);
  // "It's time: …" at the scheduled start
  useScheduleAlarm(room, roomId, notify.notifySchedule);

  // Unread chat counts while the chat isn't visible (collapsed sidebar, minimised sheet or another tab)
  const panelsVisible = isPhone ? sheet.snap !== "min" : !ui.sidebarCollapsed;

  const collapsed = !isPhone && ui.sidebarCollapsed;
  const roomStyle = {
    "--room-sidebar-w": `${collapsed ? 0 : sidebar.width}px`,
    "--room-sidebar-inner-w": `${sidebar.width}px`,
  } as React.CSSProperties;

  return (
    <div
      className={styles.room}
      data-layout={isPhone ? "phone" : "desktop"}
      data-sidebar={collapsed ? "collapsed" : "open"}
      data-resizing={sidebar.resizing || undefined}
      style={roomStyle}
    >
      <RoomTopBar room={room} roomId={roomId} isPhone={isPhone} />
      <main className={styles.stage} aria-label="Video">
        <div className={styles.player}>
          {/* The player fills this box; fullscreen is handled inside it */}
          <PlayerArea
            room={room}
            roomName={roomDisplayName(roomId, state.roomSettings.title)}
          />
        </div>
      </main>
      {isPhone && <NowPlayingStrip room={room} ref={nowStripRef} />}
      <aside
        className={styles.sidebar}
        aria-label="Chat, queue, history and people"
        data-snap={isPhone ? sheet.snap : undefined}
        data-dragging={sheet.dragging || undefined}
        style={isPhone ? sheet.style : undefined}
      >
        {isPhone ? (
          <BottomSheetHandle sheet={sheet} />
        ) : (
          <SidebarResizeHandle sidebar={sidebar} hidden={collapsed} />
        )}
        <div className={styles.sidebarInner}>
          <SidePanels
            room={room}
            visible={panelsVisible}
            onTabSelect={() => {
              if (isPhone && sheet.snap === "min") {
                sheet.setSnap("docked");
              }
            }}
          />
        </div>
      </aside>
      <RoomMessages room={room} />
      <RoomSettingsModal
        room={room}
        roomId={roomId}
        notifyStatus={notify.status}
      />
      {/* A ghost never names itself (it's never listed) */}
      {!state.ghost && <GuestNamePrompt room={room} />}
      <SourcePicker room={room} />
      <PickTogether room={room} />
    </div>
  );
};

/** Tells the install nudge (pwa/) whether a video plays here and whether this is a ghost */
function useInstallNudgeActivity(room: Room) {
  const { roomMedia, roomPaused, ghost } = room.state;
  const playing = Boolean(roomMedia) && !roomPaused;
  useEffect(() => setRoomActivity({ playing, ghost }), [playing, ghost]);
  useEffect(() => () => setRoomActivity(null), []);
}

/** Remembers this room (and the title of what's playing) for the home page's recent rooms. */
function useRecentRoom(room: Room, roomId: string) {
  const { roomMedia, connection } = room.state;
  const connected = connection === "connected";
  const displayName = room.getMediaDisplayName(roomMedia);
  const title = shortMediaTitle(roomMedia, displayName);
  const [recorded, setRecorded] = useState(false);
  const record = useCallback(
    (lastTitle?: string) => recordRecentRoom({ roomId, lastTitle }),
    [roomId],
  );
  useEffect(() => {
    if (connected && !recorded) {
      record();
      setRecorded(true);
    }
  }, [connected, recorded, record]);
  // The room title from room settings. Skip the initial default (REC:roomSettings arrives just after connecting) so
  // it doesn't erase the stored title.
  const { roomSettings } = room.state;
  const initialSettings = useRef(roomSettings).current;
  useEffect(() => {
    if (roomSettings !== initialSettings) {
      recordRecentRoom({ roomId, roomTitle: roomSettings.title });
    }
  }, [roomId, roomSettings, initialSettings]);
  useEffect(() => {
    // Shares only make sense while they're live, so don't remember them as the room's title
    if (connected && roomMedia.startsWith("http")) {
      record(title);
    }
  }, [connected, roomMedia, title, record]);
}

/** The tab title: the room's title (room settings) or its generated name, with "(3) " while there's unread chat. */
function useRoomDocumentTitle(room: Room, roomId: string, unread = 0) {
  const name = roomDisplayName(roomId, room.state.roomSettings.title);
  const previous = useRef<string | null>(null);
  useEffect(() => {
    previous.current ??= document.title;
    return () => {
      if (previous.current !== null) {
        document.title = previous.current;
        previous.current = null;
      }
    };
  }, []);
  useEffect(() => {
    document.title = titleWithBadge(`${name} · WatchParty`, unread);
  }, [name, unread]);
}

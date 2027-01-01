import {
  ActionIcon,
  Button,
  Indicator,
  Kbd,
  Menu,
  Tooltip,
  UnstyledButton,
} from "@mantine/core";
import {
  IconArrowLeft,
  IconCards,
  IconDots,
  IconDownload,
  IconKeyboard,
  IconLayoutSidebarRight,
  IconKey,
  IconLink,
  IconLogin,
  IconLogout,
  IconPencil,
  IconPlayerStop,
  IconSearch,
  IconSettings,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import { useRef, useState } from "react";
import { DeleteRoomModal } from "../../DeleteRoomModal/DeleteRoomModal";
import { AccountModal } from "../../Account/AccountModal";
import { navigate } from "../../../router";
import { roomDisplayName } from "../../../utils/rooms";
import { useAuth } from "../../AuthGate/AuthGate";
import { canControlRoom } from "../roomState";
import { AvatarStack } from "../../Avatar/Avatar";
import { Brand } from "../../Brand/Brand";
import type { Room } from "../hooks/useRoom";
import { useRoomUi } from "../ui/RoomUi";
import { copyInviteLink, inviteLinkWithPassword, roomPassword } from "./invite";
import { canDownloadVideo, downloadRoomVideo } from "./download";
import { shortMediaTitle } from "./roomInfo";
import { requestShortcutsOverlay } from "./shortcuts";
import styles from "./Shell.module.css";
import { SyncIndicator } from "../PlayerArea";
import { ConvertStatus } from "../picker/ConvertStatus";
import { CallControl } from "../call/CallControl";
import { openPickTogether, PickPill } from "../pick/PickTogether";
import { canStopMedia } from "../logic/media";
import { GhostIndicator } from "./GhostIndicator";
import { ScheduleChip } from "./Schedule";
import { showMeeting } from "../call/meeting";
import { RoomSwitcher } from "../../RoomSwitcher/RoomSwitcher";

/**
 * The room's top bar: home link, room name, the source-picker trigger, sync status, avatars, the Rooms switcher
 * (accounts), invite, sidebar toggle and the overflow menu. On phones only the room name, sync, invite and menu remain.
 */
export const RoomTopBar = ({
  room,
  roomId,
  isPhone,
}: {
  room: Room;
  roomId: string;
  isPhone: boolean;
}) => {
  const { state } = room;
  const ui = useRoomUi();
  const { authRequired, login, logout, role } = useAuth();
  // Signed in: Home, "Leave room", "Log out"; anonymous guests: "Log in". Room controls: the host and the platform owner.
  const hasAccount = role === "account";
  const canControl = canControlRoom(state);
  // Ghost spectate: view only (no picker, call or stop; canControlRoom is false)
  const ghost = state.ghost;
  const title = shortMediaTitle(
    state.roomMedia,
    room.getMediaDisplayName(state.roomMedia),
  );
  const canStopVideo =
    !ghost && canStopMedia(state.roomMedia, state.participants);
  // The host and the platform owner, while an AIOStreams stream is on (the server checks again)
  const canDownload = canDownloadVideo(state);
  const roomName = roomDisplayName(roomId, state.roomSettings.title);
  const people = state.participants.map((p) => ({
    id: p.id,
    name: state.nameMap[p.id],
    picture: state.pictureMap[p.id],
  }));
  const unread = ui.sidebarCollapsed && state.unreadCount > 0;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [accountOpen, setAccountOpen] = useState(false);

  return (
    <header className={styles.topbar}>
      {/* Guests can't go Home, so their logo isn't a link */}
      {!isPhone && <Brand showWord={false} link={hasAccount} />}
      <UnstyledButton
        className={styles.roomName}
        onClick={ui.openSettings}
        title="Room settings"
      >
        <span className={styles.ellipsis}>{roomName}</span>
        {/* Only the host can rename the room (everyone else's settings are only "On this device") */}
        {canControl && (
          <IconPencil size={14} aria-hidden="true" className={styles.dim} />
        )}
      </UnstyledButton>

      {!isPhone && !ghost && (
        <UnstyledButton
          className={styles.pickerTrigger}
          onClick={ui.openPicker}
          aria-label={
            title
              ? `Now playing: ${title}. Change what's playing`
              : "Choose something to watch"
          }
          aria-keyshortcuts="/"
          title="Change what's playing (/)"
        >
          <IconSearch size={16} aria-hidden="true" />
          {title && (
            <>
              <span className={styles.now}>{title}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span className={styles.placeholder}>
            {title ? "Play something else…" : "Paste a link or search…"}
          </span>
          <Kbd size="xs" className={styles.kbd}>
            /
          </Kbd>
        </UnstyledButton>
      )}

      <div className={styles.topbarRight}>
        <GhostIndicator room={room} isPhone={isPhone} />
        {/* The empty player shows the countdown itself; the chip is for when something else is on screen */}
        {(state.roomMedia || showMeeting(state)) && (
          <ScheduleChip
            schedule={state.schedule}
            roomName={roomName}
            isPhone={isPhone}
            onClick={ui.openSettings}
          />
        )}
        <ConvertStatus status={room.convert.status} />
        <SyncIndicator room={room} />
        {!isPhone && people.length > 0 && (
          <span className={styles.avatars}>
            <AvatarStack users={people} speaking={state.call.speaking} />
          </span>
        )}
        {!isPhone && <PickPill room={room} />}
        {!ghost && <CallControl room={room} isPhone={isPhone} />}
        {/* Jump to another of your rooms: accounts only (guests have just this room), never for ghosts */}
        {hasAccount && !ghost && (
          <RoomSwitcher currentRoomId={roomId} compact />
        )}
        <InviteButton
          isPhone={isPhone}
          password={canControl ? roomPassword(state.roomAccess) : undefined}
        />
        {!isPhone && (
          <Tooltip
            label={ui.sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
            openDelay={400}
          >
            <Indicator
              disabled={!unread}
              size={8}
              offset={7}
              color="copper"
              processing={false}
            >
              <ActionIcon
                variant={ui.sidebarCollapsed ? "subtle" : "light"}
                color={ui.sidebarCollapsed ? "gray" : "copper"}
                size={36}
                onClick={ui.toggleSidebar}
                aria-label={
                  ui.sidebarCollapsed
                    ? `Show sidebar${unread ? `, ${state.unreadCount} unread messages` : ""}`
                    : "Hide sidebar"
                }
                aria-pressed={!ui.sidebarCollapsed}
              >
                <IconLayoutSidebarRight size={20} />
              </ActionIcon>
            </Indicator>
          </Tooltip>
        )}
        <Menu position="bottom-end" width={240} zIndex={400} withinPortal>
          <Menu.Target>
            <ActionIcon
              ref={moreRef}
              variant="subtle"
              color="gray"
              size={36}
              aria-label="More options"
            >
              <IconDots size={20} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown
            // So a dialog opened from here gives the focus back to the button, not to an item that's gone
            onClickCapture={() => moreRef.current?.focus()}
          >
            {!ghost && (
              <Menu.Item
                leftSection={<IconSearch size={16} />}
                rightSection={<Kbd size="xs">/</Kbd>}
                onClick={ui.openPicker}
              >
                Change video
              </Menu.Item>
            )}
            {!ghost && (
              <Menu.Item
                leftSection={<IconCards size={16} />}
                onClick={() => openPickTogether(room)}
              >
                Pick together
              </Menu.Item>
            )}
            {canStopVideo && (
              <Menu.Item
                leftSection={<IconPlayerStop size={16} />}
                onClick={() => room.cmd.stopVideo()}
              >
                Stop video
              </Menu.Item>
            )}
            {canDownload && (
              <Menu.Item
                leftSection={<IconDownload size={16} />}
                onClick={() => void downloadRoomVideo(roomId)}
              >
                Download video
              </Menu.Item>
            )}
            <Menu.Item
              leftSection={<IconSettings size={16} />}
              onClick={ui.openSettings}
            >
              Room settings
            </Menu.Item>
            <Menu.Item
              leftSection={<IconKeyboard size={16} />}
              rightSection={<Kbd size="xs">?</Kbd>}
              onClick={requestShortcutsOverlay}
            >
              Keyboard shortcuts
            </Menu.Item>
            {hasAccount && (
              <>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconArrowLeft size={16} />}
                  onClick={() => navigate("/")}
                >
                  Leave room
                </Menu.Item>
              </>
            )}
            {canControl && (
              <Menu.Item
                color="var(--wp-danger)"
                leftSection={<IconTrash size={16} />}
                onClick={() => setConfirmDelete(true)}
              >
                Delete room
              </Menu.Item>
            )}
            {authRequired && !hasAccount && (
              <>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconLogin size={16} />}
                  onClick={login}
                >
                  Log in
                </Menu.Item>
              </>
            )}
            {authRequired && hasAccount && (
              <>
                <Menu.Divider />
                <Menu.Item
                  leftSection={<IconUser size={16} />}
                  onClick={() => setAccountOpen(true)}
                >
                  Account
                </Menu.Item>
              </>
            )}
            {authRequired && hasAccount && (
              <Menu.Item
                color="var(--wp-danger)"
                leftSection={<IconLogout size={16} />}
                onClick={logout}
              >
                Log out
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      </div>
      {canControl && (
        <DeleteRoomModal
          opened={confirmDelete}
          roomName={roomName}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            // The server answers with REC:roomDeleted, which takes us Home
            room.cmd.deleteRoom();
            setConfirmDelete(false);
          }}
        />
      )}
      {authRequired && hasAccount && (
        <AccountModal
          opened={accountOpen}
          onClose={() => setAccountOpen(false)}
        />
      )}
    </header>
  );
};

/**
 * "Invite": copies the room link. With a room password (the host), a menu offers the plain link (guests type the
 * password) or the link with the password in its fragment.
 */
const InviteButton = ({
  isPhone,
  password,
}: {
  isPhone: boolean;
  password: string | undefined;
}) => {
  const trigger = (onClick?: () => void) =>
    isPhone ? (
      <ActionIcon
        variant="default"
        size={36}
        aria-label={password ? "Invite" : "Copy invite link"}
        onClick={onClick}
      >
        <IconLink size={18} />
      </ActionIcon>
    ) : (
      <Button
        variant="default"
        size="sm"
        h={30}
        px={10}
        className={styles.invite}
        leftSection={<IconLink size={16} />}
        onClick={onClick}
        aria-label={password ? "Invite" : "Copy invite link"}
      >
        <span className={styles.inviteLabel}>Invite</span>
      </Button>
    );
  if (!password) {
    return trigger(() => copyInviteLink());
  }
  return (
    <Menu position="bottom-end" width={260} zIndex={400} withinPortal>
      <Menu.Target>{trigger()}</Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<IconLink size={16} />}
          onClick={() => copyInviteLink()}
        >
          Copy invite link
          <div className={styles.menuHint}>They'll type the room password</div>
        </Menu.Item>
        <Menu.Item
          leftSection={<IconKey size={16} />}
          onClick={() =>
            copyInviteLink(
              inviteLinkWithPassword(password),
              "Link with password copied",
            )
          }
        >
          Copy link with password
          <div className={styles.menuHint}>Joins without typing anything</div>
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
};

import React from "react";
import { Button, Menu } from "@mantine/core";
import { IconChevronDown, IconLayoutGrid } from "@tabler/icons-react";
import { navigate } from "../../router";
import { orderRooms, roomSubtitle } from "../../utils/homeRooms";
import { useRoomList } from "../../utils/roomList";
import { useAuth } from "../AuthGate/AuthGate";
import styles from "./RoomSwitcher.module.css";

/**
 * "Rooms": a quick switcher in the top bars (Home's and the room page's) listing the account's rooms (hosted and
 * recently joined; in open mode this device's recent rooms) with a live dot where people are, and a dot on the
 * button when any of them is live. Just a list: managing rooms is on Home.
 */
export const RoomSwitcher = ({
  currentRoomId,
  compact = false,
}: {
  /** The room page's room (marked, not a link) */
  currentRoomId?: string;
  /** Icon only (phones) */
  compact?: boolean;
}) => {
  const { authRequired } = useAuth();
  const list = useRoomList(authRequired);
  const rooms = orderRooms(list.rooms);
  const current = currentRoomId?.replace(/^\//, "");
  const anyLive = rooms.some((r) => r.peopleNow > 0 && r.roomId !== current);
  const label = anyLive ? "Rooms, someone is watching" : "Rooms";
  return (
    <Menu
      position="bottom-end"
      width={300}
      zIndex={400}
      classNames={{
        itemLabel: styles.itemLabel,
        itemSection: styles.itemSection,
      }}
      onOpen={() => void list.refresh()}
    >
      <Menu.Target>
        <Button
          variant="subtle"
          color="gray"
          size="compact-md"
          className={styles.trigger}
          data-compact={compact || undefined}
          leftSection={
            <span className={styles.icon}>
              <IconLayoutGrid size={18} aria-hidden="true" />
              {anyLive && <span className={styles.badge} aria-hidden="true" />}
            </span>
          }
          rightSection={
            compact ? null : (
              <IconChevronDown
                size={14}
                aria-hidden="true"
                className={styles.chevron}
              />
            )
          }
          aria-label={label}
        >
          {!compact && <span className={styles.label}>Rooms</span>}
        </Button>
      </Menu.Target>
      <Menu.Dropdown className={styles.dropdown}>
        <Menu.Label>{authRequired ? "Your rooms" : "Recent rooms"}</Menu.Label>
        {rooms.length === 0 && (
          <div className={styles.empty}>
            {list.status === "loading" || list.status === "idle"
              ? "Loading…"
              : list.status === "error"
                ? "Couldn't load your rooms."
                : "No rooms yet."}
          </div>
        )}
        {rooms.map((room) => {
          const here = room.roomId === current;
          const href = `/watch/${encodeURIComponent(room.roomId)}`;
          return (
            <Menu.Item
              key={room.roomId}
              title={room.name}
              component="a"
              href={href}
              disabled={here}
              aria-current={here ? "page" : undefined}
              onClick={(e: React.MouseEvent) => {
                if (here) {
                  e.preventDefault();
                  return;
                }
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
                  return;
                }
                e.preventDefault();
                navigate(href);
              }}
              rightSection={
                here ? (
                  <span className={styles.here}>You're here</span>
                ) : room.peopleNow > 0 ? (
                  <span
                    className={styles.live}
                    aria-label={`${room.peopleNow} watching`}
                  >
                    <span className={styles.liveDot} aria-hidden="true" />
                    {room.peopleNow}
                  </span>
                ) : null
              }
            >
              <span className={styles.name}>{room.name}</span>
              <span className={styles.sub}>
                {room.hostName ? `${room.hostName}'s room · ` : ""}
                {roomSubtitle(room)}
              </span>
            </Menu.Item>
          );
        })}
      </Menu.Dropdown>
    </Menu>
  );
};

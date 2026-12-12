import React from "react";
import { ActionIcon } from "@mantine/core";
import {
  IconCalendarEvent,
  IconChevronRight,
  IconLockOpen,
  IconX,
} from "@tabler/icons-react";
import {
  formatCountdown,
  formatScheduleWhen,
  scheduleStatus,
} from "../../utils/schedule";
import { navigate } from "../../router";
import { avatarColor } from "../Avatar/avatar";
import styles from "./Home.module.css";

/**
 * One room in Home's lists ("Your rooms", "Recently joined", or this device's recent rooms in open mode): opens the
 * room client-side; `onDelete` adds the delete button.
 */
export const RoomRow = ({
  roomId,
  name,
  sub,
  when,
  peopleNow = 0,
  passwordOff = false,
  schedule = null,
  onDelete,
}: {
  roomId: string;
  name: string;
  sub: string;
  /** "5 min ago"; replaced by "N watching" while people are in it */
  when: string;
  peopleNow?: number;
  /** Show that anyone with the link can come in */
  passwordOff?: boolean;
  /** The room's scheduled watch session: "Fri 21:00 · in 2 days" */
  schedule?: RoomSchedule | null;
  onDelete?: () => void;
}) => {
  const now = Date.now();
  const scheduled =
    schedule && scheduleStatus(schedule, now) !== "over" ? schedule : null;
  const href = `/watch/${encodeURIComponent(roomId)}`;
  const open = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    navigate(href);
  };
  return (
    <li className={styles.roomItem}>
      <a href={href} onClick={open} className={styles.roomRow}>
        <span
          className={styles.still}
          style={{ "--g": avatarColor(roomId) } as React.CSSProperties}
          aria-hidden="true"
        />
        <span className={styles.roomInfo}>
          <span className={styles.roomName}>
            {name}
            {passwordOff && (
              <IconLockOpen
                size={14}
                className={styles.lockOpen}
                aria-label="No room password"
              />
            )}
          </span>
          <span className={styles.roomSub}>{sub}</span>
          {scheduled && (
            <span className={styles.roomSchedule}>
              <IconCalendarEvent size={13} aria-hidden="true" />
              {scheduled.note ? `${scheduled.note} · ` : ""}
              {formatScheduleWhen(scheduled.at, now)} ·{" "}
              {formatCountdown(scheduled.at, now)}
            </span>
          )}
        </span>
        {peopleNow > 0 ? (
          <span className={styles.live} title={`${peopleNow} watching`}>
            <span className={styles.liveDot} aria-hidden="true" />
            {peopleNow}
            <span className={styles.liveLabel}> watching</span>
          </span>
        ) : (
          <span className={styles.when}>{when}</span>
        )}
        <span className={styles.open}>
          <IconChevronRight size={16} aria-hidden="true" />
          <span className={styles.openLabel}>Open</span>
        </span>
      </a>
      {onDelete && (
        <ActionIcon
          variant="subtle"
          color="gray"
          size={30}
          className={styles.deleteRoom}
          aria-label={`Delete ${name}`}
          title="Delete room"
          onClick={onDelete}
        >
          <IconX size={16} />
        </ActionIcon>
      )}
    </li>
  );
};

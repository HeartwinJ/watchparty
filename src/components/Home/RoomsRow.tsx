import React, { useEffect, useState } from "react";
import { Button, Menu } from "@mantine/core";
import {
  IconCalendarEvent,
  IconDots,
  IconExternalLink,
  IconLink,
  IconLockOpen,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { getMeta } from "../../api/addons";
import { navigate } from "../../router";
import {
  orderRooms,
  roomStatus,
  roomSubtitle,
  type HomeRoom,
} from "../../utils/homeRooms";
import { roomUsageLabel, YOUR_ROOMS_ID } from "../../utils/myRooms";
import { AvatarStack } from "../Avatar/Avatar";
import { avatarColor } from "../Avatar/avatar";
import { copyInviteLink } from "../App/shell/invite";
import { Row, SkeletonCards, useInView } from "./Row";
import styles from "./WideCard.module.css";

/** Background art of a catalog title, fetched once per title and page load */
const artCache = new Map<string, Promise<string | null>>();
function backgroundOf(art: NonNullable<HomeRoom["art"]>) {
  const key = `${art.type}:${art.id}`;
  let p = artCache.get(key);
  if (!p) {
    p = getMeta(art.type, art.id)
      .then((m) => m.background || null)
      .catch(() => null);
    artCache.set(key, p);
  }
  return p;
}

/**
 * Home's "Your rooms": the rooms the account hosts and the ones it recently joined (or, in open mode, this device's
 * recent rooms) as 16:9 cards: live ones first, then scheduled ones, then the most recently active. A "New room"
 * card ends the row.
 */
export const RoomsRow = ({
  rooms,
  status,
  usage,
  onRetry,
  onDelete,
  onCreate,
}: {
  rooms: HomeRoom[];
  status: "idle" | "loading" | "error" | "ready";
  /** "2 of 3 rooms" (accounts) or null (open mode: "On this device") */
  usage: { count: number; limit: number | null } | null;
  onRetry: () => void;
  onDelete: (room: HomeRoom) => void;
  onCreate: () => void;
}) => {
  const ordered = orderRooms(rooms);
  const meta = usage
    ? roomUsageLabel(usage.count, usage.limit)
    : "On this device";
  return (
    <Row id={YOUR_ROOMS_ID} title="Your rooms" meta={meta}>
      {(status === "loading" || status === "idle") && rooms.length === 0 ? (
        <SkeletonCards count={3} wide />
      ) : (
        ordered.map((room) => (
          <RoomCard
            key={room.roomId}
            room={room}
            onDelete={room.hosted ? () => onDelete(room) : undefined}
          />
        ))
      )}
      {status === "error" && rooms.length === 0 && (
        <li className={styles.item}>
          <div className={styles.newCard} role="alert">
            Couldn't load your rooms.
            <Button variant="subtle" size="compact-sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        </li>
      )}
      <li className={styles.item}>
        <button type="button" className={styles.newCard} onClick={onCreate}>
          <IconPlus size={22} aria-hidden="true" />
          New room
          <small>
            {rooms.length
              ? "Start another one"
              : "Rooms you start or join show up here"}
          </small>
        </button>
      </li>
    </Row>
  );
};

export const RoomCard = ({
  room,
  onDelete,
}: {
  room: HomeRoom;
  onDelete?: () => void;
}) => {
  const [ref, inView] = useInView<HTMLLIElement>();
  const [background, setBackground] = useState<string | null>(null);
  const [artFailed, setArtFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setBackground(null);
    if (inView && room.art) {
      void backgroundOf(room.art).then((b) => live && setBackground(b));
    }
    return () => {
      live = false;
    };
  }, [inView, room.art]);

  const href = `/watch/${encodeURIComponent(room.roomId)}`;
  const open = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    navigate(href);
  };
  const status = roomStatus(room);
  const image = background || room.poster;
  const people = room.people.map((name, i) => ({ id: `${name}-${i}`, name }));
  return (
    <li ref={ref} className={styles.item}>
      <a
        href={href}
        onClick={open}
        className={styles.card}
        style={{ "--g": avatarColor(room.roomId) } as React.CSSProperties}
        aria-label={[
          room.name,
          roomSubtitle(room),
          status.label,
          room.hostName ? `Hosted by ${room.hostName}` : null,
        ]
          .filter(Boolean)
          .join(", ")}
      >
        {image && !artFailed && inView ? (
          <img
            className={styles.art}
            src={image}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setArtFailed(true)}
          />
        ) : (
          <span className={styles.initial} aria-hidden="true">
            {room.name.charAt(0).toUpperCase()}
          </span>
        )}
        <span className={styles.shade} aria-hidden="true" />
        <span className={styles.body} aria-hidden="true">
          <span className={styles.name}>
            <span>{room.name}</span>
            {room.passwordOff && (
              <IconLockOpen size={14} className={styles.lock} />
            )}
          </span>
          <span className={styles.sub}>{roomSubtitle(room)}</span>
          <span className={styles.status}>
            {status.kind === "live" ? (
              <>
                <span className={styles.live}>
                  <span className={styles.liveDot} />
                  Live
                </span>
                {people.length > 0 && (
                  <AvatarStack users={people} size={20} max={3} />
                )}
                <span>{status.label}</span>
              </>
            ) : status.kind === "scheduled" ? (
              <span className={styles.chip}>
                <IconCalendarEvent size={12} />
                <span>{status.label}</span>
              </span>
            ) : (
              <span>
                {status.label}
                {room.hostName ? ` · Hosted by ${room.hostName}` : ""}
              </span>
            )}
          </span>
          {status.kind !== "idle" && room.hostName && (
            <span className={styles.status}>
              <span>Hosted by {room.hostName}</span>
            </span>
          )}
        </span>
      </a>
      <Menu position="bottom-end" width={210} zIndex={400}>
        <Menu.Target>
          <button
            type="button"
            className={styles.corner}
            aria-label={`Options for ${room.name}`}
          >
            <IconDots size={16} />
          </button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconExternalLink size={16} />}
            onClick={() => window.open(href, "_blank", "noopener")}
          >
            Open in a new tab
          </Menu.Item>
          <Menu.Item
            leftSection={<IconLink size={16} />}
            onClick={() =>
              void copyInviteLink(
                window.location.origin + href,
                "Room link copied.",
              )
            }
          >
            Copy room link
          </Menu.Item>
          {onDelete && (
            <>
              <Menu.Divider />
              <Menu.Item
                color="var(--wp-danger)"
                leftSection={<IconTrash size={16} />}
                onClick={onDelete}
              >
                Delete room
              </Menu.Item>
            </>
          )}
        </Menu.Dropdown>
      </Menu>
    </li>
  );
};

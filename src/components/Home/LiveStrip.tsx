import React from "react";
import { Button } from "@mantine/core";
import { navigate } from "../../router";
import { liveRooms, type HomeRoom } from "../../utils/homeRooms";
import styles from "./Home.module.css";

/**
 * "Movie night is live · Heat · 3 watching · Join", above the hero, only while one of the account's rooms has
 * people in it (the busiest one; "+1 more live" points at the others in Your rooms).
 */
export const LiveStrip = ({ rooms }: { rooms: HomeRoom[] }) => {
  const live = liveRooms(rooms);
  if (!live.length) {
    return null;
  }
  const room = live[0];
  const href = `/watch/${encodeURIComponent(room.roomId)}`;
  return (
    <div className={styles.liveStrip} role="status">
      <span className={styles.liveDot} aria-hidden="true" />
      <span className={styles.liveText}>
        <strong>{room.name}</strong> is live
        {room.nowPlaying && (
          <>
            <span aria-hidden="true"> · </span>
            <span className={styles.liveTitle}>{room.nowPlaying}</span>
          </>
        )}
        <span aria-hidden="true"> · </span>
        {room.peopleNow} watching
        {live.length > 1 && (
          <span className={styles.liveMore}>
            {" "}
            · +{live.length - 1} more live
          </span>
        )}
      </span>
      <Button
        component="a"
        href={href}
        size="compact-sm"
        onClick={(e: React.MouseEvent) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) {
            return;
          }
          e.preventDefault();
          navigate(href);
        }}
        aria-label={`Join ${room.name}`}
      >
        Join
      </Button>
    </div>
  );
};

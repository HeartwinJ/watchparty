import { Button, Tooltip } from "@mantine/core";
import { IconGhost2 } from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import styles from "./Shell.module.css";

/**
 * Ghost spectate (only this person sees it): "Inspecting — nobody can see you" and "Join visibly", which reconnects as a
 * normal member. Renders nothing unless this socket is a ghost (REC:ghost).
 */
export const GhostIndicator = ({
  room,
  isPhone,
}: {
  room: Room;
  isPhone: boolean;
}) => {
  if (!room.state.ghost) {
    return null;
  }
  return (
    <div className={styles.ghost} role="status">
      <Tooltip
        label="Nobody in this room can see you, and you can't change anything."
        openDelay={300}
      >
        <span className={styles.ghostLabel}>
          <IconGhost2 size={16} aria-hidden="true" />
          {isPhone ? "Inspecting" : "Inspecting — nobody can see you"}
        </span>
      </Tooltip>
      <Button size="compact-xs" variant="light" onClick={room.joinVisibly}>
        Join visibly
      </Button>
    </div>
  );
};

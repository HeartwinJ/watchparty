import { ActionIcon, Loader, Menu } from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconBookmark,
  IconDots,
  IconPlayerPlayFilled,
  IconPlus,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useState } from "react";
import type { Room } from "../hooks/useRoom";
import styles from "../shell/Shell.module.css";
import { itemFacts } from "./logic";
import type { WatchLaterApi } from "./useWatchLater";

/**
 * The room's Watch later list (the Queue tab's second view). A row plays a saved link, or opens a saved title in
 * the source picker (the movie's streams, or the room's next episode of a series); ⋯ adds it to the queue, moves it
 * or removes it. View only for ghosts.
 */
export function WatchLaterList({
  room,
  later,
}: {
  room: Room;
  later: WatchLaterApi;
}) {
  const { state } = room;
  const items = later.items;
  const readOnly = state.ghost;
  // The title whose start is being looked up (a series' next episode)
  const [opening, setOpening] = useState<string | null>(null);
  const nameOf = (actor: PlaybackActor) =>
    actor.id === room.clientId
      ? "you"
      : state.nameMap[actor.id] || actor.name || "someone";

  const use = (item: WatchlistItem, mode: "play" | "queue") => {
    if (item.kind === "title") {
      setOpening(item.id);
      setTimeout(() => setOpening((o) => (o === item.id ? null : o)), 1500);
    }
    later.use(item, mode);
  };

  if (items.length === 0) {
    return (
      <div className={styles.empty}>
        <IconBookmark size={28} aria-hidden="true" />
        <div className={styles.emptyTitle}>Nothing saved for later</div>
        <div className={styles.emptyText}>
          Save titles from Movies &amp; Shows, Pick together or a pasted link,
          and pick one when you're ready.
        </div>
      </div>
    );
  }

  return (
    <ol className={styles.qList} aria-label="Watch later">
      {items.map((item, index) => {
        const facts = `${itemFacts(item, nameOf)}`;
        const primary =
          item.kind === "title"
            ? `Find streams for ${item.title}`
            : `Play ${item.title}`;
        const info = (
          <>
            <span
              className={styles.thumb}
              data-poster={item.kind === "title" || undefined}
              aria-hidden="true"
            >
              {item.poster ? (
                <img src={item.poster} alt="" loading="lazy" />
              ) : (
                <span className={styles.thumbLabel}>
                  {item.kind === "youtube" ? "YouTube" : (item.type ?? "Video")}
                </span>
              )}
            </span>
            <span className={styles.qInfo}>
              <span className={styles.qTitle} title={item.title}>
                {item.title}
              </span>
              <span className={styles.qMeta}>
                {opening === item.id && <Loader size={10} />}
                {facts}
              </span>
            </span>
          </>
        );
        return (
          <li key={item.id} className={styles.qItem}>
            {readOnly ? (
              <span className={styles.wlMain}>{info}</span>
            ) : (
              <button
                type="button"
                className={styles.wlMain}
                aria-label={primary}
                onClick={() => use(item, "play")}
              >
                {info}
              </button>
            )}
            {!readOnly && (
              <>
                <Menu position="bottom-end" width={210} withinPortal>
                  <Menu.Target>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size={28}
                      className={styles.qAction}
                      aria-label={`Options for ${item.title}`}
                    >
                      <IconDots size={16} />
                    </ActionIcon>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      leftSection={
                        item.kind === "title" ? (
                          <IconSearch size={14} />
                        ) : (
                          <IconPlayerPlayFilled size={14} />
                        )
                      }
                      onClick={() => use(item, "play")}
                    >
                      {item.kind === "title" ? "Find streams" : "Play now"}
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconPlus size={14} />}
                      onClick={() => use(item, "queue")}
                    >
                      Add to queue
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconArrowUp size={14} />}
                      disabled={index === 0}
                      onClick={() => later.move(item.id, index - 1)}
                    >
                      Move up
                    </Menu.Item>
                    <Menu.Item
                      leftSection={<IconArrowDown size={14} />}
                      disabled={index === items.length - 1}
                      onClick={() => later.move(item.id, index + 1)}
                    >
                      Move down
                    </Menu.Item>
                    <Menu.Divider />
                    <Menu.Item
                      color="var(--wp-danger)"
                      leftSection={<IconX size={14} />}
                      onClick={() => later.remove(item.id)}
                    >
                      Remove
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size={28}
                  className={styles.qAction}
                  aria-label={`Remove ${item.title} from Watch later`}
                  onClick={() => later.remove(item.id)}
                >
                  <IconX size={16} />
                </ActionIcon>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

import { useEffect, useState } from "react";
import { ActionIcon, Menu } from "@mantine/core";
import {
  IconDots,
  IconHistory,
  IconListDetails,
  IconPlayerPlayFilled,
  IconTrash,
} from "@tabler/icons-react";
import type { Room } from "../hooks/useRoom";
import { canControlRoom } from "../roomState";
import { historyRowStatus, playLabel } from "./historyList";
import styles from "./Shell.module.css";

/**
 * The room's watch history (REC:history, asked for when the tab opens): newest first, with progress. Anyone can play
 * an entry for the room (where it was left off) or queue it; room controls can remove it. Ghosts only look.
 */
export const HistoryPanel = ({ room }: { room: Room }) => {
  const { state, cmd } = room;
  const items = state.history;
  const readOnly = state.ghost;
  const canRemove = canControlRoom(state);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    cmd.historyList();
  }, [cmd]);

  // "5 min ago" keeps moving while the tab is open
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className={styles.panelBody}>
      <div className={styles.scroll}>
        <div className={styles.sectionLabel}>Watched in this room</div>
        {items === null ? (
          <div className={styles.empty} aria-busy="true">
            <div className={styles.emptyText}>Loading…</div>
          </div>
        ) : items.length === 0 ? (
          <div className={styles.empty}>
            <IconHistory size={28} aria-hidden="true" />
            <div className={styles.emptyTitle}>Nothing watched yet</div>
            <div className={styles.emptyText}>
              What this room plays shows up here, so anyone can pick it up where
              you left off.
            </div>
          </div>
        ) : (
          <ol className={styles.qList} aria-label="Watch history">
            {items.map((item) => {
              const status = historyRowStatus(item, now);
              return (
                <li key={item.id} className={styles.qItem}>
                  <span className={styles.thumb} aria-hidden="true">
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className={styles.thumbLabel}>
                        {item.kind === "youtube" ? "YouTube" : "Video"}
                      </span>
                    )}
                    {status.progress !== null && (
                      <span className={styles.hProgress}>
                        <span
                          style={{
                            width: `${Math.max(3, status.progress * 100)}%`,
                          }}
                        />
                      </span>
                    )}
                  </span>
                  <div className={styles.qInfo}>
                    <div className={styles.qTitle} title={item.title}>
                      {item.title}
                    </div>
                    {item.subtitle && (
                      <div className={styles.qMeta} title={item.subtitle}>
                        {item.subtitle}
                      </div>
                    )}
                    <div
                      className={styles.qMeta}
                      data-watched={item.finished || undefined}
                    >
                      {status.text}
                    </div>
                  </div>
                  {!readOnly && (
                    <>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        size={28}
                        className={styles.qAction}
                        aria-label={`${playLabel(item)} ${item.title} for everyone`}
                        title={playLabel(item)}
                        onClick={() => cmd.historyPlay(item.id)}
                      >
                        <IconPlayerPlayFilled size={16} />
                      </ActionIcon>
                      <Menu position="bottom-end" width={220} withinPortal>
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
                            leftSection={<IconPlayerPlayFilled size={14} />}
                            onClick={() => cmd.historyPlay(item.id)}
                          >
                            {playLabel(item)}
                          </Menu.Item>
                          <Menu.Item
                            leftSection={<IconListDetails size={14} />}
                            onClick={() => cmd.historyQueue(item.id)}
                          >
                            Add to queue
                          </Menu.Item>
                          {canRemove && (
                            <>
                              <Menu.Divider />
                              <Menu.Item
                                color="var(--wp-danger)"
                                leftSection={<IconTrash size={14} />}
                                onClick={() => cmd.historyRemove(item.id)}
                              >
                                Remove from history
                              </Menu.Item>
                            </>
                          )}
                        </Menu.Dropdown>
                      </Menu>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
};

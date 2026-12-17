import React, { useEffect, useState } from "react";
import { IconPlayerPlayFilled, IconSearch, IconX } from "@tabler/icons-react";
import {
  deleteWatchlistItem,
  fetchWatchlist,
  openWatchlistItem,
} from "../../utils/watchlist";
import { itemFacts } from "../App/watchlist/logic";
import { avatarColor } from "../Avatar/avatar";
import { toast } from "../App/ui/toast";
import { RoomChoiceError, RoomLimitError } from "../../utils/rooms";
import { useOpenWhere } from "./OpenWhere";
import styles from "./ContinueWatching.module.css";

/**
 * Home's "Watch later" row: the account's own saved titles and links (the same list as the Queue tab's Watch later
 * in every room). A card asks where to open it (`useOpenWhere`: a new room, or one the account hosts; straight to a
 * new room when it hosts none): a title opens its streams there; a saved link plays there (and leaves the list). ×
 * removes. Hidden while loading, on errors and when empty.
 */
export const WatchLater = () => {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [opening, setOpening] = useState<string | null>(null);
  const where = useOpenWhere();

  useEffect(() => {
    const ctrl = new AbortController();
    fetchWatchlist(ctrl.signal)
      .then(setItems)
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          console.warn("[watchlist]", e);
        }
      });
    return () => ctrl.abort();
  }, []);

  if (items.length === 0) {
    return null;
  }

  const open = async (item: WatchlistItem) => {
    if (opening !== null || where.choosing) {
      return;
    }
    try {
      await where.ask(item.title, (roomId) => {
        setOpening(item.id);
        return openWatchlistItem(item.id, roomId);
      });
    } catch (e) {
      console.warn("[watchlist]", e);
      toast(
        e instanceof RoomLimitError || e instanceof RoomChoiceError
          ? e.message
          : `Couldn't open ${item.title}. Try again in a moment.`,
        { tone: "danger" },
      );
      setOpening(null);
    }
  };

  const remove = async (item: WatchlistItem) => {
    const previous = items;
    setItems(items.filter((i) => i.id !== item.id));
    try {
      await deleteWatchlistItem(item.id);
    } catch (e) {
      console.warn("[watchlist]", e);
      setItems(previous);
      toast(`Couldn't remove ${item.title}.`, { tone: "danger" });
    }
  };

  return (
    <section aria-labelledby="later-title">
      {where.modal}
      <div className={styles.head}>
        <h2 id="later-title">Watch later</h2>
      </div>
      <ul className={styles.row} aria-label="Watch later">
        {items.map((item) => (
          <LaterCard
            key={item.id}
            item={item}
            busy={opening === item.id}
            onOpen={() => open(item)}
            onRemove={() => remove(item)}
          />
        ))}
      </ul>
    </section>
  );
};

const LaterCard = ({
  item,
  busy,
  onOpen,
  onRemove,
}: {
  item: WatchlistItem;
  busy: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) => {
  const [posterFailed, setPosterFailed] = useState(false);
  const isTitle = item.kind === "title";
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={styles.card}
        onClick={onOpen}
        aria-busy={busy}
        disabled={busy}
        aria-label={
          isTitle ? `Find streams for ${item.title}` : `Play ${item.title}`
        }
      >
        <span
          className={styles.poster}
          style={
            {
              "--g": avatarColor(item.catalogId ?? item.id),
            } as React.CSSProperties
          }
          aria-hidden="true"
        >
          {item.poster && !posterFailed ? (
            <img
              src={item.poster}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setPosterFailed(true)}
            />
          ) : (
            <span className={styles.initial}>
              {item.title.trim().charAt(0).toUpperCase() || "?"}
            </span>
          )}
          <span className={styles.play}>
            {isTitle ? (
              <IconSearch size={18} />
            ) : (
              <IconPlayerPlayFilled size={18} />
            )}
          </span>
        </span>
        <span className={styles.body}>
          <span className={styles.title}>{item.title}</span>
          <span className={styles.sub}>{itemFacts(item)}</span>
          <span className={styles.left}>
            {busy ? "Starting…" : isTitle ? "Find streams" : "Play"}
          </span>
        </span>
      </button>
      <button
        type="button"
        className={styles.remove}
        onClick={onRemove}
        aria-label={`Remove ${item.title} from Watch later`}
        title="Remove"
      >
        <IconX size={14} />
      </button>
    </li>
  );
};

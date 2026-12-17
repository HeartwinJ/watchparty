import { useState } from "react";
import { IconPlayerPlayFilled, IconSearch, IconX } from "@tabler/icons-react";
import { openWatchlistItem } from "../../utils/watchlist";
import type { WatchLater as WatchLaterList } from "../../utils/watchLaterList";
import { itemFacts } from "../App/watchlist/logic";
import { toast } from "../App/ui/toast";
import { RoomChoiceError, RoomLimitError } from "../../utils/rooms";
import { useOpenWhere } from "./OpenWhere";
import { Row } from "./Row";
import { Poster } from "./TitleCard";
import styles from "./Rows.module.css";

/**
 * Home's "Watch later" row: the account's own saved titles and links (the same list as the Queue tab's Watch later
 * in every room, and what the hero's and the detail modal's Watch later toggle edits). A card asks where to open it
 * (`useOpenWhere`: a new room, or one the account hosts; straight to a new room when it hosts none): a title opens
 * its streams there; a saved link plays there (and leaves the list). × removes. Hidden while loading, on errors and
 * when empty.
 */
export const WatchLater = ({ list }: { list: WatchLaterList }) => {
  const [opening, setOpening] = useState<string | null>(null);
  const where = useOpenWhere();

  if (!list.available || list.items.length === 0) {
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

  return (
    <Row id="later" title="Watch later">
      {where.modal}
      {list.items.map((item) => {
        const isTitle = item.kind === "title";
        const busy = opening === item.id;
        return (
          <li key={item.id} className={`${styles.posterItem} ${styles.later}`}>
            <button
              type="button"
              className={styles.titleCard}
              onClick={() => open(item)}
              aria-busy={busy}
              disabled={busy}
              aria-label={
                isTitle
                  ? `Find streams for ${item.title}`
                  : `Play ${item.title}`
              }
            >
              <Poster
                src={item.poster}
                name={item.title}
                seed={item.catalogId ?? item.id}
              />
              <span className={styles.laterPlay} aria-hidden="true">
                {isTitle ? (
                  <IconSearch size={18} />
                ) : (
                  <IconPlayerPlayFilled size={18} />
                )}
              </span>
              <span className={styles.titleName}>{item.title}</span>
              <span className={styles.titleFacts}>
                {busy ? "Starting…" : itemFacts(item)}
              </span>
            </button>
            <button
              type="button"
              className={styles.laterRemove}
              onClick={() => list.remove(item)}
              aria-label={`Remove ${item.title} from Watch later`}
              title="Remove"
            >
              <IconX size={14} />
            </button>
          </li>
        );
      })}
    </Row>
  );
};

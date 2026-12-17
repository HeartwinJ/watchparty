import React, { useEffect, useState } from "react";
import { IconPlayerPlayFilled, IconX } from "@tabler/icons-react";
import {
  continueCards,
  deleteHistoryItem,
  deleteSeriesProgress,
  fetchHistory,
  fetchSeriesProgress,
  resumeHistoryItem,
  resumeSeries,
  SeriesResumeError,
  type ContinueCardModel,
} from "../../utils/history";
import { avatarColor } from "../Avatar/avatar";
import { toast } from "../App/ui/toast";
import { RoomChoiceError, RoomLimitError } from "../../utils/rooms";
import { useOpenWhere } from "./OpenWhere";
import styles from "./ContinueWatching.module.css";

/**
 * Home's "Continue watching" row: the account's place in each series (across every room) and the unfinished history
 * of the rooms it hosts, newest first, one per title. A card asks where to open it (`useOpenWhere`: a new room, or one
 * the account hosts; straight to a new room when it hosts none) and starts it there where it was left (or on a
 * series' next episode). Hidden while loading, on errors and when empty.
 */
export const ContinueWatching = () => {
  const [cards, setCards] = useState<ContinueCardModel[]>([]);
  const [resuming, setResuming] = useState<string | null>(null);
  const where = useOpenWhere();

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([
      fetchHistory(200, ctrl.signal),
      // Older servers, or a failure: the room history alone still works
      fetchSeriesProgress(ctrl.signal).catch(() => []),
    ])
      .then(([all, series]) => setCards(continueCards(all, series)))
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          console.warn("[history]", e);
        }
      });
    return () => ctrl.abort();
  }, []);

  if (cards.length === 0) {
    return null;
  }

  const resume = async (card: ContinueCardModel) => {
    if (resuming !== null || where.choosing) {
      return;
    }
    const source = card.source;
    try {
      await where.ask(card.title, (roomId) => {
        setResuming(card.key);
        return source.kind === "series"
          ? resumeSeries(source.series.seriesId, roomId)
          : resumeHistoryItem(source.item.id, roomId);
      });
    } catch (e) {
      console.warn("[history]", e);
      toast(
        e instanceof RoomLimitError ||
          e instanceof SeriesResumeError ||
          e instanceof RoomChoiceError
          ? e.message
          : `Couldn't resume ${card.title}. Try again in a moment.`,
        { tone: "danger" },
      );
      setResuming(null);
    }
  };

  const remove = async (card: ContinueCardModel) => {
    const previous = cards;
    setCards(cards.filter((c) => c.key !== card.key));
    try {
      if (card.source.kind === "series") {
        await deleteSeriesProgress(card.source.series.seriesId);
      } else {
        await deleteHistoryItem(card.source.item.id);
      }
    } catch (e) {
      console.warn("[history]", e);
      setCards(previous);
      toast(`Couldn't remove ${card.title}.`, { tone: "danger" });
    }
  };

  return (
    <section aria-labelledby="continue-title">
      {where.modal}
      <div className={styles.head}>
        <h2 id="continue-title">Continue watching</h2>
      </div>
      <ul className={styles.row}>
        {cards.map((card) => (
          <ContinueCard
            key={card.key}
            card={card}
            busy={resuming === card.key}
            onResume={() => resume(card)}
            onRemove={() => remove(card)}
          />
        ))}
      </ul>
    </section>
  );
};

const ContinueCard = ({
  card: item,
  busy,
  onResume,
  onRemove,
}: {
  card: ContinueCardModel;
  busy: boolean;
  onResume: () => void;
  onRemove: () => void;
}) => {
  const [posterFailed, setPosterFailed] = useState(false);
  const progress = item.progress;
  const timeLeft = item.left;
  const label = [item.title, item.subtitle, timeLeft]
    .filter(Boolean)
    .join(", ");
  return (
    <li className={styles.item}>
      <button
        type="button"
        className={styles.card}
        onClick={onResume}
        aria-busy={busy}
        disabled={busy}
        aria-label={`Resume ${label}`}
      >
        <span
          className={styles.poster}
          style={{ "--g": avatarColor(item.group) } as React.CSSProperties}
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
            <IconPlayerPlayFilled size={18} />
          </span>
        </span>
        <span className={styles.body}>
          <span className={styles.title}>{item.title}</span>
          {item.subtitle && <span className={styles.sub}>{item.subtitle}</span>}
          <span className={styles.left}>{busy ? "Starting…" : timeLeft}</span>
          {progress !== null && (
            <span className={styles.bar} aria-hidden="true">
              <span style={{ width: `${Math.max(2, progress * 100)}%` }} />
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        className={styles.remove}
        onClick={onRemove}
        aria-label={`Remove ${item.title} from Continue watching`}
        title="Remove"
      >
        <IconX size={14} />
      </button>
    </li>
  );
};

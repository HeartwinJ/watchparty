// The History tab's rows (pure, tested): what the status line says and how full the progress bar is.
import { formatAgo } from "../../../utils/admin";
import { formatTimeLeft, historyProgress } from "../../../utils/history";

export interface HistoryRowStatus {
  /** "Watched · Yesterday", "12 min left · 2 h ago" */
  text: string;
  /** 0–1 for unfinished items with a known duration, else null (no bar) */
  progress: number | null;
}

export function historyRowStatus(
  item: RoomHistoryItem,
  now = Date.now(),
): HistoryRowStatus {
  const when = formatAgo(item.updatedAt, now);
  if (item.finished) {
    return { text: `Watched · ${when}`, progress: null };
  }
  return {
    text: `${formatTimeLeft(item)} · ${when}`,
    progress: historyProgress(item),
  };
}

/** What Play does, for its label: resume where the room left off, or start over */
export const playLabel = (item: RoomHistoryItem) =>
  item.finished ? "Play from the start" : "Resume";

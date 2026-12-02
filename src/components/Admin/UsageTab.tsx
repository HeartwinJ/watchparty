import { useState } from "react";
import { Badge, Drawer, SegmentedControl } from "@mantine/core";
import { IconChevronRight } from "@tabler/icons-react";
import {
  fetchUsage,
  fetchUsageDetail,
  formatAgo,
  formatDuration,
  type RoomUsageRow,
  type UsageGrouping,
  type UsageRange,
  type UserUsageRow,
} from "../../utils/admin";
import { roomDisplayName } from "../../utils/rooms";
import { BarChart } from "./BarChart";
import { Empty, LoadState, useLoad } from "./shared";
import styles from "./Admin.module.css";

type Target = { roomId: string } | { userId: string | null };

const rangeLabels: Record<UsageRange, string> = {
  "7d": "7 days",
  "30d": "30 days",
  all: "All time",
};

const rangeEmpty: Record<UsageRange, string> = {
  "7d": "Nobody watched anything in the last 7 days.",
  "30d": "Nobody watched anything in the last 30 days.",
  all: "Nobody has watched anything yet.",
};

export const roomLabel = (row: RoomUsageRow) =>
  row.deleted ? "Deleted room" : roomDisplayName(row.roomId, row.title ?? "");

export const userLabel = (row: Pick<UserUsageRow, "userId" | "username">) =>
  row.userId === null
    ? "Without an account"
    : (row.username ?? "Deleted account");

const count = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

/** "Dec 2" from "2026-12-02" (UTC days) */
const dayLabel = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

/** One row of the usage list, normalized from either grouping */
type Line = {
  key: string;
  target: Target;
  label: string;
  deleted: boolean;
  watchHours: number;
  details: string;
};

function roomLine(row: RoomUsageRow, now: number): Line {
  return {
    key: row.roomId,
    target: { roomId: row.roomId },
    label: roomLabel(row),
    deleted: row.deleted,
    watchHours: row.watchHours,
    details: [
      count(row.uniqueViewers, "viewer"),
      row.peakViewers > 1 && `up to ${row.peakViewers} at once`,
      count(row.videosPlayed, "video"),
      `active ${formatAgo(row.lastActive, now).toLowerCase()}`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

function userLine(row: UserUsageRow, now: number): Line {
  return {
    key: row.userId ?? "anonymous",
    target: { userId: row.userId },
    label: userLabel(row),
    deleted: row.deleted,
    watchHours: row.watchHours,
    details: [
      count(row.rooms, "room"),
      // Plays are only counted for accounts (who picked the video)
      row.userId !== null && `picked ${count(row.videosPlayed, "video")}`,
      `active ${formatAgo(row.lastActive, now).toLowerCase()}`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

/** Watch time per room or per person over a range, biggest first; a row opens its daily chart */
export const UsageTab = () => {
  const [range, setRange] = useState<UsageRange>("7d");
  const [by, setBy] = useState<UsageGrouping>("room");
  const [open, setOpen] = useState<{ target: Target; label: string } | null>(
    null,
  );
  const usage = useLoad<RoomUsageRow[] | UserUsageRow[]>(
    () =>
      by === "room" ? fetchUsage(range, "room") : fetchUsage(range, "user"),
    range + by,
  );
  const now = Date.now();
  // Rows of the other grouping can linger for a moment while the new ones load
  const lines: Line[] | null =
    by === "room" && usage.data?.every((r) => "roomId" in r)
      ? (usage.data as RoomUsageRow[]).map((r) => roomLine(r, now))
      : by === "user" && usage.data?.every((r) => "rooms" in r)
        ? (usage.data as UserUsageRow[]).map((r) => userLine(r, now))
        : null;
  const total = lines?.reduce((sum, l) => sum + l.watchHours, 0) ?? 0;
  const max = Math.max(0, ...(lines ?? []).map((l) => l.watchHours));

  return (
    <>
      <div className={styles.sectionHead}>
        <div>
          <h2>Usage</h2>
          <p className={styles.note}>
            Watch time is how long people were in a room while it played. Days
            are UTC.
          </p>
        </div>
      </div>
      <div className={styles.controls}>
        <SegmentedControl
          value={range}
          onChange={(v) => setRange(v as UsageRange)}
          data={(Object.keys(rangeLabels) as UsageRange[]).map((value) => ({
            value,
            label: rangeLabels[value],
          }))}
          aria-label="Range"
        />
        <SegmentedControl
          value={by}
          onChange={(v) => setBy(v as UsageGrouping)}
          data={[
            { value: "room", label: "Per room" },
            { value: "user", label: "Per person" },
          ]}
          aria-label="Group by"
        />
      </div>
      {!lines ? (
        <LoadState error={usage.error} onRetry={usage.reload} />
      ) : lines.length === 0 ? (
        <Empty>{rangeEmpty[range]}</Empty>
      ) : (
        <section className={styles.section} aria-label="Watch time">
          <p className={styles.total}>
            <strong>{formatDuration(total)}</strong> watched
            {by === "room" ? ` across ${count(lines.length, "room")}` : ""}
          </p>
          <ul className={styles.list}>
            {lines.map((line) => (
              <li key={line.key}>
                <button
                  type="button"
                  className={`${styles.row} ${styles.usageRow}`}
                  data-usage-row
                  onClick={() =>
                    setOpen({ target: line.target, label: line.label })
                  }
                >
                  <div className={styles.rowMain}>
                    <div className={styles.name}>
                      {line.label}
                      {line.deleted && (
                        <Badge size="xs" variant="light" color="gray">
                          Deleted
                        </Badge>
                      )}
                    </div>
                    <div className={styles.meta}>{line.details}</div>
                    <div className={styles.meter} aria-hidden="true">
                      <span
                        style={{
                          width: `${max > 0 ? Math.max(1, (line.watchHours / max) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                  <div className={styles.rowSide}>
                    {formatDuration(line.watchHours)}
                  </div>
                  <IconChevronRight
                    size={16}
                    className={styles.chevron}
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <UsageDrawer
        target={open?.target ?? null}
        label={open?.label ?? ""}
        range={range}
        onClose={() => setOpen(null)}
      />
    </>
  );
};

/** One room's or person's daily watch time, totals and most played titles */
export const UsageDrawer = ({
  target,
  label,
  range,
  onClose,
}: {
  target: Target | null;
  label: string;
  range: UsageRange;
  onClose: () => void;
}) => {
  const key = target ? JSON.stringify(target) + range : "";
  const detail = useLoad(
    () =>
      target ? fetchUsageDetail(target, range) : Promise.resolve(undefined),
    key,
  );
  const data = detail.data;
  const totals = data?.days.reduce(
    (t, d) => ({
      hours: t.hours + d.watchHours,
      sessions: t.sessions + d.sessions,
      videos: t.videos + d.videosPlayed,
    }),
    { hours: 0, sessions: 0, videos: 0 },
  );
  return (
    <Drawer
      opened={target !== null}
      onClose={onClose}
      title={`${label} · ${rangeLabels[range]}`}
      position="right"
      size="md"
      zIndex={500}
    >
      {data && totals ? (
        <>
          <div className={styles.stats}>
            <div className={styles.stat}>
              <strong>{formatDuration(totals.hours)}</strong>
              <span>watched</span>
            </div>
            <div className={styles.stat}>
              <strong>{totals.sessions}</strong>
              <span>visits</span>
            </div>
            <div className={styles.stat}>
              <strong>{totals.videos}</strong>
              <span>videos played</span>
            </div>
          </div>
          <BarChart
            label="Watch time per day"
            bars={data.days.map((d) => ({
              label: dayLabel(d.day),
              value: d.watchHours,
            }))}
            format={formatDuration}
          />
          <h3 className={styles.subhead}>Most played</h3>
          {data.topTitles.length ? (
            <ul className={styles.titles}>
              {data.topTitles.map((t) => (
                <li key={t.title}>
                  <span>{t.title}</span>
                  <span className={styles.muted}>{t.plays}×</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.note}>Nothing played.</p>
          )}
        </>
      ) : (
        <LoadState error={detail.error} onRetry={detail.reload} />
      )}
    </Drawer>
  );
};

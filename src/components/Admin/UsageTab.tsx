import { useState } from "react";
import { Badge, SegmentedControl } from "@mantine/core";
import { IconChevronRight } from "@tabler/icons-react";
import {
  fetchUsage,
  fetchUsageDetail,
  fetchUsageSummary,
  formatAgo,
  formatChange,
  formatDuration,
  type Heatmap as HeatmapData,
  type RoomUsageRow,
  type UsageDay,
  type UsageGrouping,
  type UsageRange,
  type UserUsageRow,
} from "../../utils/admin";
import { roomDisplayName } from "../../utils/rooms";
import { BarChart } from "./BarChart";
import { Heatmap } from "./Heatmap";
import { Empty, LoadState, Pane, plural, useLoad } from "./shared";
import styles from "./Admin.module.css";

type Target = { roomId: string } | { userId: string | null };

export const rangeLabels: Record<UsageRange, string> = {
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
      plural(row.uniqueViewers, "viewer"),
      row.peakViewers > 1 && `up to ${row.peakViewers} at once`,
      plural(row.videosPlayed, "video"),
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
      plural(row.rooms, "room"),
      // Plays are only counted for accounts (who picked the video)
      row.userId !== null && `picked ${plural(row.videosPlayed, "video")}`,
      `active ${formatAgo(row.lastActive, now).toLowerCase()}`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

const lineKey = (target: Target) =>
  "roomId" in target ? `r:${target.roomId}` : `u:${target.userId ?? ""}`;

/** Watch time per room or per person (left), and everything or the picked row in detail (right) */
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
    { live: true },
  );
  const now = Date.now();
  // Rows of the other grouping can linger for a moment while the new ones load
  const lines: Line[] | null =
    by === "room" && usage.data?.every((r) => "roomId" in r)
      ? (usage.data as RoomUsageRow[]).map((r) => roomLine(r, now))
      : by === "user" && usage.data?.every((r) => "rooms" in r)
        ? (usage.data as UserUsageRow[]).map((r) => userLine(r, now))
        : null;
  const max = Math.max(0, ...(lines ?? []).map((l) => l.watchHours));
  const openKey = open ? lineKey(open.target) : null;

  return (
    <div className={styles.split} data-layout="usage">
      <Pane
        title="Watch time"
        actions={
          <>
            <SegmentedControl
              size="xs"
              value={range}
              onChange={(v) => setRange(v as UsageRange)}
              data={(Object.keys(rangeLabels) as UsageRange[]).map((value) => ({
                value,
                label: rangeLabels[value],
              }))}
              aria-label="Range"
            />
            <SegmentedControl
              size="xs"
              value={by}
              onChange={(v) => {
                setBy(v as UsageGrouping);
                setOpen(null);
              }}
              data={[
                { value: "room", label: "Per room" },
                { value: "user", label: "Per person" },
              ]}
              aria-label="Group by"
            />
          </>
        }
      >
        <p className={styles.hint}>
          Watch time is how long people were in a room while it played. Days are
          UTC.
        </p>
        {!lines ? (
          <LoadState error={usage.error} onRetry={usage.reload} />
        ) : lines.length === 0 ? (
          <Empty>{rangeEmpty[range]}</Empty>
        ) : (
          <ul className={styles.list} aria-label="Watch time">
            <li>
              <button
                type="button"
                className={`${styles.row} ${styles.usageRow}`}
                aria-pressed={open === null}
                onClick={() => setOpen(null)}
              >
                <div className={styles.rowMain}>
                  <div className={styles.name}>
                    {by === "room" ? "All rooms" : "Everyone"}
                  </div>
                  <div className={styles.meta}>
                    {plural(lines.length, by === "room" ? "room" : "row")}
                  </div>
                </div>
                <div className={styles.rowSide}>
                  {formatDuration(
                    lines.reduce((sum, l) => sum + l.watchHours, 0),
                  )}
                </div>
                <IconChevronRight
                  size={16}
                  className={styles.chevron}
                  aria-hidden="true"
                />
              </button>
            </li>
            {lines.map((line) => (
              <li key={line.key}>
                <button
                  type="button"
                  className={`${styles.row} ${styles.usageRow}`}
                  data-usage-row
                  aria-pressed={openKey === lineKey(line.target)}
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
        )}
      </Pane>
      {open ? (
        <UsageDetailPane
          target={open.target}
          label={open.label}
          range={range}
        />
      ) : (
        <UsageSummaryPane range={range} />
      )}
    </div>
  );
};

const totalsOf = (days: UsageDay[]) =>
  days.reduce(
    (t, d) => ({
      hours: t.hours + d.watchHours,
      sessions: t.sessions + d.sessions,
      videos: t.videos + d.videosPlayed,
    }),
    { hours: 0, sessions: 0, videos: 0 },
  );

/** Days, heatmap and top titles: the shared body of both detail panes */
const UsageBody = ({
  days,
  heatmap,
  topTitles,
}: {
  days: UsageDay[];
  heatmap: HeatmapData;
  topTitles: { title: string; plays: number }[];
}) => (
  <div className={styles.usageBody}>
    <div className={styles.usageChart}>
      <BarChart
        label="Watch time per day"
        bars={days.map((d) => ({
          label: dayLabel(d.day),
          value: d.watchHours,
        }))}
        format={formatDuration}
      />
    </div>
    <div className={styles.usageHeat}>
      <Heatmap data={heatmap} />
    </div>
    <div className={styles.usageTitles}>
      <h3 className={styles.subhead}>Most played</h3>
      {topTitles.length ? (
        <ol className={styles.titles}>
          {topTitles.map((t) => (
            <li key={t.title}>
              <span>{t.title}</span>
              <span className={styles.muted}>{t.plays}×</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.note}>Nothing played.</p>
      )}
    </div>
  </div>
);

/** Everything over the range, against the same length of time before it */
export const UsageSummaryPane = ({ range }: { range: UsageRange }) => {
  const summary = useLoad(() => fetchUsageSummary(range), range, {
    live: true,
  });
  const s = summary.data;
  const versus = (now: number, before: number | undefined) =>
    before === undefined ? null : formatChange(now, before);
  const prevLabel = range === "7d" ? "the 7 days before" : "the 30 days before";
  return (
    <Pane title={`Everything · ${rangeLabels[range]}`}>
      {!s ? (
        <LoadState error={summary.error} onRetry={summary.reload} />
      ) : (
        <>
          <div className={styles.stats}>
            <Total
              value={formatDuration(s.totals.watchHours)}
              label="watched"
              change={versus(s.totals.watchHours, s.previous?.watchHours)}
              versus={prevLabel}
            />
            <Total
              value={String(s.totals.viewers)}
              label="viewers"
              change={versus(s.totals.viewers, s.previous?.viewers)}
              versus={prevLabel}
            />
            <Total
              value={String(s.totals.sessions)}
              label="visits"
              change={versus(s.totals.sessions, s.previous?.sessions)}
              versus={prevLabel}
            />
            <Total
              value={String(s.totals.videosPlayed)}
              label="videos played"
              change={versus(s.totals.videosPlayed, s.previous?.videosPlayed)}
              versus={prevLabel}
            />
          </div>
          <UsageBody
            days={s.days}
            heatmap={s.heatmap}
            topTitles={s.topTitles}
          />
        </>
      )}
    </Pane>
  );
};

/** One headline total with its change against the previous period */
const Total = ({
  value,
  label,
  change,
  versus,
}: {
  value: string;
  label: string;
  change: string | null;
  versus: string;
}) => (
  <div className={styles.stat}>
    <strong>{value}</strong>
    <span>{label}</span>
    {change && (
      <span
        className={styles.change}
        data-trend={
          change.startsWith("+") || change === "new"
            ? "up"
            : change.startsWith("−")
              ? "down"
              : undefined
        }
        title={`Compared with ${versus}`}
      >
        {change}
      </span>
    )}
  </div>
);

/** One room's or person's daily watch time, when they're around, totals and most played titles */
export const UsageDetailPane = ({
  target,
  label,
  range,
}: {
  target: Target;
  label: string;
  range: UsageRange;
}) => {
  const detail = useLoad(
    () => fetchUsageDetail(target, range),
    JSON.stringify(target) + range,
    { live: true },
  );
  const data = detail.data;
  const totals = data && totalsOf(data.days);
  return (
    <Pane title={`${label} · ${rangeLabels[range]}`}>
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
          <UsageBody
            days={data.days}
            heatmap={data.heatmap}
            topTitles={data.topTitles}
          />
        </>
      ) : (
        <LoadState error={detail.error} onRetry={detail.reload} />
      )}
    </Pane>
  );
};

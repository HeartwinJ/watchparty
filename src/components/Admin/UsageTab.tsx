import { useState } from "react";
import { Badge, Drawer, SegmentedControl, Table } from "@mantine/core";
import {
  fetchUsage,
  fetchUsageDetail,
  formatAgo,
  formatHours,
  type RoomUsageRow,
  type UsageGrouping,
  type UsageRange,
  type UserUsageRow,
} from "../../utils/admin";
import { roomDisplayName } from "../../utils/rooms";
import { BarChart } from "./BarChart";
import { LoadState, useLoad } from "./shared";
import styles from "./Admin.module.css";

type Target = { roomId: string } | { userId: string | null };

const rangeLabels: Record<UsageRange, string> = {
  "7d": "7 days",
  "30d": "30 days",
  all: "All time",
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

/** Totals per room or per person over a range; a row opens its daily chart */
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
  const roomRows =
    by === "room" && usage.data?.every((r) => "roomId" in r)
      ? (usage.data as RoomUsageRow[])
      : null;
  const userRows =
    by === "user" && usage.data?.every((r) => "rooms" in r)
      ? (usage.data as UserUsageRow[])
      : null;

  return (
    <section className={styles.section}>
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
            { value: "room", label: "Rooms" },
            { value: "user", label: "People" },
          ]}
          aria-label="Group by"
        />
      </div>
      {!usage.data || (!roomRows && !userRows) ? (
        <LoadState error={usage.error} onRetry={usage.reload} />
      ) : usage.data.length === 0 ? (
        <p className={styles.note}>Nobody watched anything in this range.</p>
      ) : (
        <div className={styles.card}>
          <Table.ScrollContainer minWidth={360}>
            <Table verticalSpacing="sm" highlightOnHover>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{by === "room" ? "Room" : "Person"}</Table.Th>
                  <Table.Th className={styles.num}>Watched</Table.Th>
                  <Table.Th className={styles.num}>Sessions</Table.Th>
                  <Table.Th className={`${styles.num} ${styles.hideSm}`}>
                    {by === "room" ? "Viewers" : "Rooms"}
                  </Table.Th>
                  {by === "room" && (
                    <Table.Th className={`${styles.num} ${styles.hideSm}`}>
                      Peak
                    </Table.Th>
                  )}
                  <Table.Th className={styles.num}>Videos</Table.Th>
                  <Table.Th className={styles.hideSm}>Last active</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {roomRows?.map((row) => (
                  <Table.Tr
                    key={row.roomId}
                    className={styles.clickable}
                    tabIndex={0}
                    onClick={() =>
                      setOpen({
                        target: { roomId: row.roomId },
                        label: roomLabel(row),
                      })
                    }
                    onKeyDown={(e) =>
                      e.key === "Enter" &&
                      setOpen({
                        target: { roomId: row.roomId },
                        label: roomLabel(row),
                      })
                    }
                  >
                    <Table.Td>
                      <div className={styles.name}>
                        {roomLabel(row)}
                        {row.deleted && (
                          <Badge size="xs" variant="light" color="gray">
                            Deleted
                          </Badge>
                        )}
                      </div>
                      <div className={styles.sub}>{row.roomId}</div>
                    </Table.Td>
                    <Table.Td className={styles.num}>
                      {formatHours(row.watchHours)}
                    </Table.Td>
                    <Table.Td className={styles.num}>{row.sessions}</Table.Td>
                    <Table.Td className={`${styles.num} ${styles.hideSm}`}>
                      {row.uniqueViewers}
                    </Table.Td>
                    <Table.Td className={`${styles.num} ${styles.hideSm}`}>
                      {row.peakViewers}
                    </Table.Td>
                    <Table.Td className={styles.num}>
                      {row.videosPlayed}
                    </Table.Td>
                    <Table.Td className={styles.hideSm}>
                      {formatAgo(row.lastActive, now)}
                    </Table.Td>
                  </Table.Tr>
                ))}
                {userRows?.map((row) => (
                  <Table.Tr
                    key={row.userId ?? "anonymous"}
                    className={styles.clickable}
                    tabIndex={0}
                    onClick={() =>
                      setOpen({
                        target: { userId: row.userId },
                        label: userLabel(row),
                      })
                    }
                    onKeyDown={(e) =>
                      e.key === "Enter" &&
                      setOpen({
                        target: { userId: row.userId },
                        label: userLabel(row),
                      })
                    }
                  >
                    <Table.Td>
                      <div className={styles.name}>{userLabel(row)}</div>
                    </Table.Td>
                    <Table.Td className={styles.num}>
                      {formatHours(row.watchHours)}
                    </Table.Td>
                    <Table.Td className={styles.num}>{row.sessions}</Table.Td>
                    <Table.Td className={`${styles.num} ${styles.hideSm}`}>
                      {row.rooms}
                    </Table.Td>
                    <Table.Td className={styles.num}>
                      {row.userId === null ? "–" : row.videosPlayed}
                    </Table.Td>
                    <Table.Td className={styles.hideSm}>
                      {formatAgo(row.lastActive, now)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </div>
      )}
      <p className={styles.note} style={{ marginTop: "var(--wp-sp-3)" }}>
        Watched = time people were in a room while it played. Days are UTC.
      </p>
      <UsageDrawer
        target={open?.target ?? null}
        label={open?.label ?? ""}
        range={range}
        onClose={() => setOpen(null)}
      />
    </section>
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
              <strong>
                {formatHours(Math.round(totals.hours * 100) / 100)}
              </strong>
              <span>watched</span>
            </div>
            <div className={styles.stat}>
              <strong>{totals.sessions}</strong>
              <span>sessions</span>
            </div>
            <div className={styles.stat}>
              <strong>{totals.videos}</strong>
              <span>videos played</span>
            </div>
          </div>
          <BarChart
            label="Watch hours per day"
            bars={data.days.map((d) => ({
              label: dayLabel(d.day),
              value: d.watchHours,
            }))}
            format={formatHours}
          />
          <h3 className={styles.note}>Most played</h3>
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

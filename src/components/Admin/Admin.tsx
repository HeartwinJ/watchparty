import { useEffect, useMemo, useState } from "react";
import { Tabs } from "@mantine/core";
import {
  IconAlertTriangle,
  IconChartBar,
  IconDoor,
  IconUsers,
} from "@tabler/icons-react";
import {
  BACKUP_STALE_MS,
  fetchOverview,
  formatAgo,
  formatBytes,
  formatDuration,
} from "../../utils/admin";
import { AppBar } from "../AppBar/AppBar";
import { PeopleTab } from "./PeopleTab";
import { RoomsTab } from "./RoomsTab";
import { UsageTab } from "./UsageTab";
import { AdminContext, useLoad } from "./shared";
import styles from "./Admin.module.css";

export type AdminSection = "people" | "rooms" | "usage";
const SECTIONS: AdminSection[] = ["people", "rooms", "usage"];

/** The section in the URL's hash (`/admin#rooms`), so a reload or a shared link keeps it */
export const sectionFromHash = (hash: string): AdminSection => {
  const name = hash.replace(/^#/, "");
  return (SECTIONS as string[]).includes(name)
    ? (name as AdminSection)
    : "people";
};

const plural = (n: number, one: string, many = one + "s") =>
  `${n} ${n === 1 ? one : many}`;

/** The platform owner's admin page: headline numbers, then People (accounts + invites), Rooms and Usage */
export const Admin = () => {
  const [tab, setTab] = useState<AdminSection>(() =>
    sectionFromHash(window.location.hash),
  );
  const overview = useLoad(fetchOverview);
  useEffect(() => {
    document.title = "Admin · WatchParty";
  }, []);
  const show = (section: AdminSection) => {
    setTab(section);
    window.history.replaceState(window.history.state, "", "#" + section);
  };
  const context = useMemo(
    () => ({ overview: overview.data, refresh: () => void overview.reload() }),
    [overview.data, overview.reload],
  );
  const o = overview.data;

  return (
    <AdminContext.Provider value={context}>
      <div className={styles.page}>
        <AppBar />
        <main className={styles.admin}>
          <h1>Admin</h1>
          <div className={styles.overview} aria-label="Overview" role="group">
            <Stat
              label="People"
              value={o?.accounts}
              hint={o && (o.accountsOnline ? `${o.accountsOnline} online` : "")}
              onClick={() => show("people")}
            />
            <Stat
              label="Invites open"
              value={o?.pendingInvites}
              onClick={() => show("people")}
            />
            <Stat
              label="Rooms"
              value={o?.rooms}
              onClick={() => show("rooms")}
            />
            <Stat
              label="Live now"
              value={o?.liveRooms}
              hint={
                o &&
                (o.peopleNow ? plural(o.peopleNow, "person", "people") : "")
              }
              live={Boolean(o?.liveRooms)}
              onClick={() => show("rooms")}
            />
            <Stat
              label="Watched, 7 days"
              value={o && formatDuration(o.watchHours7d)}
              onClick={() => show("usage")}
            />
            <Stat
              label="Database"
              value={o && formatBytes(o.dbBytes)}
              hint={o && backupHint(o.lastBackupAt)}
              warn={Boolean(o && isBackupStale(o.lastBackupAt))}
            />
          </div>
          <Tabs
            value={tab}
            onChange={(v) => v && show(v as AdminSection)}
            keepMounted={false}
            className={styles.tabs}
          >
            <Tabs.List>
              <Tabs.Tab value="people" leftSection={<IconUsers size={16} />}>
                People
              </Tabs.Tab>
              <Tabs.Tab value="rooms" leftSection={<IconDoor size={16} />}>
                Rooms
              </Tabs.Tab>
              <Tabs.Tab value="usage" leftSection={<IconChartBar size={16} />}>
                Usage
              </Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="people">
              <PeopleTab />
            </Tabs.Panel>
            <Tabs.Panel value="rooms">
              <RoomsTab />
            </Tabs.Panel>
            <Tabs.Panel value="usage">
              <UsageTab />
            </Tabs.Panel>
          </Tabs>
        </main>
      </div>
    </AdminContext.Provider>
  );
};

/** The backup line under the database size: when the newest backup was written, or that there's none */
const backupHint = (lastBackupAt: number | null) => {
  if (lastBackupAt === null) {
    return "No backups found";
  }
  const ago = formatAgo(lastBackupAt);
  // "Last backup just now / yesterday / 5 h ago / Dec 3"
  return `Last backup ${/^(Just now|Yesterday)$/.test(ago) ? ago.toLowerCase() : ago}`;
};

/** The newest backup is more than 2 days old (the sidecar writes one every night) */
const isBackupStale = (lastBackupAt: number | null, now = Date.now()) =>
  lastBackupAt !== null && now - lastBackupAt > BACKUP_STALE_MS;

/** One headline number; clicking it opens its section (a stat without a section is plain text) */
const Stat = ({
  label,
  value,
  hint,
  live = false,
  warn = false,
  onClick,
}: {
  label: string;
  value: number | string | undefined;
  hint?: string | false;
  live?: boolean;
  /** The hint is a warning (yellow) */
  warn?: boolean;
  onClick?: () => void;
}) => {
  const body = (
    <>
      <span className={styles.statLabel}>
        {live && <span className={styles.liveDot} aria-hidden="true" />}
        {label}
      </span>
      <strong className={styles.statValue}>{value ?? "–"}</strong>
      {hint ? (
        <span className={warn ? styles.statWarn : styles.statHint}>
          {warn && <IconAlertTriangle size={12} aria-hidden="true" />}
          {hint}
        </span>
      ) : null}
    </>
  );
  return onClick ? (
    <button type="button" className={styles.statCard} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={`${styles.statCard} ${styles.statStatic}`}>{body}</div>
  );
};

export default Admin;

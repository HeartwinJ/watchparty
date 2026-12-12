import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ActionIcon, Tabs, Tooltip } from "@mantine/core";
import {
  IconActivity,
  IconAlertTriangle,
  IconChartBar,
  IconDoor,
  IconRefresh,
  IconServer,
  IconUsers,
} from "@tabler/icons-react";
import {
  BACKUP_STALE_MS,
  fetchOverview,
  formatAgo,
  formatBytes,
  formatChange,
  formatDuration,
} from "../../utils/admin";
import { AppBar } from "../AppBar/AppBar";
import { PeopleTab } from "./PeopleTab";
import { RoomsTab } from "./RoomsTab";
import { UsageTab } from "./UsageTab";
import { ActivityTab } from "./ActivityTab";
import { ServerTab } from "./ServerTab";
import { AdminContext, plural, useLoad } from "./shared";
import styles from "./Admin.module.css";

export type AdminSection = "people" | "rooms" | "usage" | "activity" | "server";
export const SECTIONS: AdminSection[] = [
  "people",
  "rooms",
  "usage",
  "activity",
  "server",
];

/** How often the page refreshes what it shows while the tab is visible */
export const POLL_MS = 15_000;

/** The section in the URL's hash (`/admin#rooms`), so a reload or a shared link keeps it */
export const sectionFromHash = (hash: string): AdminSection => {
  const name = hash.replace(/^#/, "");
  return (SECTIONS as string[]).includes(name)
    ? (name as AdminSection)
    : "people";
};

/** Whether a key press is typed into something (a field, an open dialog), so page shortcuts leave it alone */
export function isTyping(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  return Boolean(
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    el?.closest?.(
      "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [role='menu'], [role='listbox']",
    ),
  );
}

/** "Updated just now" / "Updated 40 s ago", kept current */
const UpdatedAt = ({ at }: { at: number | null }) => {
  const [, setNow] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setNow((n) => n + 1), 5000);
    return () => clearInterval(id);
  }, []);
  if (at === null) {
    return <span className={styles.updated}>Loading…</span>;
  }
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return (
    <span className={styles.updated} aria-live="off">
      {s < 5
        ? "Updated just now"
        : s < 60
          ? `Updated ${s} s ago`
          : `Updated ${Math.floor(s / 60)} min ago`}
    </span>
  );
};

/**
 * The platform owner's admin page: one screen tall on wide screens (each panel scrolls on its own), the headline
 * numbers and sections up top. Everything refreshes every 15 s while the tab is visible, when you come back to it,
 * after a change, with the refresh button or R. Keys: 1–5 sections, / search, R refresh.
 */
export const Admin = () => {
  const [tab, setTab] = useState<AdminSection>(() =>
    sectionFromHash(window.location.hash),
  );
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const context = useMemo(
    () => ({ overview: undefined, refresh, tick }),
    [refresh, tick],
  );
  const show = useCallback((section: AdminSection) => {
    setTab(section);
    window.history.replaceState(window.history.state, "", "#" + section);
  }, []);

  useEffect(() => {
    document.title = "Admin · WatchParty";
  }, []);

  // Poll while visible, and catch up when the tab comes back
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        refresh();
      }
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) {
        return;
      }
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= SECTIONS.length) {
        e.preventDefault();
        show(SECTIONS[n - 1]);
      } else if (e.key === "/") {
        const search = document.querySelector<HTMLInputElement>(
          "[data-admin-search]",
        );
        if (search) {
          e.preventDefault();
          search.focus();
        }
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        refresh();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show, refresh]);

  return (
    <AdminContext.Provider value={context}>
      <AdminPage tab={tab} show={show} />
    </AdminContext.Provider>
  );
};

/** Inside the context, so the overview follows the tick like everything else */
const AdminPage = ({
  tab,
  show,
}: {
  tab: AdminSection;
  show: (s: AdminSection) => void;
}) => {
  const overview = useLoad(fetchOverview, "", { live: true });
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  useEffect(() => {
    if (overview.data) {
      setUpdatedAt(Date.now());
    }
  }, [overview.data]);
  const parent = useAdminParent();
  const context = useMemo(
    () => ({ ...parent, overview: overview.data }),
    [parent, overview.data],
  );
  const o = overview.data;
  const change = o ? formatChange(o.watchHours7d, o.watchHoursPrev7d) : null;

  return (
    <AdminContext.Provider value={context}>
      <div className={styles.page}>
        <AppBar />
        <main className={styles.admin}>
          <Tabs
            value={tab}
            onChange={(v) => v && show(v as AdminSection)}
            keepMounted={false}
            variant="pills"
            radius="xl"
            classNames={{ root: styles.tabs, panel: styles.panel }}
          >
            <header className={styles.top}>
              <div className={styles.title}>
                <h1>Admin</h1>
                <div className={styles.refresh}>
                  <UpdatedAt at={updatedAt} />
                  <Tooltip
                    label="Refresh (R) · 1–5 sections · / search"
                    zIndex={400}
                  >
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      onClick={parent.refresh}
                      aria-label="Refresh"
                    >
                      <IconRefresh size={18} />
                    </ActionIcon>
                  </Tooltip>
                </div>
              </div>
              <Tabs.List className={styles.tabList}>
                <Tabs.Tab value="people" leftSection={<IconUsers size={16} />}>
                  People
                </Tabs.Tab>
                <Tabs.Tab value="rooms" leftSection={<IconDoor size={16} />}>
                  Rooms
                </Tabs.Tab>
                <Tabs.Tab
                  value="usage"
                  leftSection={<IconChartBar size={16} />}
                >
                  Usage
                </Tabs.Tab>
                <Tabs.Tab
                  value="activity"
                  leftSection={<IconActivity size={16} />}
                >
                  Activity
                </Tabs.Tab>
                <Tabs.Tab value="server" leftSection={<IconServer size={16} />}>
                  Server
                </Tabs.Tab>
              </Tabs.List>
              <div
                className={styles.overview}
                aria-label="Overview"
                role="group"
              >
                <Stat
                  label="People"
                  value={o?.accounts}
                  hint={
                    o && (o.accountsOnline ? `${o.accountsOnline} online` : "")
                  }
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
                  hint={change && `${change} vs the 7 before`}
                  onClick={() => show("usage")}
                />
                <Stat
                  label="Database"
                  value={o && formatBytes(o.dbBytes)}
                  hint={o && backupHint(o.lastBackupAt)}
                  warn={Boolean(o && isBackupStale(o.lastBackupAt))}
                  onClick={() => show("server")}
                />
              </div>
            </header>
            <Tabs.Panel value="people">
              <PeopleTab />
            </Tabs.Panel>
            <Tabs.Panel value="rooms">
              <RoomsTab />
            </Tabs.Panel>
            <Tabs.Panel value="usage">
              <UsageTab />
            </Tabs.Panel>
            <Tabs.Panel value="activity">
              <ActivityTab />
            </Tabs.Panel>
            <Tabs.Panel value="server">
              <ServerTab />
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

const useAdminParent = () => useContext(AdminContext);

/** One headline number; clicking it opens its section */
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
  hint?: string | false | null;
  live?: boolean;
  /** The hint is a warning (yellow) */
  warn?: boolean;
  onClick: () => void;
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
  return (
    <button type="button" className={styles.statCard} onClick={onClick}>
      {body}
    </button>
  );
};

export default Admin;

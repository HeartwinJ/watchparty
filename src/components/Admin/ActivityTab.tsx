import { useEffect, useState } from "react";
import { Badge, Button, SegmentedControl, Select } from "@mantine/core";
import {
  IconDoor,
  IconKey,
  IconLink,
  IconShieldX,
  IconUser,
} from "@tabler/icons-react";
import {
  fetchActivity,
  fetchFailures,
  formatAgo,
  type AuditEvent,
  type AuditKind,
  type FailureRange,
} from "../../utils/admin";
import { prettyRoomName } from "../../utils/rooms";
import { Empty, failed, LoadState, Pane, plural, useLoad } from "./shared";
import styles from "./Admin.module.css";

export type ActivityGroup =
  "all" | "rooms" | "accounts" | "invites" | "failures";

export const ACTIVITY_GROUPS: Record<ActivityGroup, AuditKind[]> = {
  all: [],
  rooms: [
    "room.host",
    "room.password",
    "room.kick",
    "room.deleted",
    "room.pinned",
    "room.download",
  ],
  accounts: [
    "user.disabled",
    "user.enabled",
    "user.deleted",
    "user.renamed",
    "user.roomLimit",
    "user.signedOut",
    "user.resetLink",
    "user.passwordReset",
    "user.passwordChanged",
  ],
  invites: ["invite.created", "invite.used", "invite.revoked"],
  failures: ["login.failed", "login.locked", "join.failed", "join.locked"],
};

const who = (p: AuditEvent["actor"]) =>
  p ? (p.username ?? "A deleted account") : "Someone";

const room = (e: AuditEvent) =>
  e.roomId ? prettyRoomName(e.roomId) : "a room";

/** One audit event as a sentence ("admin made alex host of Movie Night") */
export function describeEvent(e: AuditEvent): string {
  const actor = who(e.actor);
  const target = e.target?.username ?? e.detail ?? "someone";
  switch (e.kind) {
    case "room.host":
      return `${actor} made ${e.target?.username ?? "someone"} host of ${room(e)}${e.detail ? ` (${e.detail})` : ""}`;
    case "room.password":
      return e.detail === "on"
        ? `${actor} turned the password on in ${room(e)}`
        : e.detail === "off"
          ? `${actor} turned the password off in ${room(e)}`
          : `${actor} changed the password of ${room(e)}`;
    case "room.kick":
      return `${actor} removed ${e.detail ?? e.target?.username ?? "someone"} from ${room(e)}`;
    case "room.deleted":
      return e.detail === "inactive"
        ? `${room(e)} was deleted after being idle`
        : `${actor} deleted ${room(e)}`;
    case "room.pinned":
      return `${actor} ${e.detail === "unpinned" ? "unpinned" : "pinned"} ${room(e)}`;
    case "room.download":
      return `${actor} downloaded ${e.detail ?? "a video"} from ${room(e)}`;
    case "invite.created":
      return `${actor} made an invite${e.detail ? ` for ${e.detail}` : ""}`;
    case "invite.used":
      return `${actor} joined with an invite`;
    case "invite.revoked":
      return `${actor} revoked an invite${e.detail ? ` for ${e.detail}` : ""}`;
    case "user.disabled":
      return `${actor} disabled ${target}`;
    case "user.enabled":
      return `${actor} enabled ${target}`;
    case "user.deleted":
      return `${actor} deleted the account ${e.detail ?? "someone"}`;
    case "user.renamed":
      return `${actor} renamed ${e.detail ?? target}`;
    case "user.roomLimit":
      return `${actor} set ${e.target?.username ?? "someone"}'s room limit to ${e.detail ?? "default"}`;
    case "user.signedOut":
      // From their own Account dialog: everywhere but the browser they used
      return e.detail === "others"
        ? `${actor} signed out their other devices`
        : `${actor} logged ${target} out everywhere`;
    case "user.resetLink":
      return `${actor} made a password reset link for ${target}`;
    case "user.passwordReset":
      return `${target} set a new password with a reset link`;
    case "user.passwordChanged":
      return `${actor} changed their password`;
    case "login.failed":
      return e.target
        ? `Wrong password for ${e.target.username ?? "a deleted account"}`
        : "Failed login with an unknown username";
    case "login.locked":
      return "Too many failed logins: locked out for 10 minutes";
    case "join.failed":
      return `Wrong room password for ${room(e)}`;
    case "join.locked":
      return `Too many wrong room passwords for ${room(e)}: locked out`;
  }
}

const iconFor = (kind: AuditKind) =>
  kind.startsWith("room.") ? (
    <IconDoor size={16} />
  ) : kind.startsWith("invite.") ? (
    <IconLink size={16} />
  ) : kind.startsWith("user.") ? (
    <IconUser size={16} />
  ) : kind.endsWith(".locked") ? (
    <IconShieldX size={16} />
  ) : (
    <IconKey size={16} />
  );

/** Who changed what (newest first, filter, older pages) beside failed sign-ins per IP */
export const ActivityTab = () => {
  const [group, setGroup] = useState<ActivityGroup>("all");
  const [range, setRange] = useState<FailureRange>("7d");
  const first = useLoad(
    () => fetchActivity({ kinds: ACTIVITY_GROUPS[group] }),
    group,
    { live: true },
  );
  const failures = useLoad(() => fetchFailures(range), range, { live: true });
  const [older, setOlder] = useState<AuditEvent[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setOlder([]);
    setMore(null);
  }, [group]);
  const events = [...(first.data?.events ?? []), ...older];
  const hasMore = more ?? first.data?.more ?? false;
  const now = Date.now();

  const loadOlder = async () => {
    const last = events[events.length - 1];
    if (!last) {
      return;
    }
    setLoading(true);
    try {
      const page = await fetchActivity({
        kinds: ACTIVITY_GROUPS[group],
        before: last.id,
      });
      setOlder((prev) => [...prev, ...page.events]);
      setMore(page.more);
    } catch {
      failed("load older activity");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.split} data-layout="activity">
      <Pane
        title="Activity"
        actions={
          <Select
            size="xs"
            value={group}
            onChange={(v) => v && setGroup(v as ActivityGroup)}
            allowDeselect={false}
            data={[
              { value: "all", label: "Everything" },
              { value: "rooms", label: "Rooms" },
              { value: "accounts", label: "Accounts" },
              { value: "invites", label: "Invites" },
              { value: "failures", label: "Failed sign-ins" },
            ]}
            aria-label="Show"
            comboboxProps={{ zIndex: 400 }}
            className={styles.filterSelect}
          />
        }
      >
        {!first.data ? (
          <LoadState error={first.error} onRetry={first.reload} />
        ) : events.length === 0 ? (
          <Empty>
            Nothing yet. Changes to rooms and accounts show up here.
          </Empty>
        ) : (
          <>
            <ul className={styles.events} aria-label="Activity">
              {events.map((e) => (
                <li
                  key={e.id}
                  className={styles.event}
                  data-failure={
                    e.kind.startsWith("login.") || e.kind.startsWith("join.")
                      ? true
                      : undefined
                  }
                >
                  <span className={styles.eventIcon} aria-hidden="true">
                    {iconFor(e.kind)}
                  </span>
                  <span className={styles.eventText}>{describeEvent(e)}</span>
                  <span className={styles.eventIp}>{e.ip ?? ""}</span>
                  <time
                    className={styles.eventTime}
                    dateTime={new Date(e.at).toISOString()}
                    title={new Date(e.at).toLocaleString()}
                  >
                    {formatAgo(e.at, now)}
                  </time>
                </li>
              ))}
            </ul>
            {hasMore && (
              <Button
                variant="subtle"
                color="gray"
                size="compact-sm"
                mt="sm"
                loading={loading}
                onClick={loadOlder}
              >
                Load older
              </Button>
            )}
          </>
        )}
      </Pane>
      <Pane
        title="Failed sign-ins"
        actions={
          <SegmentedControl
            size="xs"
            value={range}
            onChange={(v) => setRange(v as FailureRange)}
            data={[
              { value: "24h", label: "24 h" },
              { value: "7d", label: "7 days" },
              { value: "30d", label: "30 days" },
            ]}
            aria-label="Range"
          />
        }
      >
        <p className={styles.hint}>
          Wrong passwords per IP address, for logins and room passwords. After
          10 misses in 10 minutes an address is locked out for a while.
        </p>
        {!failures.data ? (
          <LoadState error={failures.error} onRetry={failures.reload} />
        ) : failures.data.rows.length === 0 ? (
          <Empty>No failed sign-ins.</Empty>
        ) : (
          <ul className={styles.list} aria-label="Failed sign-ins">
            {failures.data.rows.map((r) => (
              <li key={r.ip} className={styles.row}>
                <div className={styles.rowMain}>
                  <div className={styles.name}>
                    <span className={styles.mono}>{r.ip}</span>
                    {r.lockedNow && (
                      <Badge size="xs" variant="light" color="var(--wp-danger)">
                        Locked out
                      </Badge>
                    )}
                  </div>
                  <div className={styles.meta}>
                    {[
                      r.logins && plural(r.logins, "login"),
                      r.joins && plural(r.joins, "room password"),
                      r.lockouts && plural(r.lockouts, "lockout"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {` · last ${formatAgo(r.lastAt, now).toLowerCase()}`}
                  </div>
                </div>
                <div className={styles.rowSide}>{r.failures}</div>
              </li>
            ))}
          </ul>
        )}
      </Pane>
    </div>
  );
};

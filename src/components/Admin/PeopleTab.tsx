import { useState } from "react";
import { ActionIcon, Badge, Button, Menu } from "@mantine/core";
import {
  IconChevronDown,
  IconDots,
  IconKey,
  IconLink,
  IconLock,
  IconLockOpen,
  IconTrash,
  IconUserPlus,
} from "@tabler/icons-react";
import {
  createResetLink,
  deleteUser,
  fetchInvites,
  fetchUsers,
  formatAgo,
  formatDate,
  formatUntil,
  revokeInvite,
  setUserDisabled,
  type AdminInvite,
  type AdminUser,
} from "../../utils/admin";
import { createInviteLink } from "../../utils/auth";
import { useAuth } from "../AuthGate/AuthGate";
import { UserAvatar } from "../Avatar/Avatar";
import { copyText } from "../App/shell/invite";
import { toast } from "../App/ui/toast";
import {
  ConfirmModal,
  Empty,
  failed,
  LinkModal,
  LoadState,
  useAdmin,
  useLoad,
} from "./shared";
import styles from "./Admin.module.css";

/** The platform owner first, then who's online, then by last seen; disabled accounts last */
export function sortAccounts(users: AdminUser[]): AdminUser[] {
  const rank = (u: AdminUser) =>
    u.platformOwner ? 0 : u.disabled ? 3 : u.online ? 1 : 2;
  return [...users].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.lastSeen ?? 0) - (a.lastSeen ?? 0) ||
      a.username.localeCompare(b.username),
  );
}

/** "2 of 3 rooms" with a room limit, "2 rooms" without one (and always for the platform owner) */
export function roomsHosted(user: AdminUser, limit: number | null): string {
  const n = user.roomsHosted;
  if (limit !== null && !user.platformOwner) {
    return `${n} of ${limit} rooms`;
  }
  return `${n} ${n === 1 ? "room" : "rooms"}`;
}

const pastInviteStatus = (invite: AdminInvite) =>
  invite.usedAt !== null
    ? `Used by ${invite.usedBy ?? "a deleted account"}`
    : "Expired";

type Confirm =
  | { kind: "delete" | "disable"; user: AdminUser }
  | { kind: "revoke"; invite: AdminInvite };

/** Accounts (reset links, disable, delete) and invite links, with the invite button up top */
export const PeopleTab = () => {
  const { authRequired } = useAuth();
  const { overview, refresh } = useAdmin();
  const users = useLoad(fetchUsers);
  const invites = useLoad(fetchInvites);
  const [link, setLink] = useState<{
    url: string;
    title: string;
    description: string;
  } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const now = Date.now();
  const limit = overview?.roomLimit ?? null;

  const showLink = async (url: string, title: string, description: string) => {
    await copyText(url, "Link");
    setLink({ url, title, description });
  };

  const invite = async () => {
    setInviting(true);
    try {
      const made = await createInviteLink();
      await showLink(
        made.url,
        "Invite link",
        "Anyone with this link can create one account. It works once and expires in 7 days. You won't see it again after closing this, so send it now.",
      );
      void invites.reload();
      refresh();
    } catch {
      failed("create an invite");
    } finally {
      setInviting(false);
    }
  };

  const reset = async (user: AdminUser) => {
    try {
      const made = await createResetLink(user.id);
      await showLink(
        made.url,
        `Password reset for ${user.username}`,
        "Send this to them. It works once, for 24 hours, and replaces any earlier reset link. Setting a new password logs them out everywhere.",
      );
    } catch {
      failed("make a reset link");
    }
  };

  const toggle = async (user: AdminUser) => {
    try {
      await setUserDisabled(user.id, !user.disabled);
      toast(
        user.disabled
          ? `${user.username} can log in again`
          : `${user.username} is disabled and was logged out`,
        { tone: "success", id: "admin-user" },
      );
      setConfirm(null);
      void users.reload();
      refresh();
    } catch {
      failed(user.disabled ? "enable the account" : "disable the account");
    }
  };

  const remove = async (user: AdminUser) => {
    try {
      const { roomsMoved } = await deleteUser(user.id);
      toast(
        roomsMoved
          ? `${user.username} deleted. Their ${roomsMoved === 1 ? "room is" : `${roomsMoved} rooms are`} yours now.`
          : `${user.username} deleted`,
        { tone: "success", id: "admin-user" },
      );
      setConfirm(null);
      void users.reload();
      refresh();
    } catch {
      failed("delete the account");
    }
  };

  const revoke = async (invite: AdminInvite) => {
    try {
      await revokeInvite(invite.id);
      toast("Invite revoked. Its link no longer works.", {
        tone: "success",
        id: "admin-invite",
      });
      setConfirm(null);
      void invites.reload();
      refresh();
    } catch {
      failed("revoke the invite");
    }
  };

  const onConfirm = async () => {
    if (!confirm) {
      return;
    }
    setBusy(true);
    try {
      if (confirm.kind === "revoke") {
        await revoke(confirm.invite);
      } else if (confirm.kind === "disable") {
        await toggle(confirm.user);
      } else {
        await remove(confirm.user);
      }
    } finally {
      setBusy(false);
    }
  };

  const open = (invites.data ?? []).filter(
    (i) => i.usedAt === null && i.expiresAt > now,
  );
  const past = (invites.data ?? []).filter(
    (i) => !(i.usedAt === null && i.expiresAt > now),
  );

  return (
    <>
      <div className={styles.sectionHead}>
        <div>
          <h2>People</h2>
          <p className={styles.note}>
            {authRequired
              ? "Everyone with an account. New people join with an invite link."
              : "Accounts are off: without ADMIN_PASSWORD everyone who can reach the server is the platform owner."}
          </p>
        </div>
        {authRequired && (
          <Button
            leftSection={<IconUserPlus size={16} />}
            onClick={invite}
            loading={inviting}
          >
            Invite someone
          </Button>
        )}
      </div>

      {authRequired &&
        (invites.data ? (
          open.length > 0 && (
            <section className={styles.section} aria-label="Open invites">
              <h3 className={styles.subhead}>Waiting to be used</h3>
              <ul className={styles.list}>
                {open.map((inv) => (
                  <li key={inv.id} className={styles.row}>
                    <span className={styles.rowIcon} aria-hidden="true">
                      <IconLink size={16} />
                    </span>
                    <div className={styles.rowMain}>
                      <div className={styles.name}>Invite link</div>
                      <div className={styles.meta}>
                        {`Made ${formatAgo(inv.createdAt, now).toLowerCase()} · expires ${formatUntil(inv.expiresAt, now)}`}
                      </div>
                    </div>
                    <Button
                      size="compact-sm"
                      variant="subtle"
                      color="var(--wp-danger)"
                      onClick={() =>
                        setConfirm({ kind: "revoke", invite: inv })
                      }
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
              <p className={styles.hint}>
                Invite links are only shown once, when you make them. Lost one?
                Revoke it and make a new one.
              </p>
            </section>
          )
        ) : (
          <LoadState error={invites.error} onRetry={invites.reload} />
        ))}

      <section className={styles.section} aria-label="Accounts">
        <h3 className={styles.subhead}>Accounts</h3>
        {users.data ? (
          <ul className={styles.list}>
            {sortAccounts(users.data).map((user) => (
              <li
                key={user.id}
                className={`${styles.row} ${styles.accountRow}`}
                data-disabled={user.disabled || undefined}
              >
                <UserAvatar
                  id={user.id}
                  name={user.username}
                  size={36}
                  presence={user.online}
                  className={styles.rowAvatar}
                />
                <div className={styles.rowMain}>
                  <div className={styles.name}>
                    {user.username}
                    {user.platformOwner && (
                      <Badge size="xs" variant="light">
                        Owner
                      </Badge>
                    )}
                    {user.disabled && (
                      <Badge size="xs" variant="light" color="var(--wp-danger)">
                        Disabled
                      </Badge>
                    )}
                  </div>
                  <div className={styles.meta}>
                    {user.online ? (
                      <span className={styles.online}>Online now</span>
                    ) : user.lastSeen ? (
                      `Last seen ${formatAgo(user.lastSeen, now).toLowerCase()}`
                    ) : (
                      "Not seen yet"
                    )}
                    {` · Joined ${formatDate(user.createdAt, now)}`}
                  </div>
                </div>
                <div
                  className={styles.rowSide}
                  title="Rooms they host"
                  data-full={
                    (limit !== null &&
                      !user.platformOwner &&
                      user.roomsHosted >= limit) ||
                    undefined
                  }
                >
                  {roomsHosted(user, limit)}
                </div>
                <div className={styles.rowMenu}>
                  {!user.platformOwner && (
                    <Menu position="bottom-end" zIndex={400}>
                      <Menu.Target>
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={`Manage ${user.username}`}
                        >
                          <IconDots size={18} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Item
                          leftSection={<IconKey size={16} />}
                          onClick={() => reset(user)}
                        >
                          Password reset link
                        </Menu.Item>
                        <Menu.Item
                          leftSection={
                            user.disabled ? (
                              <IconLockOpen size={16} />
                            ) : (
                              <IconLock size={16} />
                            )
                          }
                          onClick={() =>
                            user.disabled
                              ? toggle(user)
                              : setConfirm({ kind: "disable", user })
                          }
                        >
                          {user.disabled ? "Enable" : "Disable"}
                        </Menu.Item>
                        <Menu.Divider />
                        <Menu.Item
                          color="var(--wp-danger)"
                          leftSection={<IconTrash size={16} />}
                          onClick={() => setConfirm({ kind: "delete", user })}
                        >
                          Delete account
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <LoadState error={users.error} onRetry={users.reload} />
        )}
      </section>

      {authRequired && invites.data && (
        <section className={styles.section} aria-label="Past invites">
          {past.length === 0 && open.length === 0 ? (
            <Empty>
              No invites yet. Invite someone to give them an account.
            </Empty>
          ) : past.length > 0 ? (
            <>
              <Button
                variant="subtle"
                color="gray"
                size="compact-sm"
                rightSection={
                  <IconChevronDown
                    size={14}
                    className={showPast ? styles.flip : undefined}
                  />
                }
                aria-expanded={showPast}
                onClick={() => setShowPast((v) => !v)}
              >
                {showPast ? "Hide" : "Show"} used and expired invites (
                {past.length})
              </Button>
              {showPast && (
                <ul className={`${styles.list} ${styles.pastList}`}>
                  {past.map((inv) => (
                    <li key={inv.id} className={styles.row}>
                      <span className={styles.rowIcon} aria-hidden="true">
                        <IconLink size={16} />
                      </span>
                      <div className={styles.rowMain}>
                        <div className={styles.muted}>
                          {pastInviteStatus(inv)}
                        </div>
                        <div className={styles.meta}>
                          Made {formatDate(inv.createdAt, now)}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </section>
      )}

      <LinkModal
        link={link?.url ?? null}
        title={link?.title ?? ""}
        description={link?.description ?? ""}
        onClose={() => setLink(null)}
      />
      <ConfirmModal
        opened={confirm !== null}
        title={
          confirm?.kind === "revoke"
            ? "Revoke this invite?"
            : confirm?.kind === "disable"
              ? `Disable ${confirm.user.username}?`
              : `Delete ${confirm?.user.username ?? ""}?`
        }
        confirmLabel={
          confirm?.kind === "revoke"
            ? "Revoke invite"
            : confirm?.kind === "disable"
              ? "Disable"
              : "Delete account"
        }
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={onConfirm}
      >
        {confirm?.kind === "revoke"
          ? "The link stops working right away. Anyone who has it won't be able to make an account."
          : confirm?.kind === "disable"
            ? "They're logged out right away and can't log in until you enable them again. Their rooms stay as they are."
            : "They're logged out right away and can't log in again. Their rooms move to you; their usage stays in the reports. This can't be undone."}
      </ConfirmModal>
    </>
  );
};

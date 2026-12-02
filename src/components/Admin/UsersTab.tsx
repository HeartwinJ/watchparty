import { useState } from "react";
import { ActionIcon, Badge, Button, Menu, Table } from "@mantine/core";
import {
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
  revokeInvite,
  setUserDisabled,
  type AdminInvite,
  type AdminUser,
} from "../../utils/admin";
import { createInviteLink } from "../../utils/auth";
import { useAuth } from "../AuthGate/AuthGate";
import { copyText } from "../App/shell/invite";
import { toast } from "../App/ui/toast";
import { ConfirmModal, LinkModal, LoadState, useLoad } from "./shared";
import styles from "./Admin.module.css";

const failed = (what: string) =>
  toast(`Couldn't ${what}. Try again.`, { tone: "danger", id: "admin-error" });

function inviteStatus(invite: AdminInvite, now: number) {
  if (invite.usedAt !== null) {
    return `Used by ${invite.usedBy ?? "a deleted account"}`;
  }
  if (invite.expiresAt <= now) {
    return "Expired";
  }
  return `Open · expires ${new Date(invite.expiresAt).toLocaleDateString()}`;
}

/** Accounts (disable, delete, password-reset links) and invite links */
export const UsersTab = () => {
  const { authRequired } = useAuth();
  const users = useLoad(fetchUsers);
  const invites = useLoad(fetchInvites);
  const [link, setLink] = useState<{
    url: string;
    title: string;
    description: string;
  } | null>(null);
  const [toDelete, setToDelete] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();

  const showLink = async (url: string, title: string, description: string) => {
    await copyText(url, "Link");
    setLink({ url, title, description });
  };

  const invite = async () => {
    setBusy(true);
    try {
      const made = await createInviteLink();
      await showLink(
        made.url,
        "Invite link",
        "Anyone with this link can create one account. It works once and expires in 7 days.",
      );
      void invites.reload();
    } catch {
      failed("create an invite");
    } finally {
      setBusy(false);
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
      void users.reload();
    } catch {
      failed(user.disabled ? "enable the account" : "disable the account");
    }
  };

  const remove = async () => {
    if (!toDelete) {
      return;
    }
    setBusy(true);
    try {
      const { roomsMoved } = await deleteUser(toDelete.id);
      toast(
        roomsMoved
          ? `${toDelete.username} deleted. Their ${roomsMoved === 1 ? "room is" : `${roomsMoved} rooms are`} yours now.`
          : `${toDelete.username} deleted`,
        { tone: "success", id: "admin-user" },
      );
      setToDelete(null);
      void users.reload();
    } catch {
      failed("delete the account");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: number) => {
    try {
      await revokeInvite(id);
      void invites.reload();
    } catch {
      failed("revoke the invite");
    }
  };

  return (
    <>
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <h2>Accounts</h2>
          {authRequired && (
            <Button
              leftSection={<IconUserPlus size={16} />}
              onClick={invite}
              loading={busy && !toDelete}
            >
              Invite someone
            </Button>
          )}
        </div>
        {!authRequired && (
          <p className={styles.note}>
            Accounts are off: without ADMIN_PASSWORD everyone who can reach the
            server is the platform owner.
          </p>
        )}
        {users.data ? (
          <div className={styles.card}>
            <Table.ScrollContainer minWidth={360}>
              <Table verticalSpacing="sm" highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Account</Table.Th>
                    <Table.Th className={styles.num}>Rooms</Table.Th>
                    <Table.Th>Last seen</Table.Th>
                    <Table.Th className={styles.hideSm}>Joined</Table.Th>
                    <Table.Th aria-label="Actions" />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {users.data.map((user) => (
                    <Table.Tr key={user.id}>
                      <Table.Td>
                        <div className={styles.name}>
                          {user.username}
                          {user.platformOwner && (
                            <Badge size="xs" variant="light">
                              Owner
                            </Badge>
                          )}
                          {user.disabled && (
                            <Badge size="xs" color="var(--wp-danger)">
                              Disabled
                            </Badge>
                          )}
                          {user.online && (
                            <Badge
                              size="xs"
                              variant="dot"
                              color="var(--wp-success)"
                            >
                              Online
                            </Badge>
                          )}
                        </div>
                      </Table.Td>
                      <Table.Td className={styles.num}>
                        {user.roomsHosted}
                      </Table.Td>
                      <Table.Td>
                        {user.online ? "Now" : formatAgo(user.lastSeen, now)}
                      </Table.Td>
                      <Table.Td className={styles.hideSm}>
                        {new Date(user.createdAt).toLocaleDateString()}
                      </Table.Td>
                      <Table.Td>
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
                                onClick={() => toggle(user)}
                              >
                                {user.disabled ? "Enable" : "Disable"}
                              </Menu.Item>
                              <Menu.Divider />
                              <Menu.Item
                                color="var(--wp-danger)"
                                leftSection={<IconTrash size={16} />}
                                onClick={() => setToDelete(user)}
                              >
                                Delete account
                              </Menu.Item>
                            </Menu.Dropdown>
                          </Menu>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </div>
        ) : (
          <LoadState error={users.error} onRetry={users.reload} />
        )}
      </section>

      {authRequired && (
        <section className={styles.section}>
          <div className={styles.sectionHead}>
            <h2>Invites</h2>
          </div>
          {invites.data ? (
            invites.data.length ? (
              <div className={styles.card}>
                <Table verticalSpacing="sm">
                  <Table.Tbody>
                    {invites.data.map((inv) => {
                      const open = inv.usedAt === null && inv.expiresAt > now;
                      return (
                        <Table.Tr key={inv.id}>
                          <Table.Td>
                            <div className={styles.name}>
                              <IconLink size={14} />
                              {new Date(inv.createdAt).toLocaleDateString()}
                            </div>
                          </Table.Td>
                          <Table.Td className={open ? "" : styles.muted}>
                            {inviteStatus(inv, now)}
                          </Table.Td>
                          <Table.Td className={styles.num}>
                            {open && (
                              <Button
                                size="compact-sm"
                                variant="subtle"
                                color="var(--wp-danger)"
                                onClick={() => revoke(inv.id)}
                              >
                                Revoke
                              </Button>
                            )}
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </div>
            ) : (
              <p className={styles.note}>No invites yet.</p>
            )
          ) : (
            <LoadState error={invites.error} onRetry={invites.reload} />
          )}
        </section>
      )}

      <LinkModal
        link={link?.url ?? null}
        title={link?.title ?? ""}
        description={link?.description ?? ""}
        onClose={() => setLink(null)}
      />
      <ConfirmModal
        opened={toDelete !== null}
        title={`Delete ${toDelete?.username ?? ""}?`}
        confirmLabel="Delete account"
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={remove}
      >
        They're logged out right away and can't log in again. Their rooms move
        to you; their usage stays in the reports. This can't be undone.
      </ConfirmModal>
    </>
  );
};

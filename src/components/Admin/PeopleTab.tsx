import { useState } from "react";
import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Menu,
  NumberInput,
  SegmentedControl,
  Select,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconChevronDown,
  IconDots,
  IconKey,
  IconLink,
  IconLock,
  IconLockOpen,
  IconLogout,
  IconPencil,
  IconSearch,
  IconStack2,
  IconTrash,
  IconUserPlus,
} from "@tabler/icons-react";
import {
  AdminError,
  createResetLink,
  deleteUser,
  fetchInvites,
  fetchUsers,
  formatAgo,
  formatDate,
  formatUntil,
  revokeInvite,
  setUserDisabled,
  signOutUser,
  updateUser,
  type AdminInvite,
  type AdminUser,
} from "../../utils/admin";
import { createInviteLink, USERNAME_RE } from "../../utils/auth";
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
  Pane,
  useAdmin,
  useLoad,
} from "./shared";
import { Modal } from "../Dialog/Dialog";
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

export type AccountFilter = "all" | "online" | "disabled";

/** Accounts matching a search (username) and a filter */
export function filterAccounts(
  users: AdminUser[],
  query: string,
  filter: AccountFilter,
): AdminUser[] {
  const q = query.trim().toLowerCase();
  return users.filter(
    (u) =>
      (!q || u.username.toLowerCase().includes(q)) &&
      (filter === "all" || (filter === "online" ? u.online : u.disabled)),
  );
}

const pastInviteStatus = (invite: AdminInvite) =>
  invite.usedAt !== null
    ? `Used by ${invite.usedBy ?? "a deleted account"}`
    : "Expired";

const EXPIRY_OPTIONS = [
  { value: "1", label: "1 day" },
  { value: "3", label: "3 days" },
  { value: "7", label: "7 days" },
  { value: "14", label: "14 days" },
  { value: "30", label: "30 days" },
];

type Confirm =
  | { kind: "delete" | "disable" | "signout"; user: AdminUser }
  | { kind: "revoke"; invite: AdminInvite };

/** Accounts (a table with search, rename, room limit, sign out, reset links, disable, delete) beside the invites */
export const PeopleTab = () => {
  const { authRequired } = useAuth();
  const { overview, refresh } = useAdmin();
  const users = useLoad(fetchUsers, "", { live: true });
  const invites = useLoad(fetchInvites, "", { live: true });
  const [link, setLink] = useState<{
    url: string;
    title: string;
    description: string;
  } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [renaming, setRenaming] = useState<AdminUser | null>(null);
  const [limiting, setLimiting] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AccountFilter>("all");
  const now = Date.now();
  const defaultLimit = overview?.roomLimit ?? null;

  const changed = () => {
    void users.reload();
    refresh();
  };

  const showLink = async (url: string, title: string, description: string) => {
    await copyText(url, "Link");
    setLink({ url, title, description });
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
      changed();
    } catch {
      failed(user.disabled ? "enable the account" : "disable the account");
    }
  };

  const signOut = async (user: AdminUser) => {
    try {
      await signOutUser(user.id);
      toast(`${user.username} was logged out on every device`, {
        tone: "success",
        id: "admin-user",
      });
      setConfirm(null);
      changed();
    } catch {
      failed("log them out");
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
      changed();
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
      } else if (confirm.kind === "signout") {
        await signOut(confirm.user);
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
  const shown = users.data
    ? sortAccounts(filterAccounts(users.data, query, filter))
    : [];

  const menu = (user: AdminUser) => (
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
          leftSection={<IconPencil size={16} />}
          onClick={() => setRenaming(user)}
        >
          Rename
        </Menu.Item>
        <Menu.Item
          leftSection={<IconStack2 size={16} />}
          onClick={() => setLimiting(user)}
        >
          Room limit
        </Menu.Item>
        <Menu.Item
          leftSection={<IconKey size={16} />}
          onClick={() => reset(user)}
        >
          Password reset link
        </Menu.Item>
        <Menu.Item
          leftSection={<IconLogout size={16} />}
          onClick={() => setConfirm({ kind: "signout", user })}
        >
          Log out everywhere
        </Menu.Item>
        <Menu.Item
          leftSection={
            user.disabled ? <IconLockOpen size={16} /> : <IconLock size={16} />
          }
          onClick={() =>
            user.disabled ? toggle(user) : setConfirm({ kind: "disable", user })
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
  );

  return (
    <div className={styles.split} data-layout="people">
      <Pane
        title="Accounts"
        count={users.data?.length}
        actions={
          <>
            <SegmentedControl
              size="xs"
              value={filter}
              onChange={(v) => setFilter(v as AccountFilter)}
              data={[
                { value: "all", label: "All" },
                { value: "online", label: "Online" },
                { value: "disabled", label: "Disabled" },
              ]}
              aria-label="Show"
            />
            <TextInput
              size="xs"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder="Find someone  /"
              aria-label="Find someone"
              leftSection={<IconSearch size={14} />}
              className={styles.search}
              data-admin-search
            />
          </>
        }
      >
        {!authRequired && (
          <p className={styles.note}>
            Accounts are off: without ADMIN_PASSWORD everyone who can reach the
            server is the platform owner.
          </p>
        )}
        {!users.data ? (
          <LoadState error={users.error} onRetry={users.reload} />
        ) : shown.length === 0 ? (
          <Empty>Nobody matches.</Empty>
        ) : (
          <div className={styles.table} role="table" aria-label="Accounts">
            <div className={`${styles.tr} ${styles.th}`} role="row">
              <span role="columnheader">Account</span>
              <span role="columnheader">Last seen</span>
              <span role="columnheader">Joined</span>
              <span role="columnheader">Rooms</span>
              <span role="columnheader" aria-label="Actions" />
            </div>
            {shown.map((user) => {
              const limit = user.platformOwner ? null : user.roomLimit;
              return (
                <div
                  key={user.id}
                  role="row"
                  className={`${styles.tr} ${styles.accountRow}`}
                  data-disabled={user.disabled || undefined}
                >
                  <span role="cell" className={styles.who}>
                    <UserAvatar
                      id={user.id}
                      name={user.username}
                      size={32}
                      presence={user.online}
                      className={styles.rowAvatar}
                    />
                    <span className={styles.name}>
                      <span className={styles.ellipsis}>{user.username}</span>
                      {user.platformOwner && (
                        <Badge size="xs" variant="light">
                          Owner
                        </Badge>
                      )}
                      {user.disabled && (
                        <Badge
                          size="xs"
                          variant="light"
                          color="var(--wp-danger)"
                        >
                          Disabled
                        </Badge>
                      )}
                    </span>
                  </span>
                  <span role="cell" className={styles.td}>
                    {user.online ? (
                      <span className={styles.online}>Online now</span>
                    ) : user.lastSeen ? (
                      formatAgo(user.lastSeen, now)
                    ) : (
                      <span className={styles.muted}>Not seen yet</span>
                    )}
                  </span>
                  <span role="cell" className={styles.td}>
                    {formatDate(user.createdAt, now)}
                  </span>
                  <span
                    role="cell"
                    className={styles.td}
                    title={
                      user.maxRooms !== null
                        ? "Their own room limit"
                        : "Rooms they host"
                    }
                    data-full={
                      (limit !== null && user.roomsHosted >= limit) || undefined
                    }
                  >
                    {roomsHosted(user, limit)}
                    {user.maxRooms !== null && !user.platformOwner && (
                      <Badge size="xs" variant="outline" ml={6}>
                        Own limit
                      </Badge>
                    )}
                  </span>
                  <span role="cell" className={styles.rowMenu}>
                    {!user.platformOwner && menu(user)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Pane>

      <Pane title="Invites" count={authRequired ? open.length : undefined}>
        {!authRequired ? (
          <p className={styles.note}>
            Invites need accounts. Set ADMIN_PASSWORD to turn them on.
          </p>
        ) : (
          <>
            <InviteForm
              onMade={async (url, days) => {
                await showLink(
                  url,
                  "Invite link",
                  `Anyone with this link can create one account. It works once and expires in ${days === 1 ? "1 day" : `${days} days`}. You won't see it again after closing this, so send it now.`,
                );
                void invites.reload();
                refresh();
              }}
            />
            {!invites.data ? (
              <LoadState error={invites.error} onRetry={invites.reload} />
            ) : (
              <>
                <h3 className={styles.subhead}>Waiting to be used</h3>
                {open.length ? (
                  <ul className={styles.list}>
                    {open.map((inv) => (
                      <li key={inv.id} className={styles.row}>
                        <span className={styles.rowIcon} aria-hidden="true">
                          <IconLink size={16} />
                        </span>
                        <div className={styles.rowMain}>
                          <div className={styles.name}>
                            {inv.note ? `For ${inv.note}` : "Invite link"}
                          </div>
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
                ) : (
                  <Empty>No open invites.</Empty>
                )}
                <p className={styles.hint}>
                  Invite links are only shown once, when you make them. Lost
                  one? Revoke it and make a new one.
                </p>
                {past.length > 0 && (
                  <>
                    <Button
                      variant="subtle"
                      color="gray"
                      size="compact-sm"
                      mt="sm"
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
                                {inv.note ? `For ${inv.note} · ` : ""}Made{" "}
                                {formatDate(inv.createdAt, now)}
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
      </Pane>

      <LinkModal
        link={link?.url ?? null}
        title={link?.title ?? ""}
        description={link?.description ?? ""}
        onClose={() => setLink(null)}
      />
      <RenameModal
        user={renaming}
        onClose={() => setRenaming(null)}
        onDone={() => {
          setRenaming(null);
          changed();
        }}
      />
      <RoomLimitModal
        user={limiting}
        defaultLimit={defaultLimit}
        onClose={() => setLimiting(null)}
        onDone={() => {
          setLimiting(null);
          changed();
        }}
      />
      <ConfirmModal
        opened={confirm !== null}
        title={
          confirm?.kind === "revoke"
            ? "Revoke this invite?"
            : confirm?.kind === "disable"
              ? `Disable ${confirm.user.username}?`
              : confirm?.kind === "signout"
                ? `Log ${confirm.user.username} out everywhere?`
                : `Delete ${confirm?.user.username ?? ""}?`
        }
        confirmLabel={
          confirm?.kind === "revoke"
            ? "Revoke invite"
            : confirm?.kind === "disable"
              ? "Disable"
              : confirm?.kind === "signout"
                ? "Log out"
                : "Delete account"
        }
        danger={confirm?.kind !== "signout"}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={onConfirm}
      >
        {confirm?.kind === "revoke"
          ? "The link stops working right away. Anyone who has it won't be able to make an account."
          : confirm?.kind === "disable"
            ? "They're logged out right away and can't log in until you enable them again. Their rooms stay as they are."
            : confirm?.kind === "signout"
              ? "Every device they're logged in on is logged out, and they leave the rooms they're in. They can log in again with their password."
              : "They're logged out right away and can't log in again. Their rooms move to you; their usage stays in the reports. This can't be undone."}
      </ConfirmModal>
    </div>
  );
};

/** Who the invite is for and how long it lasts, then make it */
const InviteForm = ({
  onMade,
}: {
  onMade: (url: string, days: number) => Promise<void>;
}) => {
  const [note, setNote] = useState("");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const made = await createInviteLink(window.location.origin, {
        ...(note.trim() ? { note: note.trim() } : {}),
        expiresInDays: Number(days),
      });
      setNote("");
      await onMade(made.url, Number(days));
    } catch {
      failed("create an invite");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className={styles.inviteForm} onSubmit={submit}>
      <TextInput
        size="sm"
        label="Who's it for?"
        placeholder="Optional, e.g. Sam"
        value={note}
        maxLength={60}
        onChange={(e) => setNote(e.currentTarget.value)}
      />
      <Select
        size="sm"
        label="Expires after"
        data={EXPIRY_OPTIONS}
        value={days}
        onChange={(v) => v && setDays(v)}
        allowDeselect={false}
        comboboxProps={{ zIndex: 400 }}
        className={styles.expiry}
      />
      <Button
        type="submit"
        leftSection={<IconUserPlus size={16} />}
        loading={busy}
      >
        Invite someone
      </Button>
    </form>
  );
};

/** A new username for an account (the platform owner's comes from ADMIN_USERNAME) */
export const RenameModal = ({
  user,
  onClose,
  onDone,
}: {
  user: AdminUser | null;
  onClose: () => void;
  onDone: () => void;
}) => {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forUser, setForUser] = useState<string | null>(null);
  if (user && forUser !== user.id) {
    setForUser(user.id);
    setName(user.username);
    setError(null);
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      return;
    }
    const next = name.trim();
    if (!USERNAME_RE.test(next)) {
      setError("3–32 letters, digits, _ . or -");
      return;
    }
    setBusy(true);
    try {
      await updateUser(user.id, { username: next });
      toast(`${user.username} is now ${next}`, {
        tone: "success",
        id: "admin-user",
      });
      setForUser(null);
      onDone();
    } catch (err) {
      if (err instanceof AdminError && err.code === "username_taken") {
        setError("Someone already has that name.");
      } else {
        failed("rename the account");
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      opened={user !== null}
      onClose={() => {
        setForUser(null);
        onClose();
      }}
      title={`Rename ${user?.username ?? ""}`}
      centered
      radius="xl"
      size={400}
      zIndex={500}
    >
      <form onSubmit={submit}>
        <TextInput
          label="Username"
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value);
            setError(null);
          }}
          error={error}
          data-autofocus
        />
        <Text size="xs" c="var(--wp-text-3)" mt={6}>
          They log in with the new name from now on. Nothing else changes.
        </Text>
        <Group justify="flex-end" mt="lg" gap="sm">
          <Button variant="default" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Rename
          </Button>
        </Group>
      </form>
    </Modal>
  );
};

type LimitChoice = "default" | "none" | "custom";

/** The account's own room limit: the server's default, none, or a number */
export const RoomLimitModal = ({
  user,
  defaultLimit,
  onClose,
  onDone,
}: {
  user: AdminUser | null;
  defaultLimit: number | null;
  onClose: () => void;
  onDone: () => void;
}) => {
  const [choice, setChoice] = useState<LimitChoice>("default");
  const [value, setValue] = useState<number>(defaultLimit ?? 3);
  const [busy, setBusy] = useState(false);
  const [forUser, setForUser] = useState<string | null>(null);
  if (user && forUser !== user.id) {
    setForUser(user.id);
    setChoice(
      user.maxRooms === null
        ? "default"
        : user.maxRooms === 0
          ? "none"
          : "custom",
    );
    setValue(user.maxRooms || defaultLimit || 3);
  }
  const submit = async () => {
    if (!user) {
      return;
    }
    setBusy(true);
    try {
      const maxRooms =
        choice === "default" ? null : choice === "none" ? 0 : value;
      await updateUser(user.id, { maxRooms });
      toast(`Room limit for ${user.username} saved`, {
        tone: "success",
        id: "admin-user",
      });
      setForUser(null);
      onDone();
    } catch {
      failed("change the room limit");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      opened={user !== null}
      onClose={() => {
        setForUser(null);
        onClose();
      }}
      title={`Room limit for ${user?.username ?? ""}`}
      centered
      radius="xl"
      size={420}
      zIndex={500}
    >
      <SegmentedControl
        fullWidth
        value={choice}
        onChange={(v) => setChoice(v as LimitChoice)}
        data={[
          {
            value: "default",
            label: `Default (${defaultLimit ?? "none"})`,
          },
          { value: "none", label: "No limit" },
          { value: "custom", label: "Custom" },
        ]}
        aria-label="Room limit"
      />
      {choice === "custom" && (
        <NumberInput
          mt="md"
          label="Rooms they can host"
          min={1}
          max={1000}
          clampBehavior="strict"
          allowDecimal={false}
          value={value}
          onChange={(v) => setValue(Math.max(1, Number(v) || 1))}
        />
      )}
      <Text size="xs" c="var(--wp-text-3)" mt="sm">
        {user ? `They host ${user.roomsHosted} now. ` : ""}A lower limit keeps
        their rooms; they just can't start new ones until they're under it.
      </Text>
      <Group justify="flex-end" mt="lg" gap="sm">
        <Button variant="default" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={submit} loading={busy}>
          Save
        </Button>
      </Group>
    </Modal>
  );
};

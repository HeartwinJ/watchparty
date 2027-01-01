import { useState } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Menu,
  NumberInput,
  Select,
  Switch,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCrown,
  IconDots,
  IconEye,
  IconEyeOff,
  IconHeadphones,
  IconPin,
  IconPinFilled,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconSearch,
  IconTrash,
  IconUserMinus,
} from "@tabler/icons-react";
import {
  AdminError,
  deleteRoom,
  deleteRooms,
  fetchRooms,
  fetchUsers,
  formatAgo,
  formatClock,
  formatUntil,
  kickFromRoom,
  pinRoom,
  setRoomPassword,
  transferHost,
  type AdminRoom,
  type AdminRoomMember,
} from "../../utils/admin";
import { roomDisplayName } from "../../utils/rooms";
import { navigate } from "../../router";
import { useAuth } from "../AuthGate/AuthGate";
import { UserAvatar } from "../Avatar/Avatar";
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { toast } from "../App/ui/toast";
import {
  ConfirmModal,
  Empty,
  failed,
  LoadState,
  Pane,
  plural,
  useAdmin,
  useLoad,
} from "./shared";
import { Modal } from "../Dialog/Dialog";
import styles from "./Admin.module.css";

const DAY = 24 * 60 * 60 * 1000;
/** Rooms deleted for inactivity within this long count as "expiring soon" */
export const EXPIRING_SOON_MS = 7 * DAY;

export const roomName = (room: AdminRoom) =>
  roomDisplayName(room.roomId, room.title);

const roomPath = (room: AdminRoom, visible = false) =>
  "/watch/" + encodeURIComponent(room.roomId) + (visible ? "?visible=1" : "");

export type RoomFilter = "all" | "expiring" | "pinned";

/** Rooms matching a search (title, room id or host) and a filter */
export function filterRooms(
  rooms: AdminRoom[],
  query: string,
  filter: RoomFilter = "all",
  now = Date.now(),
): AdminRoom[] {
  const q = query.trim().toLowerCase();
  return rooms.filter(
    (r) =>
      (!q ||
        [roomName(r), r.roomId, r.hostUsername ?? ""].some((s) =>
          s.toLowerCase().includes(q),
        )) &&
      (filter === "all" ||
        (filter === "pinned"
          ? r.pinned
          : r.expiresAt !== null && r.expiresAt - now < EXPIRING_SOON_MS)),
  );
}

/** Rooms an idle cleanup would delete: nobody in them, not pinned, last active more than `days` ago */
export function idleRooms(
  rooms: AdminRoom[],
  days: number,
  now = Date.now(),
): AdminRoom[] {
  const cutoff = now - days * DAY;
  return rooms.filter(
    (r) => r.peopleNow === 0 && !r.pinned && r.lastUpdateTime < cutoff,
  );
}

/** "Deleted in 5 days" / "Kept forever" / null (no sweep) */
export function expiryLabel(room: AdminRoom, now = Date.now()): string | null {
  if (room.pinned) {
    return "Kept forever";
  }
  if (room.expiresAt === null) {
    return null;
  }
  return room.expiresAt <= now
    ? "Deleted at the next sweep"
    : `Deleted ${formatUntil(room.expiresAt, now)}`;
}

type Confirm =
  | { kind: "kick"; room: AdminRoom; member: AdminRoomMember }
  | { kind: "bulk"; rooms: AdminRoom[] };

/** Rooms: the live ones as cards (who's there, the call, the password, what's playing), every room in a table */
export const RoomsTab = () => {
  const rooms = useLoad(fetchRooms, "", { live: true });
  const { overview, refresh } = useAdmin();
  const { user } = useAuth();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RoomFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toDelete, setToDelete] = useState<AdminRoom | null>(null);
  const [transferring, setTransferring] = useState<AdminRoom | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  // Ghost spectate applies in rooms someone else hosts
  const ghostIn = (room: AdminRoom) =>
    Boolean(overview?.ghostSpectate) && room.hostUserId !== user?.id;

  const changed = () => {
    void rooms.reload();
    refresh();
  };

  const remove = async () => {
    if (!toDelete) {
      return;
    }
    setBusy(true);
    try {
      await deleteRoom(toDelete.roomId);
      toast(`${roomName(toDelete)} deleted`, {
        tone: "success",
        id: "admin-room",
      });
      setToDelete(null);
      changed();
    } catch {
      failed("delete the room");
    } finally {
      setBusy(false);
    }
  };

  const bulkDelete = async (list: AdminRoom[]) => {
    setBusy(true);
    try {
      const { deleted, failed: notDeleted } = await deleteRooms(
        list.map((r) => r.roomId),
      );
      toast(
        notDeleted
          ? `${plural(deleted, "room")} deleted, ${notDeleted} couldn't be`
          : `${plural(deleted, "room")} deleted`,
        { tone: notDeleted ? "danger" : "success", id: "admin-room" },
      );
      setSelected(new Set());
      setConfirm(null);
      setCleaning(false);
      changed();
    } catch {
      failed("delete the rooms");
    } finally {
      setBusy(false);
    }
  };

  const kick = async (room: AdminRoom, member: AdminRoomMember) => {
    setBusy(true);
    try {
      await kickFromRoom(room.roomId, member.clientId);
      toast(`${member.name || "They"} left ${roomName(room)}`, {
        tone: "success",
        id: "admin-room",
      });
      setConfirm(null);
      changed();
    } catch {
      failed("remove them");
    } finally {
      setBusy(false);
    }
  };

  const togglePassword = async (room: AdminRoom, enabled: boolean) => {
    try {
      await setRoomPassword(room.roomId, enabled);
      toast(
        enabled
          ? `Password on for ${roomName(room)}. Guests without an account need it again.`
          : `Password off for ${roomName(room)}`,
        { tone: "success", id: "admin-room" },
      );
      changed();
    } catch {
      failed(enabled ? "turn the password on" : "turn the password off");
    }
  };

  const togglePin = async (room: AdminRoom) => {
    try {
      await pinRoom(room.roomId, !room.pinned);
      toast(
        room.pinned
          ? `${roomName(room)} can be deleted for inactivity again`
          : `${roomName(room)} is kept forever`,
        { tone: "success", id: "admin-room" },
      );
      changed();
    } catch {
      failed(room.pinned ? "unpin the room" : "pin the room");
    }
  };

  const menu = (room: AdminRoom) => (
    <Menu position="bottom-end" zIndex={400}>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={`Manage ${roomName(room)}`}
        >
          <IconDots size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {ghostIn(room) && (
          <Menu.Item
            leftSection={<IconEye size={16} />}
            onClick={() => navigate(roomPath(room, true))}
          >
            Join visibly
          </Menu.Item>
        )}
        <Menu.Item
          leftSection={<IconCrown size={16} />}
          onClick={() => setTransferring(room)}
        >
          Transfer host
        </Menu.Item>
        <Menu.Item
          leftSection={
            room.pinned ? <IconPinFilled size={16} /> : <IconPin size={16} />
          }
          onClick={() => togglePin(room)}
        >
          {room.pinned ? "Unpin" : "Pin (keep forever)"}
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          color="var(--wp-danger)"
          leftSection={<IconTrash size={16} />}
          onClick={() => setToDelete(room)}
        >
          Delete room
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );

  const openButton = (room: AdminRoom, primary: boolean) =>
    ghostIn(room) ? (
      <Button
        size="compact-sm"
        variant={primary ? "light" : "default"}
        leftSection={<IconEyeOff size={14} />}
        onClick={() => navigate(roomPath(room))}
        title="Inspect the room without anyone seeing you"
      >
        Inspect
      </Button>
    ) : (
      <Button
        size="compact-sm"
        variant={primary ? "light" : "default"}
        onClick={() => navigate(roomPath(room))}
      >
        Open
      </Button>
    );

  const host = (room: AdminRoom) =>
    room.hostUsername ? `Hosted by ${room.hostUsername}` : "No host";

  const data = rooms.data ?? [];
  const live = data.filter((r) => r.peopleNow > 0);
  const all = filterRooms(data, query, filter, now);
  const chosen = data.filter((r) => selected.has(r.roomId));
  const allChosen = all.length > 0 && all.every((r) => selected.has(r.roomId));
  const toggleOne = (roomId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(roomId)) {
        next.delete(roomId);
      } else {
        next.add(roomId);
      }
      return next;
    });

  return (
    <div className={styles.split} data-layout="rooms">
      <Pane
        title={
          <>
            <span className={styles.liveDot} aria-hidden="true" />
            Live now
          </>
        }
        label="Live now"
        count={rooms.data ? live.length : undefined}
      >
        {!rooms.data ? (
          <LoadState error={rooms.error} onRetry={rooms.reload} />
        ) : live.length === 0 ? (
          <Empty>Nobody is in a room right now.</Empty>
        ) : (
          <div className={styles.liveGrid}>
            {live.map((room) => (
              <article
                key={room.roomId}
                className={styles.liveCard}
                aria-label={roomName(room)}
              >
                <div className={styles.liveHead}>
                  <div className={styles.rowMain}>
                    <div className={styles.name}>
                      <span className={styles.ellipsis}>{roomName(room)}</span>
                    </div>
                    <div className={styles.meta}>{host(room)}</div>
                  </div>
                  {menu(room)}
                </div>
                <NowPlaying room={room} />
                <div className={styles.liveBadges}>
                  {room.passwordEnabled !== null && (
                    <Switch
                      size="xs"
                      checked={room.passwordEnabled}
                      onChange={(e) =>
                        togglePassword(room, e.currentTarget.checked)
                      }
                      label="Room password"
                      aria-label={`Room password for ${roomName(room)}`}
                    />
                  )}
                  {room.inCall > 0 && (
                    <Badge
                      size="sm"
                      variant="light"
                      leftSection={<IconHeadphones size={12} />}
                    >
                      {room.inCall} in the call
                    </Badge>
                  )}
                </div>
                <ul className={styles.members} aria-label="People in the room">
                  {(room.members.length
                    ? room.members
                    : room.people.map((p): AdminRoomMember => ({
                        clientId: "",
                        name: p,
                        account: false,
                        host: false,
                      }))
                  ).map((m, i) => (
                    <li key={m.clientId || i} className={styles.member}>
                      <UserAvatar
                        id={`${room.roomId}:${m.clientId || i}`}
                        name={m.name || "Someone"}
                        size={24}
                      />
                      <span className={styles.ellipsis}>
                        {m.name || "Someone"}
                      </span>
                      {m.host ? (
                        <Badge size="xs" variant="light">
                          Host
                        </Badge>
                      ) : !m.account ? (
                        <Badge size="xs" variant="outline" color="gray">
                          Guest
                        </Badge>
                      ) : null}
                      {m.clientId && (
                        <Tooltip label="Remove from the room" zIndex={400}>
                          <ActionIcon
                            size="sm"
                            variant="subtle"
                            color="gray"
                            className={styles.memberAction}
                            aria-label={`Remove ${m.name || "them"} from ${roomName(room)}`}
                            onClick={() =>
                              setConfirm({ kind: "kick", room, member: m })
                            }
                          >
                            <IconUserMinus size={14} />
                          </ActionIcon>
                        </Tooltip>
                      )}
                    </li>
                  ))}
                </ul>
                <div className={styles.liveFoot}>{openButton(room, true)}</div>
              </article>
            ))}
          </div>
        )}
      </Pane>

      <Pane
        title="All rooms"
        count={rooms.data?.length}
        actions={
          <>
            <Select
              size="xs"
              value={filter}
              onChange={(v) => v && setFilter(v as RoomFilter)}
              allowDeselect={false}
              data={[
                { value: "all", label: "All rooms" },
                { value: "expiring", label: "Expiring soon" },
                { value: "pinned", label: "Pinned" },
              ]}
              aria-label="Show"
              comboboxProps={{ zIndex: 400 }}
              className={styles.filterSelect}
            />
            <TextInput
              size="xs"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder="Find a room  /"
              aria-label="Find a room"
              leftSection={<IconSearch size={14} />}
              className={styles.search}
              data-admin-search
            />
            <Button
              size="xs"
              variant="default"
              onClick={() => setCleaning(true)}
              disabled={!rooms.data?.length}
            >
              Clean up…
            </Button>
          </>
        }
      >
        {!rooms.data ? (
          <LoadState error={rooms.error} onRetry={rooms.reload} />
        ) : rooms.data.length === 0 ? (
          <Empty>No rooms yet.</Empty>
        ) : all.length === 0 ? (
          <Empty>
            {query.trim()
              ? `No rooms match “${query.trim()}”.`
              : "No rooms here."}
          </Empty>
        ) : (
          <>
            {chosen.length > 0 && (
              <div className={styles.bulkBar} role="status">
                <span>{plural(chosen.length, "room")} selected</span>
                <Button
                  size="compact-sm"
                  variant="subtle"
                  color="gray"
                  onClick={() => setSelected(new Set())}
                >
                  Clear
                </Button>
                <Button
                  size="compact-sm"
                  color="var(--wp-danger)"
                  c="var(--wp-bg)"
                  leftSection={<IconTrash size={14} />}
                  onClick={() => setConfirm({ kind: "bulk", rooms: chosen })}
                >
                  Delete
                </Button>
              </div>
            )}
            <div className={styles.table} role="table" aria-label="All rooms">
              <div
                className={`${styles.tr} ${styles.th} ${styles.roomRow}`}
                role="row"
              >
                <span role="columnheader">
                  <Checkbox
                    size="xs"
                    checked={allChosen}
                    indeterminate={!allChosen && chosen.length > 0}
                    onChange={() =>
                      setSelected(
                        allChosen
                          ? new Set()
                          : new Set(all.map((r) => r.roomId)),
                      )
                    }
                    aria-label="Select all shown rooms"
                  />
                </span>
                <span role="columnheader">Room</span>
                <span role="columnheader">Last active</span>
                <span role="columnheader">Cleanup</span>
                <span role="columnheader">Videos</span>
                <span role="columnheader" aria-label="Actions" />
              </div>
              {all.map((room) => {
                const expiry = expiryLabel(room, now);
                const soon =
                  !room.pinned &&
                  room.expiresAt !== null &&
                  room.expiresAt - now < EXPIRING_SOON_MS;
                return (
                  <div
                    key={room.roomId}
                    role="row"
                    className={`${styles.tr} ${styles.roomRow}`}
                    data-selected={selected.has(room.roomId) || undefined}
                  >
                    <span role="cell">
                      <Checkbox
                        size="xs"
                        checked={selected.has(room.roomId)}
                        onChange={() => toggleOne(room.roomId)}
                        aria-label={`Select ${roomName(room)}`}
                      />
                    </span>
                    <span role="cell" className={styles.rowMain}>
                      <span className={styles.name}>
                        {room.peopleNow > 0 && (
                          <span
                            className={styles.liveDot}
                            title="People are in it"
                          />
                        )}
                        <span className={styles.ellipsis}>
                          {roomName(room)}
                        </span>
                        {room.pinned && (
                          <IconPinFilled
                            size={12}
                            className={styles.pinIcon}
                            aria-label="Pinned"
                          />
                        )}
                      </span>
                      <span className={styles.meta}>{host(room)}</span>
                    </span>
                    <span role="cell" className={styles.td}>
                      {room.peopleNow > 0
                        ? plural(room.peopleNow, "person", "people") + " now"
                        : formatAgo(room.lastUpdateTime, now)}
                    </span>
                    <span
                      role="cell"
                      className={styles.td}
                      data-warn={soon || undefined}
                    >
                      {expiry ?? <span className={styles.muted}>Never</span>}
                    </span>
                    <span role="cell" className={styles.td}>
                      {room.videosPlayed}
                      <span className={styles.phoneOnly}>
                        {room.videosPlayed === 1 ? " video" : " videos"} played
                      </span>
                    </span>
                    <span role="cell" className={styles.rowActions}>
                      {openButton(room, false)}
                      {menu(room)}
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </Pane>

      <DeleteRoomModal
        opened={toDelete !== null}
        roomName={toDelete ? roomName(toDelete) : ""}
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={remove}
      />
      <TransferHostModal
        room={transferring}
        onClose={() => setTransferring(null)}
        onDone={() => {
          setTransferring(null);
          changed();
        }}
      />
      <CleanupModal
        opened={cleaning}
        rooms={data}
        defaultDays={
          overview?.maxIdleDays ? Math.min(30, overview.maxIdleDays) : 30
        }
        busy={busy}
        onCancel={() => setCleaning(false)}
        onConfirm={(list) => bulkDelete(list)}
      />
      <ConfirmModal
        opened={confirm !== null}
        title={
          confirm?.kind === "kick"
            ? `Remove ${confirm.member.name || "them"}?`
            : `Delete ${plural(confirm?.rooms.length ?? 0, "room")}?`
        }
        confirmLabel={confirm?.kind === "kick" ? "Remove" : "Delete rooms"}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          confirm?.kind === "kick"
            ? kick(confirm.room, confirm.member)
            : confirm && bulkDelete(confirm.rooms)
        }
      >
        {confirm?.kind === "kick"
          ? confirm.member.account
            ? `They're sent out of ${roomName(confirm.room)} and can't come back until its password changes or is turned on.`
            : `They're sent out of ${roomName(confirm.room)} and can't come back from this browser until its password changes or is turned on.`
          : confirm?.kind === "bulk"
            ? `Everyone in them is sent out and their links stop working. Their usage stays in the reports.${
                confirm.rooms.some((r) => r.peopleNow > 0)
                  ? ` ${plural(confirm.rooms.filter((r) => r.peopleNow > 0).length, "has", "have")} people in ${confirm.rooms.filter((r) => r.peopleNow > 0).length === 1 ? "it" : "them"} right now.`
                  : ""
              }`
            : null}
      </ConfirmModal>
    </div>
  );
};

/** What's playing, with how far along it is */
const NowPlaying = ({ room }: { room: AdminRoom }) => {
  if (!room.nowPlaying) {
    return (
      <div className={styles.nowPlaying}>
        <span className={styles.muted}>Nothing playing</span>
      </div>
    );
  }
  const pct =
    room.position !== null && room.duration
      ? Math.min(100, (room.position / room.duration) * 100)
      : null;
  return (
    <div className={styles.nowPlaying}>
      <div className={styles.nowLine}>
        {room.playing ? (
          <IconPlayerPlayFilled size={14} aria-label="Playing" />
        ) : (
          <IconPlayerPauseFilled size={14} aria-label="Paused" />
        )}
        <span className={styles.ellipsis}>
          {room.nowPlaying.title}
          {room.nowPlaying.episode && (
            <span className={styles.muted}> · {room.nowPlaying.episode}</span>
          )}
        </span>
        {room.position !== null && (
          <span className={styles.clock}>
            {formatClock(room.position)}
            {room.duration ? ` / ${formatClock(room.duration)}` : ""}
          </span>
        )}
      </div>
      {pct !== null && (
        <div className={styles.meter} aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
};

/** Deletes every room nobody has been in for N days (pinned rooms and rooms with people stay) */
export const CleanupModal = ({
  opened,
  rooms,
  defaultDays,
  busy,
  onCancel,
  onConfirm,
}: {
  opened: boolean;
  rooms: AdminRoom[];
  defaultDays: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (rooms: AdminRoom[]) => void;
}) => {
  const [days, setDays] = useState<number>(defaultDays);
  const list = idleRooms(rooms, days);
  return (
    <Modal
      opened={opened}
      onClose={onCancel}
      title="Clean up idle rooms"
      centered
      radius="xl"
      size={460}
      zIndex={500}
    >
      <NumberInput
        label="Nobody has been in them for (days)"
        min={1}
        max={3650}
        allowDecimal={false}
        clampBehavior="strict"
        value={days}
        onChange={(v) => setDays(Math.max(1, Number(v) || 1))}
      />
      <Text size="sm" c="var(--wp-text-2)" mt="md">
        {list.length
          ? `${plural(list.length, "room")} would be deleted. Pinned rooms and rooms with people in them stay.`
          : "No rooms have been idle that long."}
      </Text>
      {list.length > 0 && (
        <ul className={styles.cleanupList}>
          {list.slice(0, 8).map((r) => (
            <li key={r.roomId}>
              <span className={styles.ellipsis}>{roomName(r)}</span>
              <span className={styles.muted}>
                {formatAgo(r.lastUpdateTime)}
              </span>
            </li>
          ))}
          {list.length > 8 && (
            <li className={styles.muted}>and {list.length - 8} more</li>
          )}
        </ul>
      )}
      <Group justify="flex-end" mt="lg" gap="sm">
        <Button variant="default" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          color="var(--wp-danger)"
          c="var(--wp-bg)"
          disabled={list.length === 0}
          loading={busy}
          onClick={() => onConfirm(list)}
        >
          Delete {plural(list.length, "room")}
        </Button>
      </Group>
    </Modal>
  );
};

/** Picks the new host. A member at the room limit needs a second, explicit "Transfer anyway". */
export const TransferHostModal = ({
  room,
  onClose,
  onDone,
}: {
  room: AdminRoom | null;
  onClose: () => void;
  onDone: () => void;
}) => {
  const users = useLoad(fetchUsers, room?.roomId ?? "");
  const [userId, setUserId] = useState<string | null>(null);
  const [overLimit, setOverLimit] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setUserId(null);
    setOverLimit(null);
    onClose();
  };
  const options = (users.data ?? [])
    .filter((u) => !u.disabled && u.id !== room?.hostUserId)
    .map((u) => ({
      value: u.id,
      label: `${u.username} · ${u.roomsHosted} ${u.roomsHosted === 1 ? "room" : "rooms"}`,
    }));
  const chosen = users.data?.find((u) => u.id === userId);

  const submit = async (force: boolean) => {
    if (!room || !userId) {
      return;
    }
    setBusy(true);
    try {
      await transferHost(room.roomId, userId, force);
      toast(
        `${chosen?.username ?? "They"} now host${chosen ? "s" : ""} ${roomName(room)}`,
        { tone: "success", id: "admin-room" },
      );
      setUserId(null);
      setOverLimit(null);
      onDone();
    } catch (e) {
      if (e instanceof AdminError && e.code === "room_limit") {
        setOverLimit(Number(e.body.limit) || 0);
      } else {
        toast("Couldn't transfer the host. Try again.", {
          tone: "danger",
          id: "admin-error",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      opened={room !== null}
      onClose={close}
      title={`New host for ${room ? roomName(room) : ""}`}
      centered
      radius="xl"
      size={420}
      zIndex={500}
    >
      <Select
        label="Account"
        placeholder={users.data ? "Pick an account" : "Loading…"}
        data={options}
        value={userId}
        onChange={(v) => {
          setUserId(v);
          setOverLimit(null);
        }}
        comboboxProps={{ zIndex: 510 }}
        searchable
        nothingFoundMessage="No one else can host"
      />
      {overLimit !== null && (
        <Alert
          mt="md"
          color="var(--wp-warning)"
          icon={<IconAlertTriangle size={18} />}
        >
          {chosen?.username ?? "They"} already host
          {chosen ? "s" : ""} {overLimit} rooms, the most a member can. You can
          go over the limit for them.
        </Alert>
      )}
      <Group justify="flex-end" mt="lg" gap="sm">
        <Button variant="default" onClick={close} disabled={busy}>
          Cancel
        </Button>
        {overLimit !== null ? (
          <Button onClick={() => submit(true)} loading={busy}>
            Transfer anyway
          </Button>
        ) : (
          <Button
            onClick={() => submit(false)}
            loading={busy}
            disabled={!userId}
          >
            Transfer
          </Button>
        )}
      </Group>
    </Modal>
  );
};

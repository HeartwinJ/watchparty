import { useState } from "react";
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  Modal,
  Select,
  TextInput,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCrown,
  IconDots,
  IconEye,
  IconEyeOff,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import {
  AdminError,
  deleteRoom,
  fetchRooms,
  fetchUsers,
  formatAgo,
  transferHost,
  type AdminRoom,
} from "../../utils/admin";
import { roomDisplayName } from "../../utils/rooms";
import { navigate } from "../../router";
import { useAuth } from "../AuthGate/AuthGate";
import { AvatarStack } from "../Avatar/Avatar";
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { toast } from "../App/ui/toast";
import { Empty, LoadState, useAdmin, useLoad } from "./shared";
import styles from "./Admin.module.css";

const roomName = (room: AdminRoom) => roomDisplayName(room.roomId, room.title);

const peopleList = (people: (string | null)[]) =>
  people.map((p) => p || "Someone").join(", ");

const roomPath = (room: AdminRoom, visible = false) =>
  "/watch/" + encodeURIComponent(room.roomId) + (visible ? "?visible=1" : "");

/** Rooms matching a search: title, room id or host */
export function filterRooms(rooms: AdminRoom[], query: string): AdminRoom[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return rooms;
  }
  return rooms.filter((r) =>
    [roomName(r), r.roomId, r.hostUsername ?? ""].some((s) =>
      s.toLowerCase().includes(q),
    ),
  );
}

/** Rooms: the ones with people in them first (who's there, what's playing), then the rest; open, transfer, delete */
export const RoomsTab = () => {
  const rooms = useLoad(fetchRooms);
  const { overview, refresh } = useAdmin();
  const { user } = useAuth();
  const [query, setQuery] = useState("");
  const [toDelete, setToDelete] = useState<AdminRoom | null>(null);
  const [transferring, setTransferring] = useState<AdminRoom | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  // Ghost spectate applies in rooms someone else hosts
  const ghostIn = (room: AdminRoom) =>
    Boolean(overview?.ghostSpectate) && room.hostUserId !== user?.id;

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
      void rooms.reload();
      refresh();
    } catch {
      toast("Couldn't delete the room. Try again.", {
        tone: "danger",
        id: "admin-error",
      });
    } finally {
      setBusy(false);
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
        title="Watch without anyone seeing you (ghost spectate)"
      >
        Watch invisibly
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

  const all = rooms.data ? filterRooms(rooms.data, query) : [];
  const live = all.filter((r) => r.peopleNow > 0);
  const rest = all.filter((r) => r.peopleNow === 0);

  return (
    <>
      <div className={styles.sectionHead}>
        <div>
          <h2>Rooms</h2>
          <p className={styles.note}>
            {overview?.ghostSpectate
              ? "Ghost spectate is on: you watch other people's rooms invisibly unless you join visibly."
              : "Rooms with people in them come first."}
          </p>
        </div>
        {rooms.data && rooms.data.length > 6 && (
          <TextInput
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder="Find a room"
            aria-label="Find a room"
            leftSection={<IconSearch size={16} />}
            className={styles.search}
          />
        )}
      </div>
      {!rooms.data ? (
        <LoadState error={rooms.error} onRetry={rooms.reload} />
      ) : rooms.data.length === 0 ? (
        <Empty>No rooms yet.</Empty>
      ) : all.length === 0 ? (
        <Empty>No rooms match “{query.trim()}”.</Empty>
      ) : (
        <>
          <section className={styles.section} aria-label="Live now">
            <h3 className={styles.subhead}>
              <span className={styles.liveDot} aria-hidden="true" />
              Live now
            </h3>
            {live.length ? (
              <div className={styles.liveGrid}>
                {live.map((room) => (
                  <article key={room.roomId} className={styles.liveCard}>
                    <div className={styles.liveHead}>
                      <div className={styles.rowMain}>
                        <div className={styles.name}>{roomName(room)}</div>
                        <div className={styles.meta}>{host(room)}</div>
                      </div>
                      {menu(room)}
                    </div>
                    <div className={styles.nowPlaying}>
                      {room.nowPlaying ? (
                        <>
                          {room.playing ? (
                            <IconPlayerPlayFilled
                              size={14}
                              aria-label="Playing"
                            />
                          ) : (
                            <IconPlayerPauseFilled
                              size={14}
                              aria-label="Paused"
                            />
                          )}
                          <span className={styles.ellipsis}>
                            {room.nowPlaying.title}
                            {room.nowPlaying.episode && (
                              <span className={styles.muted}>
                                {" "}
                                · {room.nowPlaying.episode}
                              </span>
                            )}
                          </span>
                        </>
                      ) : (
                        <span className={styles.muted}>Nothing playing</span>
                      )}
                    </div>
                    <div className={styles.liveFoot}>
                      <div className={styles.people}>
                        <AvatarStack
                          users={room.people.map((p, i) => ({
                            id: `${room.roomId}:${i}:${p ?? ""}`,
                            name: p || "Someone",
                          }))}
                          size={24}
                        />
                        <span className={styles.ellipsis}>
                          {peopleList(room.people)}
                        </span>
                      </div>
                      {openButton(room, true)}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Empty>Nobody is in a room right now.</Empty>
            )}
          </section>

          {rest.length > 0 && (
            <section className={styles.section} aria-label="Other rooms">
              <h3 className={styles.subhead}>
                {live.length ? "Everything else" : "All rooms"}
              </h3>
              <ul className={styles.list}>
                {rest.map((room) => (
                  <li key={room.roomId} className={styles.row}>
                    <div className={styles.rowMain}>
                      <div className={styles.name}>{roomName(room)}</div>
                      <div className={styles.meta}>
                        {host(room)} · active{" "}
                        {formatAgo(room.lastUpdateTime, now).toLowerCase()}
                        {room.videosPlayed > 0 &&
                          ` · ${room.videosPlayed} ${room.videosPlayed === 1 ? "video" : "videos"} played`}
                      </div>
                    </div>
                    <div className={styles.rowActions}>
                      {openButton(room, false)}
                      {menu(room)}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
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
          void rooms.reload();
        }}
      />
    </>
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

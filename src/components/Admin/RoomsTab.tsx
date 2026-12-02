import { useState } from "react";
import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  Modal,
  Select,
  Table,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCrown,
  IconDots,
  IconExternalLink,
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
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { toast } from "../App/ui/toast";
import { LoadState, useLoad } from "./shared";
import styles from "./Admin.module.css";

const peopleList = (people: (string | null)[]) =>
  people.map((p) => p || "Someone").join(", ");

/** Every room: who hosts it, who's in it now; open, transfer the host, delete */
export const RoomsTab = () => {
  const rooms = useLoad(fetchRooms);
  const [toDelete, setToDelete] = useState<AdminRoom | null>(null);
  const [transferring, setTransferring] = useState<AdminRoom | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();

  const remove = async () => {
    if (!toDelete) {
      return;
    }
    setBusy(true);
    try {
      await deleteRoom(toDelete.roomId);
      toast(`${roomDisplayName(toDelete.roomId, toDelete.title)} deleted`, {
        tone: "success",
        id: "admin-room",
      });
      setToDelete(null);
      void rooms.reload();
    } catch {
      toast("Couldn't delete the room. Try again.", {
        tone: "danger",
        id: "admin-error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.section}>
      {rooms.data ? (
        rooms.data.length ? (
          <div className={styles.card}>
            <Table.ScrollContainer minWidth={360}>
              <Table verticalSpacing="sm" highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Room</Table.Th>
                    <Table.Th>Host</Table.Th>
                    <Table.Th className={styles.num}>Now</Table.Th>
                    <Table.Th className={`${styles.num} ${styles.hideSm}`}>
                      Videos
                    </Table.Th>
                    <Table.Th>Last active</Table.Th>
                    <Table.Th aria-label="Actions" />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rooms.data.map((room) => (
                    <Table.Tr key={room.roomId}>
                      <Table.Td>
                        <div className={styles.name}>
                          {roomDisplayName(room.roomId, room.title)}
                        </div>
                        <div className={styles.sub}>{room.roomId}</div>
                      </Table.Td>
                      <Table.Td>
                        {room.hostUsername ?? (
                          <span className={styles.muted}>Nobody</span>
                        )}
                      </Table.Td>
                      <Table.Td className={styles.num}>
                        {room.peopleNow ? (
                          <Tooltip label={peopleList(room.people)} withArrow>
                            <span>{room.peopleNow}</span>
                          </Tooltip>
                        ) : (
                          <span className={styles.muted}>0</span>
                        )}
                      </Table.Td>
                      <Table.Td className={`${styles.num} ${styles.hideSm}`}>
                        {room.videosPlayed}
                      </Table.Td>
                      <Table.Td>
                        {room.peopleNow
                          ? "Now"
                          : formatAgo(room.lastUpdateTime, now)}
                      </Table.Td>
                      <Table.Td>
                        <Menu position="bottom-end" zIndex={400}>
                          <Menu.Target>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              aria-label={`Manage ${roomDisplayName(room.roomId, room.title)}`}
                            >
                              <IconDots size={18} />
                            </ActionIcon>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item
                              leftSection={<IconExternalLink size={16} />}
                              onClick={() =>
                                navigate(
                                  "/watch/" + encodeURIComponent(room.roomId),
                                )
                              }
                            >
                              Open room
                            </Menu.Item>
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
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </div>
        ) : (
          <p className={styles.note}>No rooms yet.</p>
        )
      ) : (
        <LoadState error={rooms.error} onRetry={rooms.reload} />
      )}
      <DeleteRoomModal
        opened={toDelete !== null}
        roomName={
          toDelete ? roomDisplayName(toDelete.roomId, toDelete.title) : ""
        }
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
    </section>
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
        `${chosen?.username ?? "They"} now host${chosen ? "s" : ""} ${roomDisplayName(room.roomId, room.title)}`,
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
      title={`New host for ${room ? roomDisplayName(room.roomId, room.title) : ""}`}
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

import { useCallback, useEffect, useState } from "react";
import { Button } from "@mantine/core";
import {
  NotRoomHostError,
  deleteRoom,
  roomDisplayName,
} from "../../utils/rooms";
import { formatVisitedAgo, removeRecentRoom } from "../../utils/recentRooms";
import {
  YOUR_ROOMS_ID,
  fetchMyRooms,
  roomUsageLabel,
} from "../../utils/myRooms";
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { toast } from "../App/ui/toast";
import { RoomRow } from "./RoomRow";
import { useHomeNotifications } from "./useHomeNotifications";
import styles from "./Home.module.css";

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rooms: MyRooms };

/**
 * Home for signed-in accounts: "Your rooms" (hosted, with the room limit and delete) and "Recently joined", from
 * the server (GET /rooms/mine), so they're the same on every device. Refreshed when the tab comes back into view.
 */
export const MyRooms = () => {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [toDelete, setToDelete] = useState<AccountRoom | null>(null);
  const [deleting, setDeleting] = useState(false);

  const refresh = useCallback((signal?: AbortSignal) => {
    fetchMyRooms(signal)
      .then((rooms) => setLoad({ status: "ready", rooms }))
      .catch((e) => {
        if (signal?.aborted) {
          return;
        }
        console.warn("[rooms]", e);
        // Keep a list that's already showing; only a first load turns into the error card
        setLoad((prev) =>
          prev.status === "ready" ? prev : { status: "error" },
        );
      });
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    refresh(ctrl.signal);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refresh(ctrl.signal);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ctrl.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Someone joins a room with notifications on while Home is in a background tab
  useHomeNotifications(load.status === "ready" ? load.rooms : null, (rooms) =>
    setLoad({ status: "ready", rooms }),
  );

  const confirmDelete = async () => {
    if (!toDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      if (!(await deleteRoom(toDelete.roomId))) {
        throw new Error("delete failed");
      }
      const gone = toDelete.roomId;
      removeRecentRoom(gone);
      setLoad((prev) =>
        prev.status === "ready"
          ? {
              status: "ready",
              rooms: {
                ...prev.rooms,
                hosted: prev.rooms.hosted.filter((r) => r.roomId !== gone),
                hostedTotal: Math.max(0, prev.rooms.hostedTotal - 1),
              },
            }
          : prev,
      );
      toast("Room deleted.");
      setToDelete(null);
    } catch (e) {
      console.error(e);
      toast(
        e instanceof NotRoomHostError
          ? e.message
          : "Couldn't delete the room. Try again in a moment.",
        { tone: "danger" },
      );
    } finally {
      setDeleting(false);
    }
  };

  const rooms = load.status === "ready" ? load.rooms : null;

  return (
    <>
      <section aria-labelledby="your-rooms-title" id={YOUR_ROOMS_ID}>
        <div className={styles.secHead}>
          <h2 id="your-rooms-title">Your rooms</h2>
          {rooms && (
            <span>{roomUsageLabel(rooms.hostedTotal, rooms.limit)}</span>
          )}
        </div>
        {load.status === "loading" && (
          <div className={styles.emptyRooms} role="status">
            Loading your rooms…
          </div>
        )}
        {load.status === "error" && (
          <div className={styles.emptyRooms} role="alert">
            Couldn't load your rooms.{" "}
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => {
                setLoad({ status: "loading" });
                refresh();
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {rooms &&
          (rooms.hosted.length === 0 ? (
            <div className={styles.emptyRooms}>
              Rooms you start show up here, on every device you sign in on.
            </div>
          ) : (
            <ul className={styles.rooms}>
              {rooms.hosted.map((r) => (
                <AccountRoomRow
                  key={r.roomId}
                  room={r}
                  onDelete={() => setToDelete(r)}
                />
              ))}
            </ul>
          ))}
      </section>
      {rooms && rooms.joined.length > 0 && (
        <section aria-labelledby="joined-title">
          <div className={styles.secHead}>
            <h2 id="joined-title">Recently joined</h2>
            <span>Hosted by others</span>
          </div>
          <ul className={styles.rooms}>
            {rooms.joined.map((r) => (
              <AccountRoomRow key={r.roomId} room={r} />
            ))}
          </ul>
        </section>
      )}
      <DeleteRoomModal
        opened={toDelete !== null}
        roomName={
          toDelete ? roomDisplayName(toDelete.roomId, toDelete.title) : ""
        }
        busy={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={confirmDelete}
      />
    </>
  );
};

const AccountRoomRow = ({
  room,
  onDelete,
}: {
  room: AccountRoom;
  onDelete?: () => void;
}) => (
  <RoomRow
    roomId={room.roomId}
    name={roomDisplayName(room.roomId, room.title)}
    sub={room.nowPlaying || "Nothing playing"}
    when={`Active ${formatVisitedAgo(room.lastUpdateTime)}`}
    peopleNow={room.peopleNow}
    passwordOff={!room.passwordEnabled}
    schedule={room.schedule}
    onDelete={onDelete}
  />
);

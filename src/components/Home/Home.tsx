import React, { useCallback, useEffect, useState } from "react";
import { Button } from "@mantine/core";
import { fetchExplore, toTitleRef } from "../../api/explore";
import {
  NotRoomHostError,
  RoomLimitError,
  createRoom,
  deleteRoom,
} from "../../utils/rooms";
import { removeRecentRoom } from "../../utils/recentRooms";
import { showYourRooms } from "../../utils/myRooms";
import {
  removeFromRoomList,
  setMyRooms,
  useRoomList,
} from "../../utils/roomList";
import type { HomeRoom } from "../../utils/homeRooms";
import { useAuth } from "../AuthGate/AuthGate";
import { DeleteRoomModal } from "../DeleteRoomModal/DeleteRoomModal";
import { AppBar } from "../AppBar/AppBar";
import { toast } from "../App/ui/toast";
import type { PickerTarget } from "../App/ui/RoomUi";
import { ContinueWatching } from "./ContinueWatching";
import { ExploreRows } from "./ExploreRows";
import { HeroCarousel } from "./HeroCarousel";
import { HomeSearch } from "./HomeSearch";
import { LiveStrip } from "./LiveStrip";
import { RoomsRow } from "./RoomsRow";
import { SearchResults } from "./SearchResults";
import type { CardTitle } from "./TitleCard";
import { TitleModal } from "./TitleModal";
import { useHomeNotifications } from "./useHomeNotifications";
import { watchTitle } from "./watch";
import { useWatchLater } from "../../utils/watchLaterList";
import { useOpenWhere } from "./OpenWhere";
import { WatchLater } from "./WatchLater";
import styles from "./Home.module.css";

type ExploreLoad =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: ExploreResponse };

/**
 * Home: a browsing page. The top bar has search (titles or a pasted link), Create room and the Rooms switcher. Below:
 * a strip while one of your rooms is live, the hero carousel of taste picks, then rows: Continue watching, Your
 * rooms (with accounts, the account's rooms from the server; in open mode this device's recent rooms), Watch later
 * (the account's list) and Explore's catalog rows (GET /explore). Any title opens the detail modal; Watch opens a room with the source picker on it.
 */
export const Home = () => {
  const { authRequired, role } = useAuth();
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState<"room" | "link" | null>(null);
  const [explore, setExplore] = useState<ExploreLoad>({ status: "loading" });
  const [detail, setDetail] = useState<CardTitle | null>(null);
  const [toDelete, setToDelete] = useState<HomeRoom | null>(null);
  const [deleting, setDeleting] = useState(false);
  const watchLater = useWatchLater(role === "account");
  const where = useOpenWhere();
  const rooms = useRoomList(authRequired);

  // Someone joins a room with notifications on while Home is in a background tab
  useHomeNotifications(authRequired ? rooms.mine : null, (mine) =>
    setMyRooms(mine, authRequired),
  );

  const loadExplore = useCallback((signal?: AbortSignal) => {
    setExplore({ status: "loading" });
    fetchExplore(signal)
      .then((data) => setExplore({ status: "ready", data }))
      .catch((e) => {
        if (!signal?.aborted) {
          console.warn("[explore]", e);
          setExplore({ status: "error" });
        }
      });
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    loadExplore(ctrl.signal);
    return () => ctrl.abort();
  }, [loadExplore]);

  const start = async (video?: string) => {
    if (starting) {
      return;
    }
    setStarting(video ? "link" : "room");
    try {
      await createRoom({ video });
    } catch (e) {
      console.error(e);
      if (e instanceof RoomLimitError) {
        setQuery("");
        showYourRooms();
      }
      toast(
        e instanceof RoomLimitError
          ? e.message
          : "Couldn't create a room. Try again in a moment.",
        { tone: "danger", id: "wp-create-room" },
      );
      setStarting(null);
    }
  };

  // The detail modal stays open until Watch goes to a room (cancelling the room choice, or no streams, keeps it)
  const watch = (target: PickerTarget, name: string) => {
    if (!where.choosing) {
      void watchTitle(target, name, where.ask);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete || deleting) {
      return;
    }
    setDeleting(true);
    try {
      if (!(await deleteRoom(toDelete.roomId))) {
        throw new Error("delete failed");
      }
      removeRecentRoom(toDelete.roomId);
      removeFromRoomList(toDelete.roomId);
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

  const searching = query.trim() !== "";
  const data = explore.status === "ready" ? explore.data : null;

  return (
    <div className={styles.page}>
      <AppBar
        search={<HomeSearch value={query} onChange={setQuery} />}
        onCreateRoom={() => start()}
        creating={starting === "room"}
      />
      <main className={styles.home}>
        {searching && (
          <SearchResults
            value={query}
            onOpen={setDetail}
            onWatchLink={(url) => start(url)}
            startingLink={starting === "link"}
          />
        )}
        {/* Hidden rather than unmounted while searching, so the rows keep their pages and scroll positions */}
        <div hidden={searching}>
          <LiveStrip rooms={rooms.rooms} />
          <HeroCarousel
            items={explore.status === "loading" ? null : (data?.hero ?? [])}
            onWatch={(item) =>
              watch({ kind: "title", title: toTitleRef(item) }, item.name)
            }
            onMoreInfo={setDetail}
            watchLater={watchLater}
          />
          <div className={styles.rows}>
            <ContinueWatching />
            <RoomsRow
              rooms={rooms.rooms}
              status={rooms.status}
              usage={
                authRequired && rooms.mine
                  ? { count: rooms.mine.hostedTotal, limit: rooms.mine.limit }
                  : null
              }
              onRetry={() => void rooms.refresh()}
              onDelete={setToDelete}
              onCreate={() => start()}
            />
            <WatchLater list={watchLater} />
            {data && <ExploreRows rows={data.rows} onOpen={setDetail} />}
            {explore.status === "error" && (
              <div className={styles.exploreError} role="alert">
                Couldn't load titles to explore.
                <Button
                  variant="subtle"
                  size="compact-sm"
                  onClick={() => loadExplore()}
                >
                  Try again
                </Button>
              </div>
            )}
          </div>
        </div>
      </main>
      <TitleModal
        title={detail}
        onClose={() => setDetail(null)}
        onWatch={watch}
        onOpenTitle={setDetail}
        watchLater={watchLater}
      />
      {where.modal}
      <DeleteRoomModal
        opened={toDelete !== null}
        roomName={toDelete?.name ?? ""}
        busy={deleting}
        onCancel={() => setToDelete(null)}
        onConfirm={confirmDelete}
      />
    </div>
  );
};

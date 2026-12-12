import { useEffect, useRef } from "react";
import { fetchMyRooms } from "../../utils/myRooms";
import { roomDisplayName } from "../../utils/rooms";
import {
  HOME_POLL_MS,
  homeJoinNotification,
  notifyPermission,
  readNotifyPref,
  roomsSomeoneJoined,
  shouldPollHome,
  showNotification,
} from "../../utils/notifications";

/**
 * Home in a background tab: tells the host when someone joins one of their rooms that has notifications on
 * (peopleNow 0 → more). Polls GET /rooms/mine every minute only while the tab is hidden, the browser allows
 * notifications and a hosted room has the setting on; otherwise it does nothing. New lists go to `onRooms`.
 */
export function useHomeNotifications(
  rooms: MyRooms | null,
  onRooms: (rooms: MyRooms) => void,
) {
  const latest = useRef(rooms);
  latest.current = rooms;
  const onRoomsRef = useRef(onRooms);
  onRoomsRef.current = onRooms;
  const hasNotifyingRoom = Boolean(rooms?.hosted.some((r) => r.notifications));

  useEffect(() => {
    if (!hasNotifyingRoom) {
      return;
    }
    let timer: number | undefined;
    let ctrl: AbortController | undefined;
    const stop = () => {
      window.clearTimeout(timer);
      timer = undefined;
      ctrl?.abort();
    };
    const canPoll = () =>
      shouldPollHome({
        hidden: document.visibilityState === "hidden",
        permission: notifyPermission(),
        pref: readNotifyPref(),
        hosted: latest.current?.hosted ?? [],
      });
    const tick = async () => {
      timer = undefined;
      if (!canPoll()) {
        return;
      }
      ctrl = new AbortController();
      try {
        const before = latest.current?.hosted ?? null;
        const next = await fetchMyRooms(ctrl.signal);
        for (const room of roomsSomeoneJoined(before, next.hosted)) {
          showNotification(
            homeJoinNotification(
              room,
              roomDisplayName(room.roomId, room.title),
            ),
            `home:${room.roomId}`,
            // With the service worker a click focuses (or opens) the room itself
            `/watch/${encodeURIComponent(room.roomId)}`,
          );
        }
        latest.current = next;
        onRoomsRef.current(next);
      } catch {
        // Offline or signed out: try again next time
      }
      if (canPoll()) {
        timer = window.setTimeout(tick, HOME_POLL_MS);
      }
    };
    const onVisibility = () => {
      stop();
      if (canPoll()) {
        timer = window.setTimeout(tick, HOME_POLL_MS);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hasNotifyingRoom]);
}

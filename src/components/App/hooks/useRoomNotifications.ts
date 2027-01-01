import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Room } from "./useRoom";
import {
  badgeEnabled,
  callNotification,
  callStarter,
  chatNotification,
  createNotifyLimiter,
  isPersonMessage,
  joinedPeople,
  joinNotification,
  newChatMessages,
  notifyPermission,
  notifyStatus,
  readNotifyPref,
  readyCheckNotification,
  readyCheckWaitsForMe,
  scheduleNotification,
  showNotification,
  videoNotification,
  videoTitle,
  writeNotifyPref,
  type NotifyEvent,
  type ShownNotification,
  type NotifyPermission,
  type NotifyPref,
  type NotifyStatus,
} from "../../../utils/notifications";
import { findSharer, getAttachedDisplayName } from "../logic/media";

// The per-device choice and the browser permission, shared by every component that shows them (the prompt, the
// settings switch) without a context: a tiny external store.
type Choice = { pref: NotifyPref; permission: NotifyPermission };
let choice: Choice | null = null;
const listeners = new Set<() => void>();
const readChoice = (): Choice => ({
  pref: readNotifyPref(),
  permission: notifyPermission(),
});
const getChoice = () => (choice ??= readChoice());
const refreshChoice = () => {
  const next = readChoice();
  if (
    !choice ||
    next.pref !== choice.pref ||
    next.permission !== choice.permission
  ) {
    choice = next;
    listeners.forEach((l) => l());
  }
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** For tests: forget the cached choice */
export function resetNotifyChoice() {
  choice = null;
}

/** This device's notification choice + permission, and the actions the prompt and the settings switch use */
export function useNotifyChoice() {
  const current = useSyncExternalStore(subscribe, getChoice);
  // The permission can change in the browser's site settings while the page is open
  useEffect(() => {
    document.addEventListener("visibilitychange", refreshChoice);
    window.addEventListener("focus", refreshChoice);
    return () => {
      document.removeEventListener("visibilitychange", refreshChoice);
      window.removeEventListener("focus", refreshChoice);
    };
  }, []);
  /** "Turn on": the only place that asks the browser (never on load) */
  const turnOn = useCallback(async () => {
    writeNotifyPref("on");
    if (notifyPermission() === "default") {
      try {
        await window.Notification.requestPermission();
      } catch {
        // Old callback-only API or blocked: the status shows what happened
      }
    }
    refreshChoice();
  }, []);
  const turnOff = useCallback(() => {
    writeNotifyPref("off");
    refreshChoice();
  }, []);
  return { ...current, turnOn, turnOff };
}

const isHidden = () => document.visibilityState === "hidden";

/** How long a new video waits for its metadata (REC:videoMeta follows REC:host) before it's announced */
const VIDEO_SETTLE_MS = 1500;

/**
 * Background notifications for the room page (RoomSettings.notifications) and the tab title's unread count. Watches
 * the room state: chat messages from others, people joining, a new video, a ready check waiting for us and a call
 * starting without us. Notifies only while the tab is hidden, this person turned it on and the browser allows it;
 * ghosts get nothing. Returns the status (for the prompt/switch), the unread count and `notify` for other
 * features (the scheduled start).
 */
export function useRoomNotifications(
  room: Room,
  roomId: string,
  roomName: string,
) {
  const { state, clientId } = room;
  const { pref, permission } = useNotifyChoice();
  const status: NotifyStatus = notifyStatus({
    roomEnabled: state.roomSettings.notifications,
    ghost: state.ghost,
    pref,
    permission,
  });
  const statusRef = useRef(status);
  statusRef.current = status;
  const nameRef = useRef(roomName);
  nameRef.current = roomName;

  const [hidden, setHidden] = useState(isHidden);
  const [unread, setUnread] = useState(0);
  const limiter = useRef(createNotifyLimiter()).current;
  const shown = useRef<ShownNotification[]>([]);
  const pendingChat = useRef<ChatMessage[]>([]);
  const pendingJoins = useRef<string[]>([]);
  const flushTimer = useRef<number | undefined>(undefined);
  const videoTimer = useRef<number | undefined>(undefined);
  const storeRef = useRef(room.store);
  storeRef.current = room.store;

  const deliver = useCallback(
    (event: NotifyEvent) => {
      const n = showNotification(event, roomId);
      if (n) {
        shown.current = [...shown.current.slice(-9), n];
      }
    },
    [roomId],
  );

  /** Also forgets the timer: nothing new is shown while one is waiting */
  const stopFlush = useCallback(() => {
    window.clearTimeout(flushTimer.current);
    flushTimer.current = undefined;
  }, []);

  /** Chat and joins collapse what the rate limit held back into the next notification */
  const flush = useCallback(() => {
    stopFlush();
    if (statusRef.current !== "on" || !isHidden()) {
      pendingChat.current = [];
      pendingJoins.current = [];
      return;
    }
    const { nameMap } = storeRef.current.get();
    let wait = 0;
    for (const kind of ["chat", "join"] as const) {
      const pending = kind === "chat" ? pendingChat : pendingJoins;
      if (!pending.current.length) {
        continue;
      }
      if (!limiter.allow(kind)) {
        wait = Math.max(wait, limiter.waitFor(kind));
        continue;
      }
      const event =
        kind === "chat"
          ? chatNotification(pendingChat.current, nameMap, nameRef.current)
          : joinNotification(pendingJoins.current, nameMap, nameRef.current);
      pending.current = [];
      if (event) {
        deliver(event);
      }
    }
    if (wait > 0) {
      flushTimer.current = window.setTimeout(flush, wait + 50);
    }
  }, [deliver, limiter, stopFlush]);

  /** Any other kind: shown when allowed, dropped when rate limited */
  const notify = useCallback(
    (event: NotifyEvent) => {
      if (statusRef.current !== "on" || !isHidden()) {
        return;
      }
      if (limiter.allow(event.kind)) {
        deliver(event);
      }
    },
    [deliver, limiter],
  );

  // Visibility: coming back clears the badge, anything held back and the notifications still on screen
  useEffect(() => {
    const onChange = () => {
      const h = isHidden();
      setHidden(h);
      if (!h) {
        setUnread(0);
        pendingChat.current = [];
        pendingJoins.current = [];
        stopFlush();
        shown.current.forEach((n) => n.close());
        shown.current = [];
      }
    };
    document.addEventListener("visibilitychange", onChange);
    window.addEventListener("focus", onChange);
    return () => {
      document.removeEventListener("visibilitychange", onChange);
      window.removeEventListener("focus", onChange);
      stopFlush();
      window.clearTimeout(videoTimer.current);
    };
  }, [stopFlush]);

  useEffect(() => {
    if (!badgeEnabled(status)) {
      setUnread(0);
    }
  }, [status]);

  // Diff the room state. Nothing counts until the first roster arrives (what's already there isn't news).
  const prev = useRef<{
    primed: boolean;
    chat: ChatMessage[];
    chatInitCount: number;
    participants: User[];
    roomMedia: string;
    readyCheck: ReadyCheckState | null;
    members: CallMember[];
  } | null>(null);
  const {
    chat,
    chatInitCount,
    participants,
    roomMedia,
    readyCheck,
    call: { members, status: callStatus },
  } = state;
  useEffect(() => {
    const before = prev.current;
    const now = {
      primed: before?.primed || participants.length > 0,
      chat,
      chatInitCount,
      participants,
      roomMedia,
      readyCheck,
      members,
    };
    prev.current = now;
    if (!before?.primed || state.ghost) {
      return;
    }
    const watching = badgeEnabled(statusRef.current) && isHidden();
    if (!watching) {
      return;
    }
    // Chat (a chatinit reload isn't news)
    if (chatInitCount === before.chatInitCount) {
      const messages = newChatMessages(before.chat, chat).filter((m) =>
        isPersonMessage(m, clientId),
      );
      if (messages.length) {
        setUnread((n) => n + messages.length);
        if (statusRef.current === "on") {
          pendingChat.current = [...pendingChat.current, ...messages].slice(
            -50,
          );
          if (flushTimer.current === undefined) {
            flush();
          }
        }
      }
    }
    if (statusRef.current !== "on") {
      return;
    }
    const joined = joinedPeople(before.participants, participants, clientId);
    if (joined.length) {
      pendingJoins.current = [...pendingJoins.current, ...joined].slice(-20);
      if (flushTimer.current === undefined) {
        flush();
      }
    }
    if (roomMedia !== before.roomMedia && roomMedia) {
      window.clearTimeout(videoTimer.current);
      videoTimer.current = window.setTimeout(() => {
        const s = storeRef.current.get();
        if (s.roomMedia !== roomMedia) {
          return;
        }
        const sharer = findSharer(s.participants);
        notify(
          videoNotification(
            videoTitle({
              media: roomMedia,
              meta: s.videoMeta,
              attachedName: getAttachedDisplayName(roomMedia),
              sharerName: sharer ? s.nameMap[sharer.id] : undefined,
            }),
            nameRef.current,
          ),
        );
      }, VIDEO_SETTLE_MS);
    }
    if (readyCheckWaitsForMe(before.readyCheck, readyCheck, clientId)) {
      notify(readyCheckNotification(nameRef.current));
    }
    const starter = callStarter(before.members, members, clientId);
    if (starter && callStatus === "idle") {
      notify(callNotification(state.nameMap[starter], nameRef.current));
    }
  }, [
    chat,
    chatInitCount,
    participants,
    roomMedia,
    readyCheck,
    members,
    callStatus,
    clientId,
    state.ghost,
    state.nameMap,
    flush,
    notify,
  ]);

  /** The scheduled start ("It's time: …") */
  const notifySchedule = useCallback(
    (text: string) => notify(scheduleNotification(text)),
    [notify],
  );

  return {
    status,
    unread: hidden && badgeEnabled(status) ? unread : 0,
    notifySchedule,
  };
}

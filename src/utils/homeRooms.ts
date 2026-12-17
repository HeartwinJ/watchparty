import { formatVisitedAgo, type RecentRoom } from "./recentRooms";
import { roomDisplayName } from "./rooms";
import {
  formatCountdown,
  formatScheduleWhen,
  scheduleStatus,
} from "./schedule";

/**
 * One room as Home's Your rooms row, the live strip and the Rooms switcher show it: an account's hosted or joined
 * room (GET /rooms/mine), or in open mode one of this device's recent rooms (enriched from /rooms/mine when it
 * answers).
 */
export interface HomeRoom {
  /** Without the leading slash */
  roomId: string;
  name: string;
  /** Readable titles, never URLs */
  nowPlaying: string | null;
  lastPlayed: string | null;
  poster: string | null;
  art: AccountRoom["art"];
  peopleNow: number;
  /** Names of the people in it now (at most 5) */
  people: string[];
  /** ms since epoch: the last time people were in it (or this device visited it) */
  lastActive: number;
  schedule: RoomSchedule | null;
  /** This account hosts it (and can delete it) */
  hosted: boolean;
  /** Someone else's room: their username */
  hostName: string | null;
  passwordOff: boolean;
}

export function fromAccountRoom(r: AccountRoom, hosted: boolean): HomeRoom {
  return {
    roomId: r.roomId,
    name: roomDisplayName(r.roomId, r.title),
    nowPlaying: r.nowPlaying ?? null,
    lastPlayed: r.lastPlayed ?? null,
    poster: r.poster ?? null,
    art: r.art ?? null,
    peopleNow: r.peopleNow || 0,
    people: Array.isArray(r.people) ? r.people : [],
    lastActive: r.lastUpdateTime,
    schedule: r.schedule ?? null,
    hosted,
    hostName: hosted ? null : (r.hostName ?? null),
    passwordOff: !r.passwordEnabled,
  };
}

/** Open mode: a recent room of this device, with what the server knows about it when it's listed */
export function fromRecentRoom(r: RecentRoom, live?: AccountRoom): HomeRoom {
  if (live) {
    const room = fromAccountRoom(live, true);
    return {
      ...room,
      name: roomDisplayName(r.roomId, live.title || r.roomTitle),
      lastPlayed: room.nowPlaying
        ? null
        : room.lastPlayed || r.lastTitle || null,
      lastActive: Math.max(r.visitedAt, live.lastUpdateTime),
      // Open mode ignores room passwords
      passwordOff: false,
    };
  }
  return {
    roomId: r.roomId,
    name: roomDisplayName(r.roomId, r.roomTitle),
    nowPlaying: null,
    lastPlayed: r.lastTitle || null,
    poster: null,
    art: null,
    peopleNow: 0,
    people: [],
    lastActive: r.visitedAt,
    schedule: null,
    hosted: true,
    hostName: null,
    passwordOff: false,
  };
}

/** The account's rooms for Home: hosted ones, then joined ones (a room is listed once) */
export function homeRoomsFromMine(mine: MyRooms): HomeRoom[] {
  const hosted = mine.hosted.map((r) => fromAccountRoom(r, true));
  const ids = new Set(hosted.map((r) => r.roomId));
  return [
    ...hosted,
    ...mine.joined
      .filter((r) => !ids.has(r.roomId))
      .map((r) => fromAccountRoom(r, false)),
  ];
}

/** Open mode: this device's recent rooms, enriched with the server's list (every room is the owner's there) */
export function homeRoomsFromRecent(
  recent: RecentRoom[],
  mine: MyRooms | null,
): HomeRoom[] {
  const byId = new Map(
    [...(mine?.hosted ?? []), ...(mine?.joined ?? [])].map((r) => [
      r.roomId,
      r,
    ]),
  );
  return recent.map((r) => fromRecentRoom(r, byId.get(r.roomId)));
}

const upcoming = (room: HomeRoom, now: number) =>
  room.schedule !== null && scheduleStatus(room.schedule, now) !== "over";

/** Live rooms first (most people first), then scheduled ones (soonest first), then the most recently active */
export function orderRooms(rooms: HomeRoom[], now = Date.now()): HomeRoom[] {
  const rank = (r: HomeRoom) =>
    r.peopleNow > 0 ? 0 : upcoming(r, now) ? 1 : 2;
  return [...rooms].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) {
      return ra - rb;
    }
    if (ra === 0 && a.peopleNow !== b.peopleNow) {
      return b.peopleNow - a.peopleNow;
    }
    if (ra === 1) {
      return a.schedule!.at - b.schedule!.at;
    }
    return b.lastActive - a.lastActive || a.roomId.localeCompare(b.roomId);
  });
}

export const liveRooms = (rooms: HomeRoom[]) =>
  orderRooms(rooms.filter((r) => r.peopleNow > 0));

export type RoomStatus =
  | { kind: "live"; label: string }
  | { kind: "scheduled"; label: string }
  | { kind: "idle"; label: string };

/** "3 watching", "Movie night · Fri 21:00 · in 2 days", or "Active 2 days ago" */
export function roomStatus(room: HomeRoom, now = Date.now()): RoomStatus {
  if (room.peopleNow > 0) {
    return { kind: "live", label: `${room.peopleNow} watching` };
  }
  if (room.schedule && upcoming(room, now)) {
    const s = room.schedule;
    return {
      kind: "scheduled",
      label: `${s.note ? `${s.note} · ` : ""}${formatScheduleWhen(s.at, now)} · ${formatCountdown(s.at, now)}`,
    };
  }
  return {
    kind: "idle",
    label: `Active ${formatVisitedAgo(room.lastActive, now)}`,
  };
}

/** What's on: "Heat", "Last played Heat", or "Nothing played yet" */
export function roomSubtitle(room: HomeRoom): string {
  if (room.nowPlaying) {
    return room.nowPlaying;
  }
  return room.lastPlayed
    ? `Last played ${room.lastPlayed}`
    : "Nothing played yet";
}

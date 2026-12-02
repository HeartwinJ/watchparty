/**
 * Usage tracking for the admin page (tables usage_sessions, usage_plays, usage_room_days; migration 6 in db.ts).
 *
 * - A session is one socket in one room: inserted when it connects, closed (leftAt) when it disconnects. Ghost sockets
 *   (`socket.data.ghost === true`) are never recorded. `watchedSeconds` is the time the person was in the room while
 *   it was playing, accumulated in memory from the room's 1 s timer and written in batches (flush(), every minute,
 *   before every report and at shutdown), so there's no per-second write per person.
 * - A play is one host change to a video (who chose it, or null when the queue / next episode changed it). Only a
 *   readable title is stored (video metadata, the `#wp-name=` display name, the queue item's name or a safe file/host
 *   name, see describeHistoryItem), never the URL: AIOStreams playback URLs carry a reusable debrid credential.
 * - usage_room_days keeps each room's peak concurrent viewers per UTC day.
 *
 * Deleting a room keeps its usage (reports show it as a deleted room). Rows older than USAGE_RETENTION_DAYS are pruned
 * by the daily sweep (pruneUsage). Sessions left open by a crash are closed at their last flush when the tracker for
 * a database is first created (recoverOpenSessions).
 */
import type { DatabaseSync } from "node:sqlite";
import { describeHistoryItem, type YoutubeLookup } from "./utils/history.ts";
import { fetchYoutubeVideo, getYoutubeVideoID } from "./utils/youtube.ts";

export const USAGE_FLUSH_INTERVAL_MS = 60_000;
/** A gap between two ticks longer than this (a stalled event loop, a suspended host) isn't counted as watched */
const MAX_TICK_GAP_MS = 5_000;
const NAME_MAX = 50;
const TITLE_MAX = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the tracker reads from a Socket.IO socket */
export interface UsageSocket {
  id: string;
  data?: {
    userId?: unknown;
    guestId?: unknown;
    ghost?: unknown;
  } | null;
}

interface OpenSession {
  rowId: number;
  roomId: string;
  userId: string | null;
  displayName: string | null;
  joinedAt: number;
  watchedSeconds: number;
  dirty: boolean;
}

/** The UTC day of a timestamp, "2026-12-02" */
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const cleanName = (raw: unknown): string | null =>
  typeof raw === "string" && raw.trim() ? raw.trim().slice(0, NAME_MAX) : null;

/** A play's readable title (+ episode code), never the URL. Undefined for an empty video. */
export function describePlay(
  video: string,
  meta: VideoMeta | null,
  hintName?: string | null,
): { title: string; episode: string | null } | undefined {
  if (!video) {
    return undefined;
  }
  if (video.startsWith("screenshare://")) {
    return { title: "Screen share", episode: null };
  }
  if (video.startsWith("fileshare://")) {
    return { title: "File share", episode: null };
  }
  const desc = describeHistoryItem(video, meta, { name: hintName });
  if (!desc) {
    return undefined;
  }
  return {
    title: desc.title.slice(0, TITLE_MAX),
    episode: desc.subtitle ? desc.subtitle.slice(0, TITLE_MAX) : null,
  };
}

/** Closes sessions a crash left open, at their last flush. Returns how many. */
export function recoverOpenSessions(db: DatabaseSync): number {
  return Number(
    db
      .prepare(
        "UPDATE usage_sessions SET leftAt = updatedAt WHERE leftAt IS NULL",
      )
      .run().changes,
  );
}

/** USAGE_RETENTION_DAYS as a number of days, or 0 (keep forever) for 0, negative or invalid values */
export function parseRetentionDays(raw: unknown): number {
  const days = Number(raw);
  return Number.isFinite(days) && days > 0 ? days : 0;
}

/** Deletes usage older than `retentionDays` (0 keeps everything). Open sessions are never deleted. */
export function pruneUsage(
  db: DatabaseSync,
  retentionDays: number,
  now = Date.now(),
): number {
  if (!(retentionDays > 0)) {
    return 0;
  }
  const cutoff = now - retentionDays * DAY_MS;
  let deleted = 0;
  db.exec("BEGIN");
  try {
    deleted += Number(
      db
        .prepare(
          "DELETE FROM usage_sessions WHERE leftAt IS NOT NULL AND leftAt < ?",
        )
        .run(cutoff).changes,
    );
    deleted += Number(
      db.prepare("DELETE FROM usage_plays WHERE startedAt < ?").run(cutoff)
        .changes,
    );
    deleted += Number(
      db.prepare("DELETE FROM usage_room_days WHERE day < ?").run(dayOf(cutoff))
        .changes,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return deleted;
}

export class UsageTracker {
  private db: DatabaseSync;
  private now: () => number;
  private lookupYoutube: YoutubeLookup | undefined;
  private flushIntervalMs: number;
  /** Open sessions by socket id */
  private sessions = new Map<string, OpenSession>();
  /** Last tick per room (ms) */
  private lastTick = new Map<string, number>();
  /** Unwritten daily peaks, "roomId|day" → viewers */
  private peaks = new Map<string, number>();
  /** The last play per room, so CMD:videoMeta can give it a better title */
  private lastPlay = new Map<string, { id: number; video: string }>();
  private lastFlush: number;

  constructor(
    db: DatabaseSync,
    opts: {
      now?: () => number;
      lookupYoutube?: YoutubeLookup;
      flushIntervalMs?: number;
    } = {},
  ) {
    this.db = db;
    this.now = opts.now ?? Date.now;
    this.lookupYoutube = opts.lookupYoutube;
    this.flushIntervalMs = opts.flushIntervalMs ?? USAGE_FLUSH_INTERVAL_MS;
    this.lastFlush = this.now();
  }

  /** Usage must never break a room: every database write goes through here */
  private safely<T>(what: string, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (e) {
      console.warn("[usage] %s failed:", what, e);
      return undefined;
    }
  }

  /** A socket connected to a room. Ghosts aren't recorded. */
  join(roomId: string, socket: UsageSocket, displayName?: unknown) {
    if (socket.data?.ghost === true || this.sessions.has(socket.id)) {
      return;
    }
    const now = this.now();
    const userId =
      typeof socket.data?.userId === "string" ? socket.data.userId : null;
    const guestId =
      typeof socket.data?.guestId === "string" ? socket.data.guestId : null;
    const name = cleanName(displayName);
    const rowId = this.safely("join", () =>
      Number(
        this.db
          .prepare(
            `INSERT INTO usage_sessions (roomId, userId, guestId, displayName, joinedAt, updatedAt, watchedSeconds)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
          )
          .run(roomId, userId, guestId, name, now, now).lastInsertRowid,
      ),
    );
    if (rowId === undefined) {
      return;
    }
    this.sessions.set(socket.id, {
      rowId,
      roomId,
      userId,
      displayName: name,
      joinedAt: now,
      watchedSeconds: 0,
      dirty: false,
    });
    const key = roomId + "|" + dayOf(now);
    const viewers = this.present(roomId).length;
    this.peaks.set(key, Math.max(this.peaks.get(key) ?? 0, viewers));
  }

  /** CMD:name: the name shown for the session */
  rename(socketId: string, displayName: unknown) {
    const session = this.sessions.get(socketId);
    const name = cleanName(displayName);
    if (session && name && name !== session.displayName) {
      session.displayName = name;
      session.dirty = true;
    }
  }

  /** A socket disconnected: closes its session */
  leave(socketId: string) {
    const session = this.sessions.get(socketId);
    if (!session) {
      return;
    }
    this.sessions.delete(socketId);
    const now = this.now();
    this.safely("leave", () =>
      this.db
        .prepare(
          "UPDATE usage_sessions SET leftAt = ?, updatedAt = ?, watchedSeconds = ?, displayName = ? WHERE id = ?",
        )
        .run(
          now,
          now,
          session.watchedSeconds,
          session.displayName,
          session.rowId,
        ),
    );
  }

  /** Closes every session in a room (the room was deleted or unloaded) */
  closeRoom(roomId: string) {
    for (const [socketId, session] of this.sessions) {
      if (session.roomId === roomId) {
        this.leave(socketId);
      }
    }
    this.lastTick.delete(roomId);
    this.lastPlay.delete(roomId);
  }

  /** The room's 1 s timer: everyone in the room watched since the last tick while it's playing */
  tick(roomId: string, playing: boolean) {
    const now = this.now();
    const last = this.lastTick.get(roomId);
    this.lastTick.set(roomId, now);
    if (playing && last !== undefined && now - last <= MAX_TICK_GAP_MS) {
      for (const session of this.sessions.values()) {
        if (session.roomId === roomId) {
          const from = Math.max(last, session.joinedAt);
          if (now > from) {
            session.watchedSeconds += (now - from) / 1000;
            session.dirty = true;
          }
        }
      }
    }
    this.maybeFlush();
  }

  /** A host change: records a play of `video` (nothing for an empty video) */
  play(
    roomId: string,
    video: string,
    meta: VideoMeta | null,
    chosenBy: UsageSocket | null,
    hintName?: string | null,
  ) {
    const desc = describePlay(video, meta, hintName);
    if (!desc) {
      this.lastPlay.delete(roomId);
      return;
    }
    // Ghosts are invisible: their picks count for the room without a person
    const userId =
      chosenBy &&
      chosenBy.data?.ghost !== true &&
      typeof chosenBy.data?.userId === "string"
        ? chosenBy.data.userId
        : null;
    const id = this.safely("play", () =>
      Number(
        this.db
          .prepare(
            "INSERT INTO usage_plays (roomId, userId, title, episode, startedAt) VALUES (?, ?, ?, ?, ?)",
          )
          .run(roomId, userId, desc.title, desc.episode, this.now())
          .lastInsertRowid,
      ),
    );
    if (id === undefined) {
      return;
    }
    this.lastPlay.set(roomId, { id, video });
    if (desc.title === "YouTube video" && this.lookupYoutube) {
      const ytId = getYoutubeVideoID(video);
      if (ytId) {
        this.lookupYoutube(ytId)
          .then((info) => {
            const name = info?.name?.trim().slice(0, TITLE_MAX);
            if (name) {
              this.retitle(id, name, null);
            }
          })
          .catch(() => {});
      }
    }
  }

  /** CMD:videoMeta: the current video got metadata, so its play gets the title/episode */
  metaAttached(roomId: string, video: string, meta: VideoMeta | null) {
    const last = this.lastPlay.get(roomId);
    if (!last || last.video !== video || !meta) {
      return;
    }
    const desc = describePlay(video, meta);
    if (desc) {
      this.retitle(last.id, desc.title, desc.episode);
    }
  }

  private retitle(id: number, title: string, episode: string | null) {
    this.safely("retitle", () =>
      this.db
        .prepare("UPDATE usage_plays SET title = ?, episode = ? WHERE id = ?")
        .run(title, episode, id),
    );
  }

  /** People in a room right now (no ghosts), in join order */
  present(roomId: string): { userId: string | null; name: string | null }[] {
    const people: { userId: string | null; name: string | null }[] = [];
    for (const session of this.sessions.values()) {
      if (session.roomId === roomId) {
        people.push({ userId: session.userId, name: session.displayName });
      }
    }
    return people;
  }

  /** Accounts in any room right now */
  onlineUserIds(): Set<string> {
    const ids = new Set<string>();
    for (const session of this.sessions.values()) {
      if (session.userId) {
        ids.add(session.userId);
      }
    }
    return ids;
  }

  maybeFlush() {
    if (this.now() - this.lastFlush >= this.flushIntervalMs) {
      this.flush();
    }
  }

  /** Writes the open sessions' watched time and names and the daily peaks, in one transaction */
  flush() {
    const now = this.now();
    this.lastFlush = now;
    const dirty = [...this.sessions.values()].filter((s) => s.dirty);
    const peaks = [...this.peaks];
    this.safely("flush", () => {
      this.db.exec("BEGIN");
      try {
        const update = this.db.prepare(
          "UPDATE usage_sessions SET watchedSeconds = ?, displayName = ?, updatedAt = ? WHERE id = ?",
        );
        for (const s of dirty) {
          update.run(s.watchedSeconds, s.displayName, now, s.rowId);
        }
        // Open sessions without news still move updatedAt, so a crash closes them about here
        this.db
          .prepare(
            "UPDATE usage_sessions SET updatedAt = ? WHERE leftAt IS NULL AND updatedAt < ?",
          )
          .run(now, now);
        const peak = this.db.prepare(
          `INSERT INTO usage_room_days (roomId, day, peakViewers) VALUES (?, ?, ?)
           ON CONFLICT(roomId, day) DO UPDATE SET peakViewers = max(peakViewers, excluded.peakViewers)`,
        );
        for (const [key, viewers] of peaks) {
          const sep = key.lastIndexOf("|");
          peak.run(key.slice(0, sep), key.slice(sep + 1), viewers);
        }
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
      for (const s of dirty) {
        s.dirty = false;
      }
      this.peaks.clear();
    });
  }

  /** Graceful shutdown: flushes and closes every open session */
  closeAll() {
    this.flush();
    for (const socketId of [...this.sessions.keys()]) {
      this.leave(socketId);
    }
  }
}

const trackers = new WeakMap<DatabaseSync, UsageTracker>();

/**
 * The tracker for a database (one per database, shared by every room and the admin routes). Creating it closes the
 * sessions a previous process left open.
 */
export function usageFor(db: DatabaseSync): UsageTracker {
  let tracker = trackers.get(db);
  if (!tracker) {
    try {
      recoverOpenSessions(db);
    } catch (e) {
      console.warn("[usage] recovering open sessions failed:", e);
    }
    tracker = new UsageTracker(db, { lookupYoutube: fetchYoutubeVideo });
    trackers.set(db, tracker);
  }
  return tracker;
}

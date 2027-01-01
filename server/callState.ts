// Call membership for one room: who's in the call, muted or not, camera on or not, and which socket speaks for them.
// Pure (no Socket.IO): Room (room/call.ts) feeds it commands and broadcasts `snapshot()` as REC:callState. In memory only,
// never serialized: a restart ends every call (clients rejoin on their own after a reload, see the grace period).
//
// The call is separate from the roster. A member whose socket drops stays in the call for `graceMs`
// ("reconnecting"), so a reload or a flaky connection rejoins silently: the client sends `join` again (same or new
// `session`) and keeps its place and mute state. A newer socket for the same clientId takes over the membership.

/** Shared limits. Tests may pass smaller values to CallMembership. */
export const CALL_LIMITS = {
  /** Full mesh: every member sends audio to every other member, so keep it small */
  maxMembers: 8,
  /** How long a member whose socket disconnected stays in the call */
  graceMs: 12_000,
  /** Largest relayed signal (JSON length): an SDP with video and many candidates stays well under this */
  signalMaxBytes: 32_000,
  /** Relayed signals per socket per window (offers, answers, ICE candidates, restarts) */
  signalMax: 300,
  signalWindowMs: 10_000,
  /** CMD:call commands per socket per window (push-to-talk sends a state change per press and release) */
  commandMax: 40,
  commandWindowMs: 10_000,
};

/** CMD:call. `session` identifies the client's call instance (a new one per page load). */
export type CallCommand =
  | {
      action: "join";
      session: string;
      muted: boolean;
      camera: boolean;
      wantsVideo: boolean;
    }
  | { action: "leave" }
  | CallStatePatch;

/**
 * `state`: any of mute, camera and `wantsVideo` (this viewer shows the video tiles; the others send it their camera
 * only while it's true)
 */
export interface CallStatePatch {
  action: "state";
  muted?: boolean;
  camera?: boolean;
  wantsVideo?: boolean;
}

const STATE_FLAGS = ["muted", "camera", "wantsVideo"] as const;

/**
 * CMD:callModerate (owners only): ask someone to mute or to turn their camera off (their own client does it), or
 * remove them from the call
 */
export interface CallModeration {
  action: "mute" | "camera" | "remove";
  clientId: string;
}

/** A validated CMD:callSignal. The server adds the sender's clientId and session when relaying. */
export interface CallSignalIn {
  to: string;
  /** The recipient's session this was meant for (the recipient drops signals for an older session) */
  toSession: string;
  description?: { type: "offer" | "answer" | "rollback"; sdp: string };
  candidate?: {
    candidate: string;
    sdpMid: string | null;
    sdpMLineIndex: number | null;
    usernameFragment: string | null;
  } | null;
}

const SESSION_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CLIENT_ID_RE =
  /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/i;

export const isCallSession = (v: unknown): v is string =>
  typeof v === "string" && SESSION_RE.test(v);
const isClientId = (v: unknown): v is string =>
  typeof v === "string" && CLIENT_ID_RE.test(v);

export function parseCallCommand(raw: unknown): CallCommand | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const d = raw as Record<string, unknown>;
  if (d.action === "join") {
    // `camera` is optional (an audio-only client): absent = off. `wantsVideo` is optional (older clients): absent =
    // they show the tiles, so they get video as before.
    if (
      !isCallSession(d.session) ||
      typeof d.muted !== "boolean" ||
      (d.camera !== undefined && typeof d.camera !== "boolean") ||
      (d.wantsVideo !== undefined && typeof d.wantsVideo !== "boolean")
    ) {
      return null;
    }
    return {
      action: "join",
      session: d.session,
      muted: d.muted,
      camera: d.camera === true,
      wantsVideo: d.wantsVideo !== false,
    };
  }
  if (d.action === "leave") {
    return { action: "leave" };
  }
  if (d.action === "state") {
    // `muted`, `camera` and/or `wantsVideo`: at least one, each a boolean when present
    const out: CallStatePatch = { action: "state" };
    let any = false;
    for (const key of STATE_FLAGS) {
      const v = d[key];
      if (v === undefined) {
        continue;
      }
      if (typeof v !== "boolean") {
        return null;
      }
      out[key] = v;
      any = true;
    }
    return any ? out : null;
  }
  return null;
}

export function parseCallModeration(raw: unknown): CallModeration | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const d = raw as Record<string, unknown>;
  if (
    (d.action !== "mute" && d.action !== "camera" && d.action !== "remove") ||
    !isClientId(d.clientId)
  ) {
    return null;
  }
  return { action: d.action, clientId: d.clientId };
}

const optString = (v: unknown, max: number): string | null | undefined =>
  v === undefined || v === null
    ? null
    : typeof v === "string" && v.length <= max
      ? v
      : undefined;

/**
 * Validates a CMD:callSignal and rebuilds it from the known fields only (nothing else is forwarded). Exactly one of
 * `description` / `candidate` (a null candidate = end of candidates). Null when invalid or too large.
 */
export function parseCallSignal(
  raw: unknown,
  maxBytes = CALL_LIMITS.signalMaxBytes,
): CallSignalIn | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const d = raw as Record<string, unknown>;
  if (!isClientId(d.to) || !isCallSession(d.toSession)) {
    return null;
  }
  const out: CallSignalIn = { to: d.to, toSession: d.toSession };
  const hasDescription = d.description !== undefined;
  const hasCandidate = d.candidate !== undefined;
  if (hasDescription === hasCandidate) {
    return null;
  }
  if (hasDescription) {
    const desc = d.description as Record<string, unknown> | null;
    if (
      !desc ||
      typeof desc !== "object" ||
      (desc.type !== "offer" &&
        desc.type !== "answer" &&
        desc.type !== "rollback") ||
      typeof desc.sdp !== "string" ||
      desc.sdp.length > maxBytes
    ) {
      return null;
    }
    out.description = { type: desc.type, sdp: desc.sdp };
  } else if (d.candidate === null) {
    out.candidate = null;
  } else {
    const c = d.candidate as Record<string, unknown>;
    if (!c || typeof c !== "object" || typeof c.candidate !== "string") {
      return null;
    }
    const sdpMid = optString(c.sdpMid, 64);
    const usernameFragment = optString(c.usernameFragment, 256);
    const idx = c.sdpMLineIndex;
    const sdpMLineIndex =
      idx === undefined || idx === null
        ? null
        : Number.isInteger(idx) && (idx as number) >= 0 && (idx as number) < 64
          ? (idx as number)
          : undefined;
    if (
      c.candidate.length > 2048 ||
      sdpMid === undefined ||
      usernameFragment === undefined ||
      sdpMLineIndex === undefined
    ) {
      return null;
    }
    out.candidate = {
      candidate: c.candidate,
      sdpMid,
      sdpMLineIndex,
      usernameFragment,
    };
  }
  if (JSON.stringify(out).length > maxBytes) {
    return null;
  }
  return out;
}

/** A fixed-window counter per key (socket id): at most `max` events per `windowMs`. */
export function createWindowLimiter(max: number, windowMs: number) {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    allow(key: string, now = Date.now()): boolean {
      return this.hit(key, now) <= max;
    },
    /** Counts one; returns how many that makes in the current window */
    hit(key: string, now = Date.now()): number {
      let w = windows.get(key);
      if (!w || now - w.start >= windowMs) {
        w = { start: now, count: 0 };
        windows.set(key, w);
        if (windows.size > 1000) {
          for (const [k, v] of windows) {
            if (now - v.start >= windowMs) {
              windows.delete(k);
            }
          }
        }
      }
      return ++w.count;
    },
    forget(key: string) {
      windows.delete(key);
    },
  };
}

interface Member {
  clientId: string;
  session: string;
  muted: boolean;
  camera: boolean;
  /** They show the video tiles: the others send them their camera */
  wantsVideo: boolean;
  joinedAt: number;
  /** The socket that speaks for this member, null while it's gone (grace period) */
  socketId: string | null;
  /** When the grace period ends (only while socketId is null) */
  graceUntil: number | null;
  /** A host's mute / camera-off that their client hasn't acted on yet: given to it again when it rejoins */
  pending: Pending;
}

type Pending = Partial<Record<CallModeration["action"], CallModeratedEvent>>;

/**
 * How long a host's action waits for someone who was reconnecting. Clients come back into the call by themselves for up to
 * 2 minutes (CALL_AWAY_MS in the client).
 */
const MISSED_TTL_MS = 3 * 60 * 1000;

export type JoinOutcome = "joined" | "rejoined" | "full" | "removed";

export class CallMembership {
  private members = new Map<string, Member>();
  /**
   * What hosts did to people who were reconnecting and aren't members any more. Their client joins again by itself:
   * after a removal that join is refused once, otherwise they come back muted / without a camera.
   */
  private missed = new Map<string, { events: Pending; until: number }>();
  private graceMs: number;
  private maxMembers: number;

  constructor(opts: { graceMs?: number; maxMembers?: number } = {}) {
    this.graceMs = opts.graceMs ?? CALL_LIMITS.graceMs;
    this.maxMembers = opts.maxMembers ?? CALL_LIMITS.maxMembers;
  }

  /**
   * Joins (or rejoins, keeping the original join time) from `socketId`. A member that's still listed (in its grace
   * period, or from another socket of the same clientId) is taken over by this socket. `muted` and `camera` are the
   * client's state: it decides the join-muted rule itself and keeps its state across a rejoin.
   */
  join(
    clientId: string,
    socketId: string,
    cmd: {
      session: string;
      muted: boolean;
      camera?: boolean;
      wantsVideo?: boolean;
    },
    now: number,
  ): JoinOutcome {
    const camera = cmd.camera === true;
    const wantsVideo = cmd.wantsVideo !== false;
    const missed = this.missed.get(clientId);
    const late = missed && missed.until > now ? missed.events : {};
    if (late.remove) {
      return "removed";
    }
    const existing = this.members.get(clientId);
    if (existing) {
      existing.socketId = socketId;
      existing.graceUntil = null;
      existing.session = cmd.session;
      existing.muted = cmd.muted || Boolean(existing.pending.mute);
      existing.camera = camera && !existing.pending.camera;
      existing.wantsVideo = wantsVideo;
      return "rejoined";
    }
    if (this.members.size >= this.maxMembers) {
      return "full";
    }
    this.missed.delete(clientId);
    this.members.set(clientId, {
      clientId,
      session: cmd.session,
      muted: cmd.muted || Boolean(late.mute),
      camera: camera && !late.camera,
      wantsVideo,
      joinedAt: now,
      socketId,
      graceUntil: null,
      pending: late,
    });
    return "joined";
  }

  /**
   * A host's mute, camera-off or removal. It's up to the member's own client to act on it, so one that's away gets it
   * when it comes back (`takeModerations`).
   */
  moderate(clientId: string, event: CallModeratedEvent, now: number) {
    const m = this.members.get(clientId);
    if (!m) {
      return;
    }
    const away = m.socketId === null;
    if (event.action === "remove") {
      this.members.delete(clientId);
      if (away) {
        this.keepMissed(clientId, { remove: event }, now);
      }
      return;
    }
    // Nothing to wait for from a connected client that's already muted or has no camera on
    if (away || (event.action === "mute" ? !m.muted : m.camera)) {
      m.pending[event.action] = event;
    }
    if (away) {
      if (event.action === "mute") {
        m.muted = true;
      } else {
        m.camera = false;
      }
    }
  }

  private keepMissed(clientId: string, events: Pending, now: number) {
    for (const [id, m] of this.missed) {
      if (m.until <= now) {
        this.missed.delete(id);
      }
    }
    this.missed.set(clientId, { events, until: now + MISSED_TTL_MS });
  }

  /** What a client that just joined has missed (see `moderate`), once */
  takeModerations(clientId: string): CallModeratedEvent[] {
    const removal = this.missed.get(clientId)?.events.remove;
    if (removal) {
      this.missed.delete(clientId);
      return [removal];
    }
    const m = this.members.get(clientId);
    const events = Object.values(m?.pending ?? {});
    if (m) {
      m.pending = {};
    }
    return events;
  }

  /** Removes a member (leave, removed by an owner, kicked from the room). Returns whether they were in the call. */
  remove(clientId: string): boolean {
    return this.members.delete(clientId);
  }

  /** `leave` from a socket: only the socket that speaks for the member can leave for it */
  leave(clientId: string, socketId: string): boolean {
    const m = this.members.get(clientId);
    if (!m || m.socketId !== socketId) {
      return false;
    }
    return this.members.delete(clientId);
  }

  /** Mute, camera and/or wantsVideo, from the member's own socket. Returns whether anything changed. */
  setState(
    clientId: string,
    socketId: string,
    patch: Omit<CallStatePatch, "action">,
  ): boolean {
    const m = this.members.get(clientId);
    if (!m || m.socketId !== socketId) {
      return false;
    }
    // Their client has said what it does now, so a host's request has arrived
    if (patch.muted !== undefined) {
      delete m.pending.mute;
    }
    if (patch.camera !== undefined) {
      delete m.pending.camera;
    }
    let changed = false;
    for (const key of STATE_FLAGS) {
      const v = patch[key];
      if (v !== undefined && v !== m[key]) {
        m[key] = v;
        changed = true;
      }
    }
    return changed;
  }

  /** The member's socket disconnected: keep them for the grace period. Returns whether anything changed. */
  disconnect(clientId: string, socketId: string, now: number): boolean {
    const m = this.members.get(clientId);
    if (!m || m.socketId !== socketId) {
      return false;
    }
    m.socketId = null;
    m.graceUntil = now + this.graceMs;
    return true;
  }

  /** Removes members whose grace period is over; returns their clientIds */
  expire(now: number): string[] {
    const gone: string[] = [];
    for (const m of this.members.values()) {
      if (m.graceUntil !== null && m.graceUntil <= now) {
        gone.push(m.clientId);
        if (Object.keys(m.pending).length) {
          this.keepMissed(m.clientId, m.pending, now);
        }
      }
    }
    for (const id of gone) {
      this.members.delete(id);
    }
    return gone;
  }

  /** When the next grace period ends, or null */
  nextExpiry(): number | null {
    let next: number | null = null;
    for (const m of this.members.values()) {
      if (m.graceUntil !== null && (next === null || m.graceUntil < next)) {
        next = m.graceUntil;
      }
    }
    return next;
  }

  /** The member's current socket id (null while reconnecting or not a member) */
  socketOf(clientId: string): string | null {
    return this.members.get(clientId)?.socketId ?? null;
  }

  sessionOf(clientId: string): string | null {
    return this.members.get(clientId)?.session ?? null;
  }

  has(clientId: string): boolean {
    return this.members.has(clientId);
  }

  /** Signals only flow between two connected members, from the socket that speaks for the sender */
  canRelay(from: string, fromSocketId: string, to: string): boolean {
    if (from === to) {
      return false;
    }
    const a = this.members.get(from);
    const b = this.members.get(to);
    return Boolean(a && b && a.socketId === fromSocketId && b.socketId);
  }

  get size() {
    return this.members.size;
  }

  /** REC:callState, in join order */
  snapshot(): CallState {
    return {
      members: [...this.members.values()]
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((m) => ({
          clientId: m.clientId,
          session: m.session,
          muted: m.muted,
          camera: m.camera,
          wantsVideo: m.wantsVideo,
          joinedAt: m.joinedAt,
          reconnecting: m.socketId === null,
        })),
    };
  }
}

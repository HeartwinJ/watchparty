// Client for the admin API (server/utils/adminRoutes.ts); invites are created with createInviteLink (utils/auth.ts). Every call throws an AdminError on failure,
// carrying the server's `error` code when it sent one.
import { apiFetch } from "./api";

export class AdminError extends Error {
  status: number;
  code: string | undefined;
  /** Extra fields of the error body (e.g. `limit` for room_limit) */
  body: Record<string, unknown>;
  constructor(status: number, body: Record<string, unknown>) {
    super(
      typeof body.error === "string" ? body.error : `request failed: ${status}`,
    );
    this.status = status;
    this.code = typeof body.error === "string" ? body.error : undefined;
    this.body = body;
  }
}

async function request<T>(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const response = await apiFetch(path, {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(init.body),
        }
      : {}),
  });
  if (response.status === 204) {
    return undefined as T;
  }
  let data: any;
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    throw new AdminError(
      response.status,
      data && typeof data === "object" ? data : {},
    );
  }
  return data as T;
}

export interface AdminUser {
  id: string;
  username: string;
  platformOwner: boolean;
  disabled: boolean;
  createdAt: number;
  roomsHosted: number;
  /** This account's own room limit (0 = none), null = the server's MAX_ROOMS_PER_USER */
  maxRooms: number | null;
  /** The limit that applies to it, null = none */
  roomLimit: number | null;
  lastSeen: number | null;
  online: boolean;
}

export interface AdminInvite {
  id: number;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
  /** Who it's for */
  note: string | null;
}

export interface AdminRoom {
  roomId: string;
  title: string;
  hostUserId: string | null;
  hostUsername: string | null;
  peopleNow: number;
  people: (string | null)[];
  lastUpdateTime: number;
  createdAt: number;
  videosPlayed: number;
  /** Who's in a loaded room (never ghosts) */
  members: AdminRoomMember[];
  /** People in its voice/video call */
  inCall: number;
  /** null when the room isn't loaded */
  passwordEnabled: boolean | null;
  /** Seconds into the current video, and its length when a player reported it */
  position: number | null;
  duration: number | null;
  /** A loaded room's current video as a readable title (never a URL) */
  nowPlaying: { title: string; episode: string | null } | null;
  playing: boolean;
  /** Never deleted for inactivity */
  pinned: boolean;
  /** When the inactivity sweep deletes it, null = never */
  expiresAt: number | null;
}

export interface AdminRoomMember {
  clientId: string;
  name: string | null;
  account: boolean;
  host: boolean;
}

/** GET /admin/overview: the admin page's headline numbers */
export interface AdminOverview {
  accounts: number;
  accountsOnline: number;
  peopleNow: number;
  rooms: number;
  liveRooms: number;
  watchHours7d: number;
  /** The 7 days before those */
  watchHoursPrev7d: number;
  pendingInvites: number;
  /** MAX_ROOMS_PER_USER, null = no limit */
  roomLimit: number | null;
  ghostSpectate: boolean;
  /** ROOM_MAX_IDLE_DAYS, 0 = rooms are never deleted for inactivity */
  maxIdleDays: number;
  /** Size of the database on disk (watchparty.db + its write-ahead log) */
  dbBytes: number;
  /** When the newest backup in $DATA_DIR/backups was written (ms), null = none */
  lastBackupAt: number | null;
}

/** A backup older than this is shown as a warning on the admin page */
export const BACKUP_STALE_MS = 48 * 3_600_000;

export type UsageRange = "7d" | "30d" | "all";
export type UsageGrouping = "room" | "user";

export interface RoomUsageRow {
  roomId: string;
  title: string | null;
  deleted: boolean;
  sessions: number;
  uniqueViewers: number;
  watchHours: number;
  videosPlayed: number;
  peakViewers: number;
  lastActive: number | null;
}

export interface UserUsageRow {
  userId: string | null;
  username: string | null;
  deleted: boolean;
  sessions: number;
  rooms: number;
  watchHours: number;
  videosPlayed: number;
  lastActive: number | null;
}

export interface UsageDay {
  day: string;
  sessions: number;
  watchHours: number;
  videosPlayed: number;
  peakViewers?: number;
}

/** Person-hours in rooms per weekday (Monday first) × hour, in this browser's time zone */
export type Heatmap = number[][];

export interface UsageDetail {
  range: UsageRange;
  days: UsageDay[];
  topTitles: { title: string; plays: number }[];
  deleted: boolean;
  heatmap: Heatmap;
}

export interface UsageTotals {
  watchHours: number;
  sessions: number;
  viewers: number;
  videosPlayed: number;
}

export interface UsageSummary {
  range: UsageRange;
  days: UsageDay[];
  topTitles: { title: string; plays: number }[];
  heatmap: Heatmap;
  totals: UsageTotals;
  /** The same length of time just before; null for all time */
  previous: UsageTotals | null;
}

export type AuditKind =
  | "room.host"
  | "room.password"
  | "room.kick"
  | "room.deleted"
  | "room.pinned"
  | "room.download"
  | "invite.created"
  | "invite.used"
  | "invite.revoked"
  | "user.disabled"
  | "user.enabled"
  | "user.deleted"
  | "user.renamed"
  | "user.roomLimit"
  | "user.signedOut"
  | "user.resetLink"
  | "user.passwordReset"
  | "user.passwordChanged"
  | "login.failed"
  | "login.locked"
  | "join.failed"
  | "join.locked";

export interface AuditEvent {
  id: number;
  at: number;
  kind: AuditKind;
  actor: { id: string; username: string | null } | null;
  roomId: string | null;
  target: { id: string; username: string | null } | null;
  ip: string | null;
  detail: string | null;
}

export interface IpFailures {
  ip: string;
  failures: number;
  logins: number;
  joins: number;
  lockouts: number;
  firstAt: number;
  lastAt: number;
  lockedNow: boolean;
}

export type FailureRange = "24h" | "7d" | "30d";

export interface IntegrationInfo {
  id: string;
  label: string;
  configured: boolean;
  detail: string | null;
  testable: boolean;
}

export interface HealthInfo {
  version: string | null;
  node: string;
  startedAt: number;
  uptimeSec: number;
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    limitBytes: number | null;
  };
  rooms: { loaded: number; stored: number; pinned: number };
  database: { sizeBytes: number; walBytes: number | null };
  backups: {
    present: boolean;
    count: number;
    newestAt: number | null;
    newestBytes: number | null;
  };
  integrations: IntegrationInfo[];
}

export interface IntegrationTestResult {
  ok: boolean;
  ms: number;
  detail: string | null;
}

export const fetchOverview = () => request<AdminOverview>("/admin/overview");

export const fetchUsers = () => request<AdminUser[]>("/admin/users");

export const setUserDisabled = (id: string, disabled: boolean) =>
  updateUser(id, { disabled });

/** PATCH /admin/users/:id: any of disabled, username, maxRooms (null = the default limit, 0 = none) */
export const updateUser = (
  id: string,
  patch: { disabled?: boolean; username?: string; maxRooms?: number | null },
) =>
  request<AdminUser>(`/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  });

/** Logs an account out on every device without disabling it */
export const signOutUser = (id: string) =>
  request<{ disconnected: number }>(
    `/admin/users/${encodeURIComponent(id)}/signout`,
    { method: "POST" },
  );

export const deleteUser = (id: string) =>
  request<{ roomsMoved: number }>(`/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

/** The link is built for this page's origin (like invites), not the API's */
export async function createResetLink(
  id: string,
  origin: string = window.location.origin,
): Promise<{ url: string; expiresAt: number }> {
  const { token, expiresAt } = await request<{
    token: string;
    expiresAt: number;
  }>(`/admin/users/${encodeURIComponent(id)}/reset`, { method: "POST" });
  return { url: `${origin}/reset/${token}`, expiresAt };
}

export const fetchInvites = () => request<AdminInvite[]>("/admin/invites");

export const revokeInvite = (id: number) =>
  request<void>(`/admin/invites/${id}`, { method: "DELETE" });

export const fetchRooms = () => request<AdminRoom[]>("/admin/rooms");

export const deleteRoom = (roomId: string) =>
  request<void>(`/admin/rooms/${encodeURIComponent(roomId)}`, {
    method: "DELETE",
  });

export const deleteRooms = (roomIds: string[]) =>
  request<{ deleted: number; failed: number }>("/admin/rooms/delete", {
    method: "POST",
    body: { roomIds },
  });

export const pinRoom = (roomId: string, pinned: boolean) =>
  request<{ pinned: boolean }>(
    `/admin/rooms/${encodeURIComponent(roomId)}/pin`,
    { method: "POST", body: { pinned } },
  );

export const kickFromRoom = (roomId: string, clientId: string) =>
  request<void>(`/admin/rooms/${encodeURIComponent(roomId)}/kick`, {
    method: "POST",
    body: { clientId },
  });

export const setRoomPassword = (roomId: string, enabled: boolean) =>
  request<{ enabled: boolean }>(
    `/admin/rooms/${encodeURIComponent(roomId)}/password`,
    { method: "POST", body: { enabled } },
  );

export const fetchActivity = (
  opts: { before?: number; kinds?: AuditKind[]; limit?: number } = {},
) => {
  const q = new URLSearchParams({ limit: String(opts.limit ?? 100) });
  if (opts.before !== undefined) {
    q.set("before", String(opts.before));
  }
  if (opts.kinds?.length) {
    q.set("kinds", opts.kinds.join(","));
  }
  return request<{ events: AuditEvent[]; more: boolean }>(
    `/admin/activity?${q}`,
  );
};

export const fetchFailures = (range: FailureRange) =>
  request<{ range: FailureRange; rows: IpFailures[] }>(
    `/admin/activity/failures?range=${range}`,
  );

export const fetchHealth = () => request<HealthInfo>("/admin/health");

export const testIntegration = (id: string) =>
  request<IntegrationTestResult>(
    `/admin/health/test/${encodeURIComponent(id)}`,
    { method: "POST" },
  );

/** This browser's offset for the heatmaps (getTimezoneOffset, minutes) */
const tz = () => new Date().getTimezoneOffset();

export const fetchUsageSummary = (range: UsageRange) =>
  request<UsageSummary>(`/admin/usage/summary?range=${range}&tz=${tz()}`);

export const transferHost = (roomId: string, userId: string, force = false) =>
  request<{ hostUserId: string }>(
    `/admin/rooms/${encodeURIComponent(roomId)}/host`,
    { method: "POST", body: { userId, force } },
  );

export async function fetchUsage(
  range: UsageRange,
  by: "room",
): Promise<RoomUsageRow[]>;
export async function fetchUsage(
  range: UsageRange,
  by: "user",
): Promise<UserUsageRow[]>;
export async function fetchUsage(range: UsageRange, by: UsageGrouping) {
  const data = await request<{ rows: unknown[] }>(
    `/admin/usage?range=${range}&by=${by}`,
  );
  return data.rows;
}

/** One room's or account's daily series (`userId` null = viewers without an account) */
export function fetchUsageDetail(
  target: { roomId: string } | { userId: string | null },
  range: UsageRange,
) {
  const path =
    "roomId" in target
      ? `/admin/usage/room/${encodeURIComponent(target.roomId)}`
      : `/admin/usage/user/${encodeURIComponent(target.userId ?? "anonymous")}`;
  return request<UsageDetail>(`${path}?range=${range}&tz=${tz()}`);
}

// --- Password reset page (public) ---

export type ResetLinkState = "valid" | "not_found" | "used" | "expired";

/** GET /passwordReset/:token: whether the link works, and for whom */
export async function fetchResetLink(
  token: string,
): Promise<
  { state: ResetLinkState; username?: string } | { state: "rate_limited" }
> {
  const response = await apiFetch(
    `/passwordReset/${encodeURIComponent(token)}`,
    undefined,
    { ignoreUnauthorized: true },
  );
  if (response.status === 429) {
    return { state: "rate_limited" };
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) {
    return { state: "valid", username: String(data?.username ?? "") };
  }
  if (response.status === 404) {
    const state = data?.state;
    return {
      state: state === "used" || state === "expired" ? state : "not_found",
    };
  }
  throw new Error(`reset link ${response.status}`);
}

/** POST /passwordReset/:token */
export async function redeemResetLink(
  token: string,
  password: string,
): Promise<
  "ok" | "invalid_password" | "invalid_link" | "rate_limited" | "error"
> {
  let response: Response;
  try {
    response = await apiFetch(
      `/passwordReset/${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      },
      { ignoreUnauthorized: true },
    );
  } catch {
    return "error";
  }
  if (response.ok) {
    return "ok";
  }
  switch (response.status) {
    case 400:
      return "invalid_password";
    case 404:
      return "invalid_link";
    case 429:
      return "rate_limited";
  }
  return "error";
}

// --- Formatting ---

/** "Just now", "5 min ago", "3 h ago", "Yesterday", "2 days ago", or a date ("Dec 3") after a month */
export function formatAgo(ms: number | null, now = Date.now()): string {
  if (ms == null) {
    return "Never";
  }
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) {
    return "Just now";
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)} min ago`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)} h ago`;
  }
  const days = Math.floor(diff / 86_400_000);
  if (days < 30) {
    return days === 1 ? "Yesterday" : `${days} days ago`;
  }
  return formatDate(ms, now);
}

/** A file size: "0 B", "512 B", "4.2 KB", "12.4 MB", "1.1 GB" (1 KB = 1024 B) */
export function formatBytes(bytes: number): string {
  if (!(bytes > 0)) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0
    ? `${Math.round(value)} B`
    : `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Watch time from hours: "0 min", "< 1 min", "45 min", "3 h 20 min", "12 h" */
export function formatDuration(hours: number): string {
  if (!(hours > 0)) {
    return "0 min";
  }
  const minutes = Math.round(hours * 60);
  if (minutes < 1) {
    return "< 1 min";
  }
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  // Minutes stop mattering once it's many hours
  return m && h < 10 ? `${h} h ${m} min` : `${Math.round(minutes / 60)} h`;
}

/** A short date: "Dec 3", or "Dec 3, 2025" in another year */
export function formatDate(ms: number, now = Date.now()): string {
  const date = new Date(ms);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date(now).getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}

/** How long until `ms`: "in 5 min", "in 3 h", "tomorrow", "in 6 days" ("now" once it's passed) */
export function formatUntil(ms: number, now = Date.now()): string {
  const diff = ms - now;
  if (diff <= 0) {
    return "now";
  }
  if (diff < 3_600_000) {
    return `in ${Math.max(1, Math.round(diff / 60_000))} min`;
  }
  if (diff < 86_400_000) {
    return `in ${Math.round(diff / 3_600_000)} h`;
  }
  const days = Math.round(diff / 86_400_000);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

/** Uptime: "45 s", "12 min", "3 h 20 min", "4 days 2 h" */
export function formatUptime(seconds: number): string {
  if (seconds < 60) {
    return `${Math.floor(seconds)} s`;
  }
  const m = Math.floor(seconds / 60);
  if (m < 60) {
    return `${m} min`;
  }
  const h = Math.floor(m / 60);
  if (h < 24) {
    return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  }
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"}${h % 24 ? ` ${h % 24} h` : ""}`;
}

/** A video position: "4:05", "1:02:03" */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Change against a previous value: "+20 %", "−5 %", "new" (from 0), null when both are 0 */
export function formatChange(now: number, before: number): string | null {
  if (before <= 0) {
    return now > 0 ? "new" : null;
  }
  const pct = Math.round(((now - before) / before) * 100);
  return pct === 0 ? "±0 %" : `${pct > 0 ? "+" : "−"}${Math.abs(pct)} %`;
}

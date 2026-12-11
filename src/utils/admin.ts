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
  lastSeen: number | null;
  online: boolean;
}

export interface AdminInvite {
  id: number;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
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
  /** A loaded room's current video as a readable title (never a URL) */
  nowPlaying: { title: string; episode: string | null } | null;
  playing: boolean;
}

/** GET /admin/overview: the admin page's headline numbers */
export interface AdminOverview {
  accounts: number;
  accountsOnline: number;
  peopleNow: number;
  rooms: number;
  liveRooms: number;
  watchHours7d: number;
  pendingInvites: number;
  /** MAX_ROOMS_PER_USER, null = no limit */
  roomLimit: number | null;
  ghostSpectate: boolean;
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

export interface UsageDetail {
  range: UsageRange;
  days: UsageDay[];
  topTitles: { title: string; plays: number }[];
  deleted: boolean;
}

export const fetchOverview = () => request<AdminOverview>("/admin/overview");

export const fetchUsers = () => request<AdminUser[]>("/admin/users");

export const setUserDisabled = (id: string, disabled: boolean) =>
  request<AdminUser>(`/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { disabled },
  });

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
  return request<UsageDetail>(`${path}?range=${range}`);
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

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
}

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

/** "just now", "5 min ago", "3 h ago", "2 days ago", or a date */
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
  return new Date(ms).toLocaleDateString();
}

/** Watch hours: "0", "0.5 h", "12 h" */
export function formatHours(hours: number): string {
  if (!hours) {
    return "0";
  }
  return `${hours < 10 ? Math.round(hours * 10) / 10 : Math.round(hours)} h`;
}

// Client for the Account dialog's routes (server/utils/auth.ts): GET /account, POST /account/password and
// POST /account/signOutOthers. Accounts only; open mode answers 409 open_mode.
import { apiFetch, notifyUnauthorized } from "./api";

export interface AccountInfo {
  id: string;
  username: string;
  platformOwner: boolean;
  /** When the account was created (ms) */
  createdAt: number;
}

/** GET /account. Throws on failure (a 401 also sends the app to the login). */
export async function fetchAccount(): Promise<AccountInfo> {
  const response = await apiFetch("/account");
  if (!response.ok) {
    throw new Error(`GET /account failed: ${response.status}`);
  }
  const data = await response.json();
  return {
    id: String(data?.id ?? ""),
    username: String(data?.username ?? ""),
    platformOwner: data?.platformOwner === true,
    createdAt: Number(data?.createdAt) || 0,
  };
}

export type ChangePasswordResult =
  | { result: "ok" }
  /** The current password was wrong */
  | { result: "invalid_credentials" }
  /** The new password is too short (or too long) */
  | { result: "invalid_password" }
  /** The platform owner's password is ADMIN_PASSWORD */
  | { result: "platform_owner" }
  | { result: "rate_limited"; retryAfterSec: number }
  | { result: "error" };

/**
 * POST /account/password. On success the server signs every other device out and gives this browser a new session
 * cookie. A wrong current password is a 401 too, so 401s are told apart by their `error` code: only a dead session
 * sends the app to the login.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<ChangePasswordResult> {
  let response: Response;
  try {
    response = await apiFetch(
      "/account/password",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      },
      { ignoreUnauthorized: true },
    );
  } catch {
    return { result: "error" };
  }
  if (response.ok) {
    return { result: "ok" };
  }
  let body: any = {};
  try {
    body = await response.json();
  } catch {
    // Not JSON
  }
  const code = typeof body?.error === "string" ? body.error : "";
  if (response.status === 401) {
    if (code === "invalid_credentials") {
      return { result: "invalid_credentials" };
    }
    notifyUnauthorized();
    return { result: "error" };
  }
  if (code === "invalid_password" || code === "platform_owner") {
    return { result: code };
  }
  if (response.status === 429) {
    const n = Number(body?.retryAfter ?? response.headers.get("Retry-After"));
    return {
      result: "rate_limited",
      retryAfterSec: Number.isFinite(n) && n > 0 ? Math.ceil(n) : 60,
    };
  }
  return { result: "error" };
}

/** POST /account/signOutOthers: every other device is signed out, this one stays. False on failure. */
export async function signOutOtherDevices(): Promise<boolean> {
  try {
    const response = await apiFetch("/account/signOutOthers", {
      method: "POST",
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** "Member since March 4, 2025" */
export function formatMemberSince(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

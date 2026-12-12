import { afterEach, describe, expect, it, vi } from "vitest";
import { onUnauthorized } from "./api";
import {
  changePassword,
  fetchAccount,
  formatMemberSince,
  signOutOtherDevices,
} from "./account";

const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers });
const stubFetch = (impl: () => Response | Promise<Response>) => {
  const fn = vi.fn(async () => impl());
  vi.stubGlobal("fetch", fn);
  return fn;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("account client", () => {
  it("fetches the account", async () => {
    stubFetch(() =>
      json({ id: "u1", username: "sam", platformOwner: false, createdAt: 5 }),
    );
    expect(await fetchAccount()).toEqual({
      id: "u1",
      username: "sam",
      platformOwner: false,
      createdAt: 5,
    });
    stubFetch(() => json({}, 500));
    await expect(fetchAccount()).rejects.toThrow("500");
    stubFetch(() => json({}));
    expect(await fetchAccount()).toEqual({
      id: "",
      username: "",
      platformOwner: false,
      createdAt: 0,
    });
  });

  it("changes the password and maps every answer", async () => {
    const fetch = stubFetch(() => new Response(null, { status: 204 }));
    expect(await changePassword("old-one", "new-password")).toEqual({
      result: "ok",
    });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.credentials).toBe("include");
    expect(JSON.parse(String(init.body))).toEqual({
      currentPassword: "old-one",
      newPassword: "new-password",
    });

    const unauthorized = vi.fn();
    const off = onUnauthorized(unauthorized);
    stubFetch(() => json({ error: "invalid_credentials" }, 401));
    expect((await changePassword("a", "b")).result).toBe("invalid_credentials");
    // A wrong password isn't a dead session
    expect(unauthorized).not.toHaveBeenCalled();
    stubFetch(() => json({ error: "unauthorized" }, 401));
    expect((await changePassword("a", "b")).result).toBe("error");
    expect(unauthorized).toHaveBeenCalledTimes(1);
    off();

    stubFetch(() => json({ error: "invalid_password" }, 400));
    expect((await changePassword("a", "b")).result).toBe("invalid_password");
    stubFetch(() => json({ error: "platform_owner" }, 409));
    expect((await changePassword("a", "b")).result).toBe("platform_owner");
    stubFetch(() => json({ error: "rate_limited", retryAfter: 90.5 }, 429));
    expect(await changePassword("a", "b")).toEqual({
      result: "rate_limited",
      retryAfterSec: 91,
    });
    stubFetch(() => new Response("nope", { status: 429 }));
    expect(await changePassword("a", "b")).toEqual({
      result: "rate_limited",
      retryAfterSec: 60,
    });
    stubFetch(() => new Response("oops", { status: 500 }));
    expect((await changePassword("a", "b")).result).toBe("error");
    stubFetch(() => Promise.reject(new Error("offline")));
    expect((await changePassword("a", "b")).result).toBe("error");
  });

  it("signs out other devices", async () => {
    stubFetch(() => new Response(null, { status: 204 }));
    expect(await signOutOtherDevices()).toBe(true);
    stubFetch(() => json({}, 500));
    expect(await signOutOtherDevices()).toBe(false);
    stubFetch(() => Promise.reject(new Error("offline")));
    expect(await signOutOtherDevices()).toBe(false);
  });

  it("formats the member-since date with the year", () => {
    expect(formatMemberSince(Date.UTC(2025, 2, 4, 12))).toMatch(/2025/);
  });
});

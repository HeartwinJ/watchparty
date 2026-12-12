import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (url: string, init?: RequestInit) => Response;
let handler: Handler;
const apiFetch = vi.fn(async (url: string, init?: RequestInit) =>
  handler(url, init),
);
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));
const toast = vi.fn();
vi.mock("../App/ui/toast", () => ({
  toast: (...args: unknown[]) => toast(...args),
}));

const { AccountModal } = await import("./AccountModal");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const member = {
  id: "u1",
  username: "sam",
  platformOwner: false,
  createdAt: Date.UTC(2025, 2, 4, 12),
};

let account: Record<string, unknown> | null;
let postResponse: () => Response;
beforeEach(() => {
  account = member;
  postResponse = () => new Response(null, { status: 204 });
  handler = (url, init) =>
    init?.method === "POST"
      ? postResponse()
      : account
        ? json(account)
        : json({}, 500);
  apiFetch.mockClear();
  toast.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const renderModal = () =>
  render(
    <MantineProvider env="test">
      <AccountModal opened onClose={() => {}} />
    </MantineProvider>,
  );

const fill = (current: string, next: string, confirm = next) => {
  fireEvent.change(screen.getByLabelText("Current password"), {
    target: { value: current },
  });
  fireEvent.change(screen.getByLabelText(/^New password/), {
    target: { value: next },
  });
  fireEvent.change(screen.getByLabelText("Repeat the new password"), {
    target: { value: confirm },
  });
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));
};
const posts = () =>
  apiFetch.mock.calls.filter(([, init]) => init?.method === "POST");

describe("AccountModal", () => {
  it("shows the username and member-since date; a member gets the password form", async () => {
    renderModal();
    expect(await screen.findByText("sam")).toBeTruthy();
    expect(screen.getByText(/Member since .*2025/)).toBeTruthy();
    expect(screen.queryByText("Instance owner")).toBeNull();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
  });

  it("the instance owner is told ADMIN_PASSWORD sets their password, with no form", async () => {
    account = { ...member, platformOwner: true };
    renderModal();
    expect(await screen.findByText("Instance owner")).toBeTruthy();
    expect(screen.getByText("ADMIN_PASSWORD")).toBeTruthy();
    expect(screen.queryByLabelText("Current password")).toBeNull();
    // Signing out other devices is still there
    expect(
      screen.getByRole("button", { name: "Sign out other devices" }),
    ).toBeTruthy();
  });

  it("checks the fields before sending", async () => {
    renderModal();
    await screen.findByText("sam");
    fill("", "long-enough");
    expect(screen.getByText("Enter your current password.")).toBeTruthy();
    fill("old-password", "short");
    expect(screen.getByText(/at least 8 characters\./)).toBeTruthy();
    fill("old-password", "long-enough", "different!");
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it("changes the password, then clears the form", async () => {
    renderModal();
    await screen.findByText("sam");
    fill("old-password", "long-enough");
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0]).toMatch(/Password changed/);
    const [url, init] = posts()[0];
    expect(url).toBe("/account/password");
    expect(JSON.parse(String(init!.body))).toEqual({
      currentPassword: "old-password",
      newPassword: "long-enough",
    });
    expect(
      (screen.getByLabelText("Current password") as HTMLInputElement).value,
    ).toBe("");
  });

  it("shows server refusals next to the field", async () => {
    renderModal();
    await screen.findByText("sam");
    postResponse = () => json({ error: "invalid_credentials" }, 401);
    fill("wrong-password", "long-enough");
    expect(
      await screen.findByText("That isn't your current password."),
    ).toBeTruthy();
    postResponse = () => json({ error: "rate_limited", retryAfter: 300 }, 429);
    fill("wrong-password", "long-enough");
    expect(await screen.findByText(/Too many tries. Wait 5 min/)).toBeTruthy();
    postResponse = () => json({ error: "invalid_password" }, 400);
    fill("old-password", "long-enough");
    expect(await screen.findByText(/at least 8 characters\./)).toBeTruthy();
    postResponse = () => json({ error: "platform_owner" }, 409);
    fill("old-password", "long-enough");
    expect(
      await screen.findByText(/set by ADMIN_PASSWORD on the server\./),
    ).toBeTruthy();
    postResponse = () => json({}, 500);
    fill("old-password", "long-enough");
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Couldn't change your password. Try again.",
        { tone: "danger" },
      ),
    );
  });

  it("signs out other devices after a confirmation", async () => {
    renderModal();
    await screen.findByText("sam");
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(posts()).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    postResponse = () => json({}, 500);
    fireEvent.click(screen.getByRole("button", { name: "Sign them out" }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][1]).toEqual({ tone: "danger" });
    postResponse = () => new Response(null, { status: 204 });
    fireEvent.click(screen.getByRole("button", { name: "Sign them out" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith("Signed out on every other device.", {
        tone: "success",
      }),
    );
    expect(posts().map(([url]) => url)).toEqual([
      "/account/signOutOthers",
      "/account/signOutOthers",
    ]);
    expect(
      screen.getByRole("button", { name: "Sign out other devices" }),
    ).toBeTruthy();
  });

  it("offers a retry when the account can't be loaded", async () => {
    account = null;
    renderModal();
    const retry = await screen.findByRole("button", { name: "Try again" });
    account = member;
    fireEvent.click(retry);
    expect(await screen.findByText("sam")).toBeTruthy();
  });
});

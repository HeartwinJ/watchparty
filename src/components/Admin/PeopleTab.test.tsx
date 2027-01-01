// People: accounts, invites, reset links, room limits, disabling and deleting.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  toastMock,
  copyText,
  Admin,
  json,
  NOW,
  routes,
  renderWith,
  calls,
  openMenu,
  bodyOf,
  row,
  OVERVIEW,
  USERS,
} from "../../test/adminPage";

describe("People", () => {
  it("lists accounts as a table with their state, rooms and own limits", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("alex")).toBeTruthy();
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(within(row("sam")).getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("Online now")).toBeTruthy();
    expect(screen.getByText("Not seen yet")).toBeTruthy();
    expect(within(row("boss")).getByText("2 min ago")).toBeTruthy();
    expect(within(row("boss")).getByText("2 rooms")).toBeTruthy();
    expect(
      within(row("alex")).getByText("3 of 3 rooms").getAttribute("data-full"),
    ).not.toBeNull();
    expect(within(row("sam")).getByText(/0 of 5 rooms/)).toBeTruthy();
    expect(within(row("sam")).getByText("Own limit")).toBeTruthy();
    // Owner first, disabled last
    const names = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent ?? "");
    expect(names[0]).toMatch(/boss/);
    expect(names[names.length - 1]).toMatch(/sam/);
    expect(screen.queryByLabelText("Manage boss")).toBeNull();
  });

  it("filters and searches accounts", async () => {
    renderWith(<Admin />);
    await screen.findByText("alex");
    fireEvent.click(screen.getByText("Online"));
    expect(screen.queryByText("sam")).toBeNull();
    expect(screen.getByText("alex")).toBeTruthy();
    fireEvent.click(
      screen.getByText("Disabled", { selector: "label *, label" }),
    );
    expect(screen.queryByText("alex")).toBeNull();
    fireEvent.click(screen.getByText("All"));
    fireEvent.change(screen.getByLabelText("Find someone"), {
      target: { value: "BO" },
    });
    expect(row("boss")).toBeTruthy();
    expect(screen.queryByText("alex")).toBeNull();
    fireEvent.change(screen.getByLabelText("Find someone"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("Nobody matches.")).toBeTruthy();
  });

  it("shows open invites with their notes, and the rest behind a toggle", async () => {
    renderWith(<Admin />);
    const invites = await screen.findByRole("region", { name: "Invites" });
    expect(await within(invites).findByText("For Grandma")).toBeTruthy();
    expect(within(invites).getByText("Invite link")).toBeTruthy();
    expect(within(invites).getByText(/· expires tomorrow$/)).toBeTruthy();
    expect(within(invites).getAllByText("Revoke")).toHaveLength(2);
    expect(within(invites).queryByText("Used by alex")).toBeNull();
    fireEvent.click(within(invites).getByText(/Show used and expired invites/));
    expect(within(invites).getByText("Used by alex")).toBeTruthy();
    expect(within(invites).getByText(/For Alex · Made/)).toBeTruthy();
    expect(within(invites).getByText("Expired")).toBeTruthy();
    expect(within(invites).getByText("Used by a deleted account")).toBeTruthy();
    fireEvent.click(within(invites).getByText(/Hide used and expired invites/));
    expect(within(invites).queryByText("Used by alex")).toBeNull();
  });

  it("creates an invite with a note and expiry, copies it and shows the link", async () => {
    routes["POST /admin/invites"] = () =>
      json({ id: 9, token: "abc", expiresAt: NOW });
    renderWith(<Admin />);
    fireEvent.change(await screen.findByLabelText("Who's it for?"), {
      target: { value: "  Sam " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Invite someone" }));
    expect(
      await screen.findByDisplayValue(`${window.location.origin}/invite/abc`),
    ).toBeTruthy();
    expect(bodyOf("POST", "/admin/invites")).toEqual({
      note: "Sam",
      expiresInDays: 7,
    });
    expect(screen.getByText(/expires in 7 days/)).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith(
      `${window.location.origin}/invite/abc`,
      "Link",
    );
    await waitFor(() =>
      expect(calls("GET", "/admin/invites").length).toBeGreaterThan(1),
    );
    fireEvent.click(screen.getByText("Done"));
    // Without a note, only the expiry
    fireEvent.click(screen.getByRole("button", { name: "Invite someone" }));
    await waitFor(() =>
      expect(calls("POST", "/admin/invites")).toHaveLength(2),
    );
    expect(bodyOf("POST", "/admin/invites")).toEqual({ expiresInDays: 7 });
  });

  it("says when an invite couldn't be made, and has no invites in open mode", async () => {
    routes["POST /admin/invites"] = () => json({ error: "x" }, 500);
    renderWith(<Admin />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite someone" }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't create an invite. Try again.",
        expect.anything(),
      ),
    );
    cleanup();
    renderWith(<Admin />, { authRequired: false });
    expect(await screen.findByText(/Accounts are off/)).toBeTruthy();
    expect(screen.getByText(/Invites need accounts/)).toBeTruthy();
    expect(screen.queryByText("Invite someone")).toBeNull();
  });

  it("revokes an open invite after confirming", async () => {
    routes["DELETE /admin/invites/1"] = () =>
      new Response(null, { status: 204 });
    renderWith(<Admin />);
    fireEvent.click((await screen.findAllByText("Revoke"))[0]);
    const dialog = await screen.findByRole("dialog", {
      name: "Revoke this invite?",
    });
    fireEvent.click(within(dialog).getByText("Revoke invite"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Invite revoked. Its link no longer works.",
        expect.anything(),
      ),
    );
    expect(calls("DELETE", "/admin/invites/1")).toHaveLength(1);
    // The list is asked for again (the page may refresh it itself meanwhile too)
    expect(calls("GET", "/admin/invites").length).toBeGreaterThan(1);
    routes["DELETE /admin/invites/1"] = () => json({}, 500);
    fireEvent.click(screen.getAllByText("Revoke")[0]);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Revoke invite"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't revoke the invite. Try again.",
        expect.anything(),
      ),
    );
  });

  it("says when there are no open invites, and offers a retry when they don't load", async () => {
    routes["GET /admin/invites"] = () => json([]);
    renderWith(<Admin />);
    expect(await screen.findByText("No open invites.")).toBeTruthy();
    cleanup();
    routes["GET /admin/invites"] = () => json({}, 500);
    renderWith(<Admin />);
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });

  it("makes a password reset link", async () => {
    routes["POST /admin/users/u1/reset"] = () =>
      json({ token: "tok", expiresAt: NOW });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Password reset link"));
    expect(
      await screen.findByDisplayValue(`${window.location.origin}/reset/tok`),
    ).toBeTruthy();
    expect(screen.getByText("Password reset for alex")).toBeTruthy();
    routes["POST /admin/users/u1/reset"] = () => json({}, 500);
    fireEvent.click(screen.getByText("Done"));
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Password reset link"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't make a reset link. Try again.",
        expect.anything(),
      ),
    );
  });

  it("disables after confirming, and enables right away", async () => {
    routes["PATCH /admin/users/u1"] = () => json({});
    routes["PATCH /admin/users/u2"] = () => json({});
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Disable"));
    const dialog = await screen.findByRole("dialog", {
      name: "Disable alex?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ disabled: true }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "alex is disabled and was logged out",
      expect.anything(),
    );
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u2")).toEqual({ disabled: false }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "sam can log in again",
      expect.anything(),
    );
    routes["PATCH /admin/users/u2"] = () => json({}, 500);
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Enable"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't enable the account. Try again.",
        expect.anything(),
      ),
    );
  });

  it("deletes an account after confirming", async () => {
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 2 });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    const dialog = await screen.findByRole("dialog", { name: "Delete alex?" });
    fireEvent.click(within(dialog).getByText("Delete account"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex deleted. Their 2 rooms are yours now.",
        expect.anything(),
      ),
    );
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 1 });
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex deleted. Their room is yours now.",
        expect.anything(),
      ),
    );
    routes["DELETE /admin/users/u1"] = () => json({ roomsMoved: 0 });
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith("alex deleted", expect.anything()),
    );
    routes["DELETE /admin/users/u1"] = () => json({}, 500);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Delete account"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete account"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the account. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
  });

  it("logs an account out everywhere after confirming", async () => {
    routes["POST /admin/users/u1/signout"] = () => json({ disconnected: 2 });
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Log out everywhere"));
    const dialog = await screen.findByRole("dialog", {
      name: "Log alex out everywhere?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Log out" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex was logged out on every device",
        expect.anything(),
      ),
    );
    routes["POST /admin/users/u1/signout"] = () => json({}, 500);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Log out everywhere"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Log out",
      }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't log them out. Try again.",
        expect.anything(),
      ),
    );
  });

  it("renames an account, checking the name and saying when it's taken", async () => {
    routes["PATCH /admin/users/u1"] = () =>
      json({ error: "username_taken" }, 409);
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Rename"));
    const dialog = await screen.findByRole("dialog", { name: "Rename alex" });
    const input = within(dialog).getByLabelText("Username");
    expect((input as HTMLInputElement).value).toBe("alex");
    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(
      await within(dialog).findByText("3–32 letters, digits, _ . or -"),
    ).toBeTruthy();
    expect(calls("PATCH", "/admin/users/u1")).toHaveLength(0);
    fireEvent.change(input, { target: { value: "sam" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    expect(
      await within(dialog).findByText("Someone already has that name."),
    ).toBeTruthy();
    routes["PATCH /admin/users/u1"] = () => json({}, 500);
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't rename the account. Try again.",
        expect.anything(),
      ),
    );
    routes["PATCH /admin/users/u1"] = () => json({});
    fireEvent.change(input, { target: { value: " alexis " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex is now alexis",
        expect.anything(),
      ),
    );
    expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ username: "alexis" });
    // Opened again, it starts from their name; Cancel closes it
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Rename"));
    const again = await screen.findByRole("dialog", { name: "Rename alex" });
    expect(
      (within(again).getByLabelText("Username") as HTMLInputElement).value,
    ).toBe("alex");
    fireEvent.click(within(again).getByText("Cancel"));
  });

  it("sets an account's own room limit", async () => {
    routes["PATCH /admin/users/u1"] = () => json({});
    routes["PATCH /admin/users/u2"] = () => json({});
    renderWith(<Admin />);
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    let dialog = await screen.findByRole("dialog", {
      name: "Room limit for alex",
    });
    expect(within(dialog).getByText(/They host 3 now/)).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Custom"));
    fireEvent.change(within(dialog).getByLabelText("Rooms they can host"), {
      target: { value: "8" },
    });
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ maxRooms: 8 }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Room limit for alex saved",
      expect.anything(),
    );
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for alex" });
    fireEvent.click(within(dialog).getByText("No limit"));
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u1")).toEqual({ maxRooms: 0 }),
    );
    // sam has an own limit: back to the default
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for sam" });
    expect(
      (within(dialog).getByLabelText("Rooms they can host") as HTMLInputElement)
        .value,
    ).toBe("5");
    fireEvent.click(within(dialog).getByText("Default (3)"));
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(bodyOf("PATCH", "/admin/users/u2")).toEqual({ maxRooms: null }),
    );
    routes["PATCH /admin/users/u2"] = () => json({}, 500);
    await openMenu("Manage sam");
    fireEvent.click(await screen.findByText("Room limit"));
    dialog = await screen.findByRole("dialog", { name: "Room limit for sam" });
    fireEvent.click(within(dialog).getByText("Save"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't change the room limit. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByText("Cancel"));
  });

  it("shows no default limit when there's none", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, roomLimit: null });
    routes["GET /admin/users"] = () =>
      json([{ ...USERS[1], roomLimit: null, maxRooms: 0 }]);
    renderWith(<Admin />);
    expect(await screen.findByText("3 rooms")).toBeTruthy();
    await openMenu("Manage alex");
    fireEvent.click(await screen.findByText("Room limit"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Default (none)")).toBeTruthy();
  });

  it("offers a retry when the accounts don't load", async () => {
    routes["GET /admin/users"] = () => json({}, 500);
    renderWith(<Admin />);
    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => expect(calls("GET", "/admin/users")).toHaveLength(2));
  });
});

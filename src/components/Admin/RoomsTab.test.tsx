// Rooms: live first, opening and ghost spectating, host transfer with the room limit, pinning and deleting.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  navigate,
  toastMock,
  json,
  NOW,
  ROOMS,
  routes,
  openMenu,
  showTab,
  bodyOf,
  row,
  OVERVIEW,
} from "../../test/adminPage";

describe("Rooms", () => {
  it("shows live rooms with who's there, the call, the password and how far along", async () => {
    await showTab("Rooms");
    const live = await screen.findByRole("region", { name: "Live now" });
    const card = within(live).getByRole("article", { name: "Movie night" });
    expect(within(card).getByText("Hosted by boss")).toBeTruthy();
    expect(within(card).getByText("Severance")).toBeTruthy();
    expect(within(card).getByText(/S02E04/)).toBeTruthy();
    expect(within(card).getByLabelText("Playing")).toBeTruthy();
    expect(within(card).getByText("1:05 / 1:00:00")).toBeTruthy();
    expect(within(card).getByText("2 in the call")).toBeTruthy();
    expect(within(card).getByText("Alex")).toBeTruthy();
    expect(within(card).getByText("Host")).toBeTruthy();
    expect(within(card).getByText("Someone")).toBeTruthy();
    expect(within(card).getByText("Guest")).toBeTruthy();
    expect(
      (
        within(card).getByLabelText(
          "Room password for Movie night",
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(screen.queryByText("Inspect")).toBeNull();
    fireEvent.click(within(card).getByText("Open"));
    expect(navigate).toHaveBeenCalledWith("/watch/busy-room");
  });

  it("turns a live room's password off and on", async () => {
    routes["POST /admin/rooms/busy-room/password"] = () =>
      json({ enabled: false });
    await showTab("Rooms");
    fireEvent.click(
      await screen.findByLabelText("Room password for Movie night"),
    );
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/busy-room/password")).toEqual({
        enabled: false,
      }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Password off for Movie night",
      expect.anything(),
    );
    routes["GET /admin/rooms"] = () =>
      json([{ ...ROOMS[0], passwordEnabled: false }]);
    routes["POST /admin/rooms/busy-room/password"] = () => json({}, 500);
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(
        (
          screen.getByLabelText(
            "Room password for Movie night",
          ) as HTMLInputElement
        ).checked,
      ).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't turn the password on. Try again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/busy-room/password"] = () =>
      json({ enabled: true });
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Password on for Movie night. Guests without an account need it again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/busy-room/password"] = () => json({}, 500);
    routes["GET /admin/rooms"] = () => json(ROOMS);
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(
        (
          screen.getByLabelText(
            "Room password for Movie night",
          ) as HTMLInputElement
        ).checked,
      ).toBe(true),
    );
    fireEvent.click(screen.getByLabelText("Room password for Movie night"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't turn the password off. Try again.",
        expect.anything(),
      ),
    );
  });

  it("removes someone from a live room after confirming", async () => {
    routes["POST /admin/rooms/busy-room/kick"] = () =>
      new Response(null, { status: 204 });
    await showTab("Rooms");
    fireEvent.click(
      await screen.findByLabelText("Remove Alex from Movie night"),
    );
    let dialog = await screen.findByRole("dialog", { name: "Remove Alex?" });
    expect(within(dialog).getByText(/until its password changes/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/busy-room/kick")).toEqual({
        clientId: "c1",
      }),
    );
    expect(toastMock).toHaveBeenCalledWith(
      "Alex left Movie night",
      expect.anything(),
    );
    routes["POST /admin/rooms/busy-room/kick"] = () => json({}, 500);
    fireEvent.click(screen.getByLabelText("Remove them from Movie night"));
    dialog = await screen.findByRole("dialog", { name: "Remove them?" });
    expect(within(dialog).getByText(/from this browser/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't remove them. Try again.",
        expect.anything(),
      ),
    );
  });

  it("shows paused rooms, nothing playing, rooms without positions, and when nobody's in", async () => {
    routes["GET /admin/rooms"] = () =>
      json([
        { ...ROOMS[0], playing: false, duration: null },
        {
          ...ROOMS[0],
          roomId: "b",
          title: "B",
          nowPlaying: null,
          inCall: 0,
          passwordEnabled: null,
          members: [],
          people: ["Pat"],
        },
        { ...ROOMS[0], roomId: "c", title: "C", position: null },
        ROOMS[1],
      ]);
    await showTab("Rooms");
    expect(await screen.findByLabelText("Paused")).toBeTruthy();
    expect(screen.getByText("1:05")).toBeTruthy();
    expect(screen.getByText("Nothing playing")).toBeTruthy();
    // A room whose roster isn't loaded falls back to the names, without actions
    expect(screen.getByText("Pat")).toBeTruthy();
    expect(screen.queryByLabelText("Remove Pat from B")).toBeNull();
    cleanup();
    routes["GET /admin/rooms"] = () => json([ROOMS[1]]);
    await showTab("Rooms");
    expect(
      await screen.findByText("Nobody is in a room right now."),
    ).toBeTruthy();
    cleanup();
    routes["GET /admin/rooms"] = () => json([]);
    await showTab("Rooms");
    expect(await screen.findByText("No rooms yet.")).toBeTruthy();
  });

  it("lists every room with its activity and when it would be cleaned up", async () => {
    await showTab("Rooms");
    const all = await screen.findByRole("region", { name: "All rooms" });
    expect(within(all).getByText("2 people now")).toBeTruthy();
    const quiet = row("Quiet room");
    expect(within(quiet).getByText("No host")).toBeTruthy();
    expect(within(quiet).getByText("2 h ago")).toBeTruthy();
    expect(
      within(quiet).getByText("Deleted in 2 days").getAttribute("data-warn"),
    ).not.toBeNull();
    const kept = row("Archive");
    expect(within(kept).getByText("Kept forever")).toBeTruthy();
    expect(within(kept).getByLabelText("Pinned")).toBeTruthy();
    expect(
      within(row("Movie night")).getByText("Deleted in 60 days"),
    ).toBeTruthy();
  });

  it("finds rooms by name, id or host", async () => {
    await showTab("Rooms");
    const search = await screen.findByLabelText("Find a room");
    fireEvent.change(search, { target: { value: "alex" } });
    const all = screen.getByRole("region", { name: "All rooms" });
    expect(within(all).getByText("Archive")).toBeTruthy();
    expect(within(all).queryByText("Quiet room")).toBeNull();
    fireEvent.change(search, { target: { value: "nothing-like-it" } });
    expect(screen.getByText("No rooms match “nothing-like-it”.")).toBeTruthy();
  });

  it("watches other people's rooms invisibly with ghost spectate, or joins visibly", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, ghostSpectate: true });
    await showTab("Rooms");
    const archive = await waitFor(() => row("Archive"));
    fireEvent.click(await within(archive).findByText("Inspect"));
    expect(navigate).toHaveBeenCalledWith("/watch/kept-room");
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Join visibly"));
    expect(navigate).toHaveBeenCalledWith("/watch/kept-room?visible=1");
    // Their own room: no ghost
    expect(within(row("Movie night")).getByText("Open")).toBeTruthy();
    fireEvent.click(within(row("Quiet room")).getByText("Inspect"));
    expect(navigate).toHaveBeenCalledWith("/watch/quiet-room");
  });

  it("pins and unpins rooms", async () => {
    routes["POST /admin/rooms/quiet-room/pin"] = () => json({ pinned: true });
    routes["POST /admin/rooms/kept-room/pin"] = () => json({}, 500);
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Pin (keep forever)"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Quiet room is kept forever",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/quiet-room/pin")).toEqual({
      pinned: true,
    });
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Unpin"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't unpin the room. Try again.",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/kept-room/pin"] = () => json({ pinned: false });
    await openMenu("Manage Archive");
    fireEvent.click(await screen.findByText("Unpin"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Archive can be deleted for inactivity again",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/quiet-room/pin"] = () => json({}, 500);
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Pin (keep forever)"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't pin the room. Try again.",
        expect.anything(),
      ),
    );
  });

  it("selects rooms and deletes them together after confirming", async () => {
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 2, failed: 0 });
    await showTab("Rooms");
    fireEvent.click(await screen.findByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Movie night"));
    expect(screen.getByText("2 rooms selected")).toBeTruthy();
    fireEvent.click(screen.getByText("Clear"));
    expect(screen.queryByText("2 rooms selected")).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select all shown rooms"));
    expect(screen.getByText("3 rooms selected")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Select all shown rooms"));
    expect(screen.queryByText(/selected/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByLabelText("Select Movie night"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Delete 2 rooms?",
    });
    expect(
      within(dialog).getByText(/1 has people in it right now/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Delete rooms"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "2 rooms deleted",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/delete").roomIds.sort()).toEqual([
      "busy-room",
      "quiet-room",
    ]);
    // Partly failed, then failed
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 1, failed: 1 });
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(
      within(await screen.findByRole("dialog")).queryByText(/right now/),
    ).toBeNull();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByText("Delete rooms"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "1 room deleted, 1 couldn't be",
        expect.anything(),
      ),
    );
    routes["POST /admin/rooms/delete"] = () => json({}, 500);
    fireEvent.click(screen.getByLabelText("Select Quiet room"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Delete rooms"),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the rooms. Try again.",
        expect.anything(),
      ),
    );
  });

  it("cleans up rooms nobody has been in for a while", async () => {
    routes["GET /admin/rooms"] = () =>
      json([
        ...ROOMS,
        ...Array.from({ length: 9 }, (_, i) => ({
          ...ROOMS[1],
          roomId: `old-${i}`,
          title: `Old ${i}`,
          lastUpdateTime: NOW - 40 * 86_400_000,
        })),
      ]);
    routes["POST /admin/rooms/delete"] = () => json({ deleted: 9, failed: 0 });
    await showTab("Rooms");
    fireEvent.click(await screen.findByText("Clean up…"));
    const dialog = await screen.findByRole("dialog", {
      name: "Clean up idle rooms",
    });
    expect(within(dialog).getByText(/9 rooms would be deleted/)).toBeTruthy();
    expect(within(dialog).getByText("and 1 more")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Nobody has been in them/), {
      target: { value: "50" },
    });
    expect(
      within(dialog).getByText("No rooms have been idle that long."),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Nobody has been in them/), {
      target: { value: "30" },
    });
    fireEvent.click(within(dialog).getByText("Delete 9 rooms"));
    await waitFor(() =>
      expect(bodyOf("POST", "/admin/rooms/delete").roomIds).toHaveLength(9),
    );
    // The pinned archive (90 days idle) is never in it
    expect(bodyOf("POST", "/admin/rooms/delete").roomIds).not.toContain(
      "kept-room",
    );
    fireEvent.click(screen.getByText("Clean up…"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByText("Cancel"),
    );
  });

  it("offers a retry when the rooms don't load", async () => {
    routes["GET /admin/rooms"] = () => json({}, 500);
    await showTab("Rooms");
    expect((await screen.findAllByText("Couldn't load this")).length).toBe(2);
  });

  it("deletes a room after confirming", async () => {
    routes["DELETE /admin/rooms/quiet-room"] = () =>
      new Response(null, { status: 204 });
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Delete room"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete/ }));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Quiet room deleted",
        expect.anything(),
      ),
    );
    routes["DELETE /admin/rooms/quiet-room"] = () => json({}, 500);
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Delete room"));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /Delete/,
      }),
    );
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't delete the room. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
  });

  it("transfers the host, going over the room limit only when asked", async () => {
    let n = 0;
    routes["POST /admin/rooms/quiet-room/host"] = () =>
      n++ === 0
        ? json({ error: "room_limit", limit: 3 }, 409)
        : json({ hostUserId: "u1" });
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog", {
      name: "New host for Quiet room",
    });
    fireEvent.click(within(dialog).getAllByLabelText("Account")[0]);
    fireEvent.click(await screen.findByText("alex · 3 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    expect(
      await within(dialog).findByText(/already hosts 3 rooms/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Transfer anyway"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "alex now hosts Quiet room",
        expect.anything(),
      ),
    );
    expect(bodyOf("POST", "/admin/rooms/quiet-room/host")).toEqual({
      userId: "u1",
      force: true,
    });
  });

  it("reports other transfer failures and can be cancelled", async () => {
    routes["POST /admin/rooms/quiet-room/host"] = () => json({}, 500);
    await showTab("Rooms");
    await openMenu("Manage Quiet room");
    fireEvent.click(await screen.findByText("Transfer host"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByLabelText("Account")[0]);
    fireEvent.click(await screen.findByText("alex · 3 rooms"));
    fireEvent.click(within(dialog).getByText("Transfer"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't transfer the host. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(dialog).getByText("Cancel"));
  });

  it("filters rooms by expiry and pin, and picks idle ones", async () => {
    const { filterRooms, idleRooms, expiryLabel } = await import("./RoomsTab");
    const rooms = ROOMS as unknown as Parameters<typeof filterRooms>[0];
    expect(filterRooms(rooms, "", "pinned", NOW).map((r) => r.roomId)).toEqual([
      "kept-room",
    ]);
    expect(
      filterRooms(rooms, "", "expiring", NOW).map((r) => r.roomId),
    ).toEqual(["quiet-room"]);
    expect(filterRooms(rooms, "QUIET", "all", NOW)).toHaveLength(1);
    expect(idleRooms(rooms, 1, NOW)).toEqual([]);
    expect(
      idleRooms(
        [{ ...rooms[1], lastUpdateTime: NOW - 3 * 86_400_000 }],
        2,
        NOW,
      ),
    ).toHaveLength(1);
    expect(expiryLabel({ ...rooms[1], expiresAt: NOW - 1 }, NOW)).toBe(
      "Deleted at the next sweep",
    );
    expect(expiryLabel({ ...rooms[1], expiresAt: null }, NOW)).toBeNull();
  });
});

// Activity: the log, its filters and failed sign-ins.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  toastMock,
  json,
  NOW,
  routes,
  showTab,
  ACTIVITY,
} from "../../test/adminPage";

describe("Activity", () => {
  it("shows who changed what, newest first, and pages back", async () => {
    routes["GET /admin/activity?limit=100&before=2"] = () =>
      json({
        events: [
          {
            ...ACTIVITY.events[0],
            id: 1,
            kind: "room.kick",
            detail: "Troll",
            ip: null,
          },
        ],
        more: false,
      });
    await showTab("Activity");
    const list = await screen.findByRole("region", { name: "Activity" });
    expect(
      await within(list).findByText("boss made alex host of Busy room"),
    ).toBeTruthy();
    expect(
      within(list).getByText("Failed login with an unknown username"),
    ).toBeTruthy();
    expect(within(list).getAllByText("203.0.113.7")).toHaveLength(1);
    fireEvent.click(within(list).getByText("Load older"));
    expect(
      await within(list).findByText("boss removed Troll from Busy room"),
    ).toBeTruthy();
    expect(within(list).queryByText("Load older")).toBeNull();
  });

  it("filters by kind and says when there's nothing", async () => {
    routes[
      "GET /admin/activity?limit=100&kinds=invite.created%2Cinvite.used%2Cinvite.revoked"
    ] = () => json({ events: [], more: false });
    routes["GET /admin/activity?limit=100&before=2"] = () => json({}, 500);
    await showTab("Activity");
    const list = await screen.findByRole("region", { name: "Activity" });
    fireEvent.click(await within(list).findByText("Load older"));
    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(
        "Couldn't load older activity. Try again.",
        expect.anything(),
      ),
    );
    fireEvent.click(within(list).getAllByLabelText("Show")[0]);
    fireEvent.click(await screen.findByRole("option", { name: "Invites" }));
    expect(
      await within(list).findByText(/Nothing yet\. Changes to rooms/),
    ).toBeTruthy();
  });

  it("shows failed sign-ins per IP over a range", async () => {
    routes["GET /admin/activity/failures?range=24h"] = () =>
      json({ range: "24h", rows: [] });
    await showTab("Activity");
    const failures = await screen.findByRole("region", {
      name: "Failed sign-ins",
    });
    expect(await within(failures).findByText("Locked out")).toBeTruthy();
    expect(
      within(failures).getByText(
        /10 logins · 2 room passwords · 1 lockout · last 2 min ago/,
      ),
    ).toBeTruthy();
    expect(within(failures).getByText("12")).toBeTruthy();
    fireEvent.click(within(failures).getByText("24 h"));
    expect(
      await within(failures).findByText("No failed sign-ins."),
    ).toBeTruthy();
  });

  it("writes every kind of event as a sentence", async () => {
    const { describeEvent } = await import("./ActivityTab");
    const base = {
      id: 1,
      at: NOW,
      actor: { id: "owner", username: "boss" },
      roomId: "den",
      target: { id: "u1", username: "alex" },
      ip: null,
      detail: null,
    };
    const say = (kind: string, extra: object = {}) =>
      describeEvent({ ...base, kind, ...extra } as never);
    expect(say("room.host", { detail: "over the limit" })).toBe(
      "boss made alex host of Den (over the limit)",
    );
    expect(say("room.host", { target: null, actor: null })).toBe(
      "Someone made someone host of Den",
    );
    expect(say("room.password", { detail: "on" })).toBe(
      "boss turned the password on in Den",
    );
    expect(say("room.password", { detail: "off" })).toBe(
      "boss turned the password off in Den",
    );
    expect(say("room.password", { detail: "changed", roomId: null })).toBe(
      "boss changed the password of a room",
    );
    expect(say("room.kick")).toBe("boss removed alex from Den");
    expect(say("room.kick", { target: null })).toBe(
      "boss removed someone from Den",
    );
    expect(say("room.deleted", { detail: "inactive" })).toBe(
      "Den was deleted after being idle",
    );
    expect(say("room.deleted", { actor: { id: "x", username: null } })).toBe(
      "A deleted account deleted Den",
    );
    expect(say("room.pinned", { detail: "pinned" })).toBe("boss pinned Den");
    expect(say("room.pinned", { detail: "unpinned" })).toBe(
      "boss unpinned Den",
    );
    expect(say("room.download", { detail: "Big Movie" })).toBe(
      "boss downloaded Big Movie from Den",
    );
    expect(say("room.download", { detail: null })).toBe(
      "boss downloaded a video from Den",
    );
    expect(say("invite.created")).toBe("boss made an invite");
    expect(say("invite.created", { detail: "Sam" })).toBe(
      "boss made an invite for Sam",
    );
    expect(say("invite.used")).toBe("boss joined with an invite");
    expect(say("invite.revoked", { detail: "Sam" })).toBe(
      "boss revoked an invite for Sam",
    );
    expect(say("invite.revoked")).toBe("boss revoked an invite");
    expect(say("user.disabled")).toBe("boss disabled alex");
    expect(say("user.enabled", { target: null })).toBe("boss enabled someone");
    expect(say("user.deleted", { detail: "alex" })).toBe(
      "boss deleted the account alex",
    );
    expect(say("user.deleted")).toBe("boss deleted the account someone");
    expect(say("user.renamed", { detail: "a → b" })).toBe("boss renamed a → b");
    expect(say("user.renamed")).toBe("boss renamed alex");
    expect(say("user.roomLimit", { detail: "5" })).toBe(
      "boss set alex's room limit to 5",
    );
    expect(say("user.roomLimit", { target: null })).toBe(
      "boss set someone's room limit to default",
    );
    expect(say("user.signedOut")).toBe("boss logged alex out everywhere");
    expect(say("user.signedOut", { detail: "others" })).toBe(
      "boss signed out their other devices",
    );
    expect(say("user.passwordChanged")).toBe("boss changed their password");
    expect(say("user.resetLink")).toBe(
      "boss made a password reset link for alex",
    );
    expect(say("user.passwordReset")).toBe(
      "alex set a new password with a reset link",
    );
    expect(say("login.failed")).toBe("Wrong password for alex");
    expect(say("login.failed", { target: { id: "x", username: null } })).toBe(
      "Wrong password for a deleted account",
    );
    expect(say("login.locked")).toBe(
      "Too many failed logins: locked out for 10 minutes",
    );
    expect(say("join.failed")).toBe("Wrong room password for Den");
    expect(say("join.locked")).toBe(
      "Too many wrong room passwords for Den: locked out",
    );
  });

  it("offers a retry when activity doesn't load", async () => {
    routes["GET /admin/activity?limit=100"] = () => json({}, 500);
    routes["GET /admin/activity/failures?range=7d"] = () => json({}, 500);
    await showTab("Activity");
    expect((await screen.findAllByText("Couldn't load this")).length).toBe(2);
  });
});

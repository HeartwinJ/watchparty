// Server: health, backups and the integration tests.
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { json, NOW, routes, showTab, HEALTH } from "../../test/adminPage";

describe("Server", () => {
  it("shows the process, memory, rooms, database and backups", async () => {
    await showTab("Server");
    expect(await screen.findByText("1.2.3")).toBeTruthy();
    expect(screen.getByText("v24.1.0")).toBeTruthy();
    expect(screen.getByText("1 min")).toBeTruthy();
    const memory = screen.getByRole("region", { name: "Memory" });
    expect(memory.getAttribute("data-warn")).not.toBeNull();
    expect(within(memory).getByText(/of 128 MB/)).toBeTruthy();
    expect(
      within(memory).getByRole("meter").getAttribute("aria-valuenow"),
    ).toBe("94");
    expect(screen.getByText("In memory now")).toBeTruthy();
    expect(screen.getByText("5.0 MB")).toBeTruthy();
    expect(screen.getByText("4.0 KB")).toBeTruthy();
    const backups = screen.getByRole("region", { name: "Backups" });
    expect(within(backups).getByText("3 days ago")).toBeTruthy();
    expect(within(backups).getByText("7 copies")).toBeTruthy();
    expect(within(backups).getByText(/more than 2 days old/)).toBeTruthy();
  });

  it("tests integrations", async () => {
    let ok = true;
    routes["POST /admin/health/test/turn"] = () =>
      ok
        ? json({ ok: true, ms: 12, detail: "relay" })
        : json({ ok: false, ms: 10_000, detail: "timeout" });
    await showTab("Server");
    const list = await screen.findByRole("region", { name: "Integrations" });
    expect(within(list).getByText("YouTube search")).toBeTruthy();
    expect(within(list).getAllByText("On")).toHaveLength(2);
    expect(within(list).getByText("Off")).toBeTruthy();
    expect(within(list).queryByLabelText("Test Accounts")).toBeNull();
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Works · 12 ms · relay")).toBeTruthy();
    ok = false;
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("No answer in 10 s")).toBeTruthy();
    routes["POST /admin/health/test/turn"] = () =>
      json({ ok: false, ms: 0, detail: "not_configured" });
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Not set up")).toBeTruthy();
    routes["POST /admin/health/test/turn"] = () => json({}, 500);
    fireEvent.click(within(list).getByLabelText("Test TURN relay"));
    expect(await within(list).findByText("Didn't work")).toBeTruthy();
  });

  it("says when there are no backups, or no backup yet, and without a memory limit", async () => {
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        version: null,
        memory: { ...HEALTH.memory, limitBytes: null },
        database: { sizeBytes: 100, walBytes: null },
        backups: {
          present: false,
          count: 0,
          newestAt: null,
          newestBytes: null,
        },
      });
    await showTab("Server");
    expect(await screen.findByText(/No backups folder/)).toBeTruthy();
    expect(screen.getByText("unknown")).toBeTruthy();
    expect(screen.getByText("No container memory limit found.")).toBeTruthy();
    expect(screen.queryByText("Write-ahead log")).toBeNull();
    cleanup();
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        backups: { present: true, count: 0, newestAt: null, newestBytes: null },
      });
    await showTab("Server");
    expect(await screen.findByText(/No backup yet/)).toBeTruthy();
    cleanup();
    routes["GET /admin/health"] = () =>
      json({
        ...HEALTH,
        memory: { ...HEALTH.memory, rssBytes: 10 },
        backups: { present: true, count: 1, newestAt: NOW, newestBytes: null },
      });
    await showTab("Server");
    expect(await screen.findByText("1 copy")).toBeTruthy();
    expect(screen.queryByText(/more than 2 days old/)).toBeNull();
    expect(
      screen.getByRole("region", { name: "Memory" }).getAttribute("data-warn"),
    ).toBeNull();
  });

  it("offers a retry when it doesn't load", async () => {
    routes["GET /admin/health"] = () => json({}, 500);
    await showTab("Server");
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });

  it("knows when backups are stale", async () => {
    const { backupState } = await import("./ServerTab");
    const b = { present: true, count: 1, newestAt: 0, newestBytes: 1 };
    expect(backupState(b, 49 * 3_600_000)).toBe("stale");
    expect(backupState(b, 3_600_000)).toBe("ok");
    expect(backupState({ ...b, newestAt: null }, 0)).toBe("missing");
    expect(backupState({ ...b, present: false }, 0)).toBe("none");
  });
});

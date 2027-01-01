// The admin page: who sees it, its link in the app bar, the overview and the tabs.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  navigate,
  apiFetch,
  AdminRoute,
  Admin,
  AppBar,
  json,
  routes,
  renderWith,
  calls,
  OVERVIEW,
} from "../../test/adminPage";

describe("AdminRoute", () => {
  it("shows not found to anyone but the platform owner", () => {
    renderWith(<AdminRoute />, { user: null });
    expect(screen.getByText(/not found|doesn't exist/i)).toBeTruthy();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("loads the admin page for the platform owner", async () => {
    renderWith(<AdminRoute />);
    expect(await screen.findByRole("heading", { name: "Admin" })).toBeTruthy();
    expect(document.title).toBe("Admin · WatchParty");
  });
});

describe("AppBar", () => {
  it("shows an Admin link in the bar for the platform owner only", async () => {
    window.history.replaceState(null, "", "/");
    renderWith(<AppBar />);
    const link = screen.getByRole("link", { name: "Admin" });
    expect(link.getAttribute("href")).toBe("/admin");
    expect(link.getAttribute("aria-current")).toBeNull();
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/admin");
    // A modified click is left to the browser (new tab)
    navigate.mockClear();
    fireEvent.click(link, { ctrlKey: true });
    expect(navigate).not.toHaveBeenCalled();
    // Not duplicated in the ⋯ menu
    fireEvent.click(screen.getByLabelText("More options"));
    await screen.findByText("Home");
    expect(screen.queryByRole("menuitem", { name: "Admin" })).toBeNull();
  });

  it("marks the link as the current page on /admin", () => {
    renderWith(<AppBar />);
    expect(
      screen.getByRole("link", { name: "Admin" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("has no Admin link for members and guests", () => {
    renderWith(<AppBar />, {
      user: { id: "u1", username: "alex", platformOwner: false },
    });
    expect(screen.getByText("alex")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
    cleanup();
    renderWith(<AppBar />, { user: null });
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("shows it in open mode, where everyone is the platform owner", () => {
    renderWith(<AppBar />, { authRequired: false });
    expect(screen.getByRole("link", { name: "Admin" })).toBeTruthy();
  });
});

describe("Overview", () => {
  it("shows the headline numbers and opens their sections", async () => {
    renderWith(<Admin />);
    const overview = await screen.findByRole("group", { name: "Overview" });
    expect(await within(overview).findByText("3 h 30 min")).toBeTruthy();
    expect(within(overview).getByText("1 online")).toBeTruthy();
    expect(within(overview).getByText("2 people")).toBeTruthy();
    expect(within(overview).getByText("+75 % vs the 7 before")).toBeTruthy();
    fireEvent.click(within(overview).getByText("Live now"));
    expect(
      screen.getByRole("tab", { name: "Rooms" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(window.location.hash).toBe("#rooms");
    fireEvent.click(within(overview).getByText("Watched, 7 days"));
    expect(window.location.hash).toBe("#usage");
    fireEvent.click(within(overview).getByText("Invites open"));
    fireEvent.click(within(overview).getByText("Rooms"));
    fireEvent.click(within(overview).getByText("People"));
    expect(window.location.hash).toBe("#people");
  });

  it("shows the database size and the last backup, as a warning after 2 days", async () => {
    renderWith(<Admin />);
    const overview = await screen.findByRole("group", { name: "Overview" });
    expect(await within(overview).findByText("12 MB")).toBeTruthy();
    const fresh = within(overview).getByText("Last backup 5 h ago");
    expect(fresh.className).toMatch(/statHint/);
    // It opens the Server section
    fireEvent.click(fresh);
    expect(window.location.hash).toBe("#server");
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, lastBackupAt: Date.now() - 3 * 86_400_000 });
    renderWith(<Admin />);
    const stale = await screen.findByText("Last backup 3 days ago");
    expect(stale.className).toMatch(/statWarn/);
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, lastBackupAt: Date.now() - 1000 });
    renderWith(<Admin />);
    expect(await screen.findByText("Last backup just now")).toBeTruthy();
    cleanup();

    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, dbBytes: 0, lastBackupAt: null });
    renderWith(<Admin />);
    const none = await screen.findByText("No backups found");
    expect(none.className).toMatch(/statHint/);
    expect(screen.getByText("0 B")).toBeTruthy();
  });

  it("opens the section in the URL's hash, and says little while it loads", async () => {
    routes["GET /admin/overview"] = () =>
      json({ ...OVERVIEW, accountsOnline: 0, peopleNow: 1, liveRooms: 0 });
    window.history.replaceState(null, "", "/admin#usage");
    renderWith(<Admin />);
    expect(
      screen.getByRole("tab", { name: "Usage" }).getAttribute("aria-selected"),
    ).toBe("true");
    const overview = screen.getByRole("group", { name: "Overview" });
    expect(within(overview).getAllByText("–")).toHaveLength(6);
    expect(await within(overview).findByText("1 person")).toBeTruthy();
    expect(within(overview).queryByText(/online/)).toBeNull();
  });

  it("falls back to People for an unknown hash", async () => {
    const { sectionFromHash } = await import("./Admin");
    expect(sectionFromHash("#nope")).toBe("people");
    expect(sectionFromHash("")).toBe("people");
    expect(sectionFromHash("#rooms")).toBe("rooms");
  });
});

describe("Page", () => {
  it("is one screen tall with its sections as tabs, and shows when it last updated", async () => {
    renderWith(<Admin />);
    expect(await screen.findByText("Updated just now")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "People",
      "Rooms",
      "Usage",
      "Activity",
      "Server",
    ]);
  });

  it("switches sections with 1–5, focuses search with / and refreshes with R", async () => {
    renderWith(<Admin />);
    await screen.findByText("alex");
    fireEvent.keyDown(window, { key: "2" });
    expect(
      screen.getByRole("tab", { name: "Rooms" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(window.location.hash).toBe("#rooms");
    fireEvent.keyDown(window, { key: "5" });
    expect(window.location.hash).toBe("#server");
    fireEvent.keyDown(window, { key: "9" });
    expect(window.location.hash).toBe("#server");
    fireEvent.keyDown(window, { key: "1" });
    await screen.findByText("alex");
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Find someone",
    );
    // Typing in a field is left alone
    fireEvent.keyDown(document.activeElement!, { key: "3" });
    expect(window.location.hash).toBe("#people");
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(window.location.hash).toBe("#people");
    const before = calls("GET", "/admin/overview").length;
    fireEvent.keyDown(window, { key: "r" });
    await waitFor(() =>
      expect(calls("GET", "/admin/overview").length).toBe(before + 1),
    );
    // Live lists follow the refresh too
    const users = calls("GET", "/admin/users").length;
    fireEvent.keyDown(window, { key: "R" });
    await waitFor(() =>
      expect(calls("GET", "/admin/users").length).toBe(users + 1),
    );
    fireEvent.click(screen.getByLabelText("Refresh"));
    await waitFor(() =>
      expect(calls("GET", "/admin/overview").length).toBe(before + 3),
    );
    // / does nothing where there's no search
    fireEvent.keyDown(window, { key: "5" });
    await screen.findByText("1.2.3");
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(document.body);
  });

  it("refreshes every 15 s while visible and when the tab comes back", async () => {
    const intervals: (() => void)[] = [];
    const realSetInterval = window.setInterval;
    vi.spyOn(window, "setInterval").mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      if (ms === 15_000) {
        intervals.push(fn);
      }
      return realSetInterval(() => {}, 1e9);
    }) as typeof window.setInterval);
    renderWith(<Admin />);
    await screen.findByText("alex");
    const count = () => calls("GET", "/admin/overview").length;
    const start = count();
    intervals.forEach((fn) => fn());
    await waitFor(() => expect(count()).toBe(start + 1));
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    intervals.forEach((fn) => fn());
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(count()).toBe(start + 2));
  });

  it("counts up how long ago it updated", async () => {
    const ticks: (() => void)[] = [];
    const realSetInterval = window.setInterval;
    vi.spyOn(window, "setInterval").mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      if (ms === 5000) {
        ticks.push(fn);
      }
      return realSetInterval(() => {}, 1e9);
    }) as typeof window.setInterval);
    const realNow = Date.now();
    renderWith(<Admin />);
    expect(await screen.findByText("Updated just now")).toBeTruthy();
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(realNow + 30_000);
    act(() => ticks.forEach((fn) => fn()));
    expect(screen.getByText(/^Updated \d+ s ago$/)).toBeTruthy();
    clock.mockReturnValue(realNow + 200_000);
    act(() => ticks.forEach((fn) => fn()));
    expect(screen.getByText(/^Updated 3 min ago$/)).toBeTruthy();
    clock.mockRestore();
  });

  it("says when it's still loading", async () => {
    const { isTyping } = await import("./Admin");
    routes["GET /admin/overview"] = () => json({}, 500);
    renderWith(<Admin />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(isTyping(new KeyboardEvent("keydown", { metaKey: true }))).toBe(
      true,
    );
  });
});

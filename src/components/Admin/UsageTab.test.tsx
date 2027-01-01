// Usage: range and grouping, and the detail drawer with its chart.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  json,
  DETAIL,
  routes,
  calls,
  showTab,
  SUMMARY,
} from "../../test/adminPage";

describe("Usage", () => {
  it("shows everything first, against the period before", async () => {
    await showTab("Usage");
    const summary = await screen.findByRole("region", {
      name: "Everything · 7 days",
    });
    expect(await within(summary).findByText("+75 %")).toBeTruthy();
    expect(within(summary).getByText("−20 %")).toBeTruthy();
    expect(within(summary).getByText("±0 %")).toBeTruthy();
    expect(within(summary).getByText("new")).toBeTruthy();
    expect(within(summary).getByText("Busiest: Fri 21:00")).toBeTruthy();
    expect(within(summary).getByText("Spring")).toBeTruthy();
    expect(calls("GET", "/admin/usage/summary?range=7d&tz=")).toHaveLength(1);
    fireEvent.click(screen.getByText("30 days"));
    expect(
      await screen.findByRole("region", { name: "Everything · 30 days" }),
    ).toBeTruthy();
    routes[
      "GET /admin/usage/summary?range=all&tz=" + new Date().getTimezoneOffset()
    ] = () => json({ ...SUMMARY, previous: null, topTitles: [] });
    fireEvent.click(screen.getByText("All time"));
    const all = await screen.findByRole("region", {
      name: "Everything · All time",
    });
    await waitFor(() => expect(within(all).queryByText("+75 %")).toBeNull());
    expect(within(all).getByText("Nothing played.")).toBeTruthy();
  });

  it("lists rooms, then people, per range", async () => {
    await showTab("Usage");
    expect(await screen.findByText("Movie night")).toBeTruthy();
    expect(screen.getByText("Deleted room")).toBeTruthy();
    expect(
      screen.getByText(/3 viewers · up to 3 at once · 4 videos/),
    ).toBeTruthy();
    expect(screen.getByText("All rooms")).toBeTruthy();
    fireEvent.click(screen.getByText("30 days"));
    await waitFor(() =>
      expect(calls("GET", "/admin/usage?range=30d&by=room")).toHaveLength(1),
    );
    fireEvent.click(screen.getByText("Per person"));
    expect(await screen.findByText("Without an account")).toBeTruthy();
    expect(screen.getByText("Everyone")).toBeTruthy();
    expect(screen.getByText("Deleted account")).toBeTruthy();
    expect(screen.getByText(/1 room · picked 2 videos/)).toBeTruthy();
    expect(
      screen.getByText("Without an account").closest("button")!.textContent,
    ).not.toContain("picked");
  });

  it("says when nothing was watched", async () => {
    routes["GET /admin/usage?range=7d&by=room"] = () => json({ rows: [] });
    await showTab("Usage");
    expect(
      await screen.findByText("Nobody watched anything in the last 7 days."),
    ).toBeTruthy();
    routes["GET /admin/usage?range=30d&by=room"] = () => json({ rows: [] });
    fireEvent.click(screen.getByText("30 days"));
    expect(
      await screen.findByText("Nobody watched anything in the last 30 days."),
    ).toBeTruthy();
    routes["GET /admin/usage?range=all&by=room"] = () => json({ rows: [] });
    fireEvent.click(screen.getByText("All time"));
    expect(
      await screen.findByText("Nobody has watched anything yet."),
    ).toBeTruthy();
  });

  it("opens a room's detail beside the list, and goes back to everything", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const detail = await screen.findByRole("region", {
      name: "Movie night · 7 days",
    });
    expect(await within(detail).findByText("Spring")).toBeTruthy();
    expect(within(detail).getAllByText("2 h 30 min").length).toBeGreaterThan(0);
    expect(within(detail).getByText("Busiest: Fri 21:00")).toBeTruthy();
    expect(
      calls("GET", "/admin/usage/room/busy-room?range=7d&tz="),
    ).toHaveLength(1);
    expect(
      screen
        .getByText("Movie night")
        .closest("button")!
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByText("All rooms"));
    expect(
      await screen.findByRole("region", { name: "Everything · 7 days" }),
    ).toBeTruthy();
  });

  it("shows a day's value when hovering its bar, and selects a link on focus", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    const detail = await screen.findByRole("region", {
      name: "Movie night · 7 days",
    });
    await within(detail).findByText("Spring");
    const svg = detail.querySelector("svg")!;
    const bar = svg.querySelectorAll("g")[0];
    fireEvent.mouseEnter(bar);
    expect(within(detail).getByText(/: \d/)).toBeTruthy();
    fireEvent.mouseLeave(svg);
    expect(within(detail).getByText(/^Max /)).toBeTruthy();
  });

  it("opens a person's detail and a deleted room's", async () => {
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Deleted room"));
    expect(
      await screen.findByRole("region", { name: "Deleted room · 7 days" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Per person"));
    fireEvent.click(await screen.findByText("Without an account"));
    await screen.findByRole("region", { name: "Without an account · 7 days" });
    expect(
      calls("GET", "/admin/usage/user/anonymous?range=7d&tz="),
    ).toHaveLength(1);
  });

  it("draws empty charts when nothing was watched, and retries a failed detail", async () => {
    routes[
      `GET /admin/usage/room/busy-room?range=7d&tz=${new Date().getTimezoneOffset()}`
    ] = () =>
      json({
        ...DETAIL,
        days: DETAIL.days.map((d) => ({ ...d, watchHours: 0 })),
        heatmap: DETAIL.heatmap.map((r) => r.map(() => 0)),
        topTitles: [],
      });
    await showTab("Usage");
    fireEvent.click(await screen.findByText("Movie night"));
    expect(await screen.findByText("Max 0 min")).toBeTruthy();
    expect(screen.getByText("Nobody yet")).toBeTruthy();
    expect(screen.getByText("Nothing played.")).toBeTruthy();
    routes[
      `GET /admin/usage/room/gone-room?range=7d&tz=${new Date().getTimezoneOffset()}`
    ] = () => json({}, 500);
    fireEvent.click(screen.getByText("Deleted room"));
    expect(await screen.findByText("Couldn't load this")).toBeTruthy();
  });
});

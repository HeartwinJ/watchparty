// The entry point: shows the app (WatchParty.test.tsx) in #root and redirects old /#room links.
import { act, within } from "@testing-library/react";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("./WatchParty", () => ({
  WatchParty: () => <div>the app at {window.location.pathname}</div>,
}));

afterAll(() => window.history.replaceState(null, "", "/"));

describe("index", () => {
  it("shows the app in #root", async () => {
    window.history.replaceState(null, "", "/watch/brave-otter");
    document.body.innerHTML = '<div id="root"></div>';
    await act(async () => {
      await import("./index");
    });
    expect(
      within(document.getElementById("root")!).getByText(
        "the app at /watch/brave-otter",
      ),
    ).toBeTruthy();
  });

  it("redirects old /#room links to /watch/room", async () => {
    vi.resetModules();
    window.history.replaceState(null, "", "/#old-room");
    const original = window.location;
    const loc = { ...original, hash: "#old-room", pathname: "/", href: "" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: loc,
    });
    document.body.innerHTML = '<div id="root"></div>';
    try {
      await act(async () => {
        await import("./index");
      });
      expect(loc.href).toBe("/watch/old-room");
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });
    }
  });
});

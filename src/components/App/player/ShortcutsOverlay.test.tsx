// The list of keyboard shortcuts.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutsOverlay } from "./ShortcutsOverlay";

afterEach(cleanup);

describe("ShortcutsOverlay", () => {
  it("focuses close, lists the shortcuts and restores focus on unmount", () => {
    const before = document.createElement("button");
    document.body.appendChild(before);
    before.focus();
    const onClose = vi.fn();
    const { unmount } = render(<ShortcutsOverlay onClose={onClose} />);
    expect(
      screen.getByRole("dialog", { name: "Keyboard shortcuts" }),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close" }),
    );
    expect(screen.getByText("Fullscreen")).toBeTruthy();
    unmount();
    expect(document.activeElement).toBe(before);
  });

  it("closes with the button, Esc and a click on the scrim (not inside)", () => {
    const onClose = vi.fn();
    render(<ShortcutsOverlay onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(dialog, { key: "x" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

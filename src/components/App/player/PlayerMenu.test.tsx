// The player's menus: placement, keyboard and focus.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { PlayerMenu } from "./PlayerMenu";

afterEach(cleanup);

describe("PlayerMenu", () => {
  function setup(open = true, sheet = false, withTarget = true) {
    const onClose = vi.fn();
    const target = document.createElement("div");
    document.body.appendChild(target);
    const trigger = createRef<HTMLButtonElement>();
    const r = render(
      <>
        <button ref={trigger}>Trigger</button>
        <button>Elsewhere</button>
        <PlayerMenu
          open={open}
          onClose={onClose}
          target={withTarget ? target : null}
          sheet={sheet}
          label="Speed"
          id="m"
          size="small"
          trigger={trigger}
        >
          <button aria-checked="false">One</button>
          <button aria-checked="true">Two</button>
        </PlayerMenu>
      </>,
    );
    return { ...r, onClose, target, trigger };
  }

  it("renders nothing while closed", () => {
    setup(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("portals into the target and focuses the checked option", () => {
    const { target } = setup();
    const menu = screen.getByRole("dialog", { name: "Speed" });
    expect(target.contains(menu)).toBe(true);
    expect(menu.getAttribute("data-size")).toBe("small");
    // Regression: the checked option, not the first button in the menu
    expect(document.activeElement?.textContent).toBe("Two");
  });

  it("focuses the first control when nothing is checked", () => {
    render(
      <PlayerMenu
        open
        onClose={() => {}}
        target={null}
        sheet={false}
        label="Subs"
        id="s"
      >
        <span>Label</span>
        <button>First</button>
        <button>Second</button>
      </PlayerMenu>,
    );
    expect(document.activeElement?.textContent).toBe("First");
  });

  it("leaves the focus in the field someone is typing in when the player renders again", () => {
    const menu = (onClose: () => void) => (
      <PlayerMenu
        open
        onClose={onClose}
        target={null}
        sheet={false}
        label="Subs"
        id="s"
      >
        <button aria-checked="true">On</button>
        <input aria-label="Offset" />
      </PlayerMenu>
    );
    const { rerender } = render(menu(() => {}));
    const field = screen.getByRole("textbox", { name: "Offset" });
    field.focus();
    // The control bar passes a new function each time
    const onClose = vi.fn();
    rerender(menu(onClose));
    expect(document.activeElement).toBe(field);
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders in place without a target, and as a sheet in the body", () => {
    setup(true, false, false);
    expect(screen.getByRole("dialog")).toBeTruthy();
    cleanup();
    const { target } = setup(true, true);
    const menu = screen.getByRole("dialog");
    expect(menu.getAttribute("data-sheet")).toBe("true");
    expect(target.contains(menu)).toBe(false);
    expect(menu.parentElement).toBe(document.body);
  });

  it("a sheet closes on a tap on its scrim, not before the tap is over, and gives the focus back", () => {
    const { onClose, trigger } = setup(true, true);
    const scrim = screen.getByRole("dialog").previousElementSibling!;
    fireEvent.pointerDown(scrim);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger.current);
  });

  it("returnFocus: a tap on nothing gives the focus back, one on a control or a drag doesn't", () => {
    const trigger = createRef<HTMLButtonElement>();
    const menu = (open: boolean) => (
      <>
        <button ref={trigger}>Trigger</button>
        <button>Elsewhere</button>
        <PlayerMenu
          open={open}
          onClose={() => {}}
          target={null}
          sheet={false}
          label="More"
          id="m"
          trigger={trigger}
          returnFocus
        >
          <button>One</button>
        </PlayerMenu>
      </>
    );
    const { rerender } = render(menu(true));
    const close = (on: Element) => {
      rerender(menu(true));
      fireEvent.pointerDown(on);
      rerender(menu(false));
    };
    close(document.body);
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(document.body);
    expect(document.activeElement).toBe(trigger.current);

    const other = screen.getByText("Elsewhere");
    close(other);
    other.focus();
    fireEvent.click(other);
    expect(document.activeElement).toBe(other);

    // A drag: no click. The next tap is someone else's
    close(document.body);
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(document.activeElement).toBe(document.body);
  });

  it("closes on Escape (focus back on the trigger) and on a pointer down outside", () => {
    const { onClose, trigger } = setup();
    fireEvent.keyDown(document, { key: "a" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger.current);
    // Inside the menu or on the trigger: stays open
    fireEvent.pointerDown(screen.getByText("One"));
    fireEvent.pointerDown(trigger.current!);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

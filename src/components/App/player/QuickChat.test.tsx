// Quick chat closes by itself after 5 s empty (Esc in fullscreen belongs to the browser), and has an emoji picker.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { QuickChat } from "./QuickChat";

// emoji-mart's picker (a web component, loaded lazily) replaced by a search box and one emoji button
vi.mock("../../Chat/EmojiPicker", () => ({
  EmojiPicker: (props: { onEmojiSelect: (e: { native: string }) => void }) => {
    return (
      <div data-fake-picker="">
        <input aria-label="Search emoji" />
        <button
          type="button"
          onClick={() => props.onEmojiSelect({ native: "🎉" })}
        >
          tada
        </button>
      </div>
    );
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function setup(container?: HTMLElement) {
  const onSend = vi.fn();
  const onClose = vi.fn();
  // A re-render with a new onClose (as PlayerArea does) must not restart the countdown
  const view = render(
    <QuickChat onSend={onSend} onClose={onClose} container={container} />,
    { wrapper: MantineProvider },
  );
  const input = screen.getByLabelText("Message everyone") as HTMLInputElement;
  const type = (value: string) =>
    act(() => {
      fireEvent.change(input, { target: { value } });
    });
  const wait = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const ring = () => screen.queryByTestId("quick-chat-countdown");
  const emojiButton = () =>
    screen.getByRole("button", { name: "Insert emoji" });
  const picker = () => screen.queryByTestId("quick-chat-emoji-picker");
  const clickEmojiButton = () =>
    act(() => {
      fireEvent.click(emojiButton());
    });
  const pick = () =>
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "tada" }));
    });
  const esc = (target: Element) =>
    act(() => {
      fireEvent.keyDown(target, { key: "Escape" });
    });
  return {
    onSend,
    onClose,
    input,
    type,
    wait,
    ring,
    view,
    emojiButton,
    picker,
    clickEmojiButton,
    pick,
    esc,
  };
}

vi.mock("emoji-mart", () => ({
  Picker: class {
    constructor() {
      return document.createElement("div");
    }
  },
}));

describe("QuickChat", () => {
  it("closes after 5 s with nothing typed, showing the countdown", () => {
    const { onClose, wait, ring, view } = setup();
    expect(ring()).toBeTruthy();
    wait(3_000);
    view.rerender(
      <QuickChat onSend={() => {}} onClose={() => onClose("rerendered")} />,
    );
    wait(1_900);
    expect(onClose).not.toHaveBeenCalled();
    wait(200);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("typing cancels the countdown and hides the ring", () => {
    const { onClose, type, wait, ring } = setup();
    wait(4_000);
    type("hello");
    expect(ring()).toBeNull();
    wait(20_000);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("clearing the input restarts the countdown from 5 s", () => {
    const { onClose, type, wait, ring } = setup();
    wait(4_000);
    type("hi");
    wait(3_000);
    type("");
    expect(ring()).toBeTruthy();
    wait(4_900);
    expect(onClose).not.toHaveBeenCalled();
    wait(200);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sending closes it", () => {
    const { onSend, onClose, input, type } = setup();
    type("see you");
    act(() => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(onSend).toHaveBeenCalledWith("see you");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows an Enter hint but no Esc hint", () => {
    const { input } = setup();
    const form = input.closest("form")!;
    expect(form.textContent).toContain("Enter");
    expect(form.textContent).not.toContain("Esc");
  });

  describe("Backspace", () => {
    const backspace = (target: Element, repeat = false) =>
      act(() => {
        fireEvent.keyDown(target, { key: "Backspace", repeat });
      });

    it("closes it when the input is already empty", () => {
      const { onClose, input } = setup();
      backspace(input);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("deleting the last character doesn't close it; the next Backspace does", () => {
      const { onClose, input, type } = setup();
      type("a");
      // The keydown comes before the character is removed
      backspace(input);
      type("");
      expect(onClose).not.toHaveBeenCalled();
      backspace(input);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("a held-down (repeating) Backspace doesn't close it", () => {
      const { onClose, input } = setup();
      backspace(input, true);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("doesn't close it while the emoji picker is open", () => {
      const { onClose, input, clickEmojiButton } = setup();
      clickEmojiButton();
      backspace(input);
      backspace(screen.getByLabelText("Search emoji"));
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe("recent messages", () => {
    const line = (
      id: string,
      t: number,
      msg: string,
      cmd?: string,
    ): ChatMessage => ({
      id,
      msg,
      cmd,
      timestamp: new Date(t * 1000).toISOString(),
    });
    const names = { a: "Ann", b: "Ben" };
    const history = [
      line("a", 1, "first"),
      line("b", 2, "second"),
      line("a", 3, "10", "pause"),
      line("me", 4, "third"),
      line("b", 5, "fourth"),
      line("", 6, '{"via":"queue","title":"Ep 2"}', "nowPlaying"),
    ];
    const renderWith = (chat: ChatMessage[]) =>
      render(
        <QuickChat
          onSend={() => {}}
          onClose={() => {}}
          chat={chat}
          nameMap={names}
          clientId="me"
        />,
        { wrapper: MantineProvider },
      );
    const lines = () =>
      Array.from(
        screen.getByRole("log", { name: "Recent messages" }).children,
      ).map((el) => el.textContent);

    it("shows the last 3 typed messages from history, skipping system lines", () => {
      renderWith(history);
      expect(lines()).toEqual(["Bensecond", "Youthird", "Benfourth"]);
      const log = screen.getByRole("log", { name: "Recent messages" });
      // Not focusable clutter
      expect(log.querySelector("[tabindex], button, a")).toBeNull();
    });

    it("updates live: a new message pushes the oldest out", () => {
      const view = renderWith(history);
      view.rerender(
        <QuickChat
          onSend={() => {}}
          onClose={() => {}}
          chat={[...history, line("a", 7, "fifth")]}
          nameMap={names}
          clientId="me"
        />,
      );
      expect(lines()).toEqual(["Youthird", "Benfourth", "Annfifth"]);
    });

    it("shows nothing without conversation", () => {
      renderWith([line("a", 1, "5", "play"), line("b", 2, "9", "seek")]);
      expect(screen.queryByRole("log")).toBeNull();
    });
  });

  describe("emoji picker", () => {
    it("opens from the emoji button", () => {
      const { emojiButton, picker, clickEmojiButton } = setup();
      expect(emojiButton().getAttribute("aria-expanded")).toBe("false");
      expect(picker()).toBeNull();
      clickEmojiButton();
      expect(picker()).toBeTruthy();
      expect(emojiButton().getAttribute("aria-expanded")).toBe("true");
      // Keys in the picker (its search box) are kept from the player shortcuts
      expect(picker()!.hasAttribute("data-no-shortcuts")).toBe(true);
    });

    it("inserts at the caret, keeps focus in the input and stays open for more picks", () => {
      const { input, type, clickEmojiButton, pick, picker } = setup();
      type("hello world");
      input.setSelectionRange(5, 5);
      clickEmojiButton();
      pick();
      expect(input.value).toBe("hello🎉 world");
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(7);
      pick();
      expect(input.value).toBe("hello🎉🎉 world");
      expect(input.selectionStart).toBe(9);
      expect(picker()).toBeTruthy();
    });

    it("replaces the selection", () => {
      const { input, type, clickEmojiButton, pick } = setup();
      type("hello world");
      input.setSelectionRange(6, 11);
      clickEmojiButton();
      pick();
      expect(input.value).toBe("hello 🎉");
    });

    it("pauses the countdown while open and restarts it after closing empty", () => {
      const { onClose, wait, ring, clickEmojiButton, input } = setup();
      wait(4_000);
      clickEmojiButton();
      expect(ring()).toBeNull();
      // Focus moving into the picker doesn't close the empty quick chat either
      act(() => {
        fireEvent.blur(input);
      });
      wait(30_000);
      expect(onClose).not.toHaveBeenCalled();
      clickEmojiButton();
      expect(ring()).toBeTruthy();
      wait(4_900);
      expect(onClose).not.toHaveBeenCalled();
      wait(200);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("closing it with text keeps the countdown off", () => {
      const { onClose, wait, ring, clickEmojiButton, pick } = setup();
      clickEmojiButton();
      pick();
      clickEmojiButton();
      expect(ring()).toBeNull();
      wait(20_000);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("Esc closes only the picker first, then the quick chat", () => {
      const { onClose, input, picker, clickEmojiButton, esc } = setup();
      clickEmojiButton();
      // From the picker's search box
      esc(screen.getByLabelText("Search emoji"));
      expect(picker()).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
      // From the input
      clickEmojiButton();
      esc(input);
      expect(picker()).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      esc(input);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("Esc in the picker reaches the player's key handler already handled", () => {
      const { clickEmojiButton, esc } = setup();
      clickEmojiButton();
      const seen = vi.fn();
      const onKey = (e: KeyboardEvent) => seen(e.defaultPrevented);
      window.addEventListener("keydown", onKey);
      try {
        esc(screen.getByLabelText("Search emoji"));
      } finally {
        window.removeEventListener("keydown", onKey);
      }
      expect(seen).not.toHaveBeenCalledWith(false);
    });

    it("a press outside closes it (even where clicks are stopped); presses on the bar or in it don't", () => {
      const { input, picker, clickEmojiButton, ring } = setup();
      clickEmojiButton();
      const press = (el: Element) =>
        act(() => {
          fireEvent.pointerDown(el);
        });
      press(input);
      press(screen.getByLabelText("Search emoji"));
      expect(picker()).toBeTruthy();
      // Like the player's scrims, which stop propagation
      const scrim = document.createElement("div");
      scrim.addEventListener("pointerdown", (e) => e.stopPropagation());
      document.body.append(scrim);
      try {
        press(scrim);
      } finally {
        scrim.remove();
      }
      expect(picker()).toBeNull();
      expect(ring()).toBeTruthy();
    });

    it("renders into the player container", () => {
      const container = document.createElement("div");
      document.body.append(container);
      try {
        const { clickEmojiButton, picker } = setup(container);
        clickEmojiButton();
        expect(picker()!.parentElement).toBe(container);
      } finally {
        container.remove();
      }
    });
  });
});

describe("QuickChat", () => {
  it("Esc closes without sending; other keys don't", () => {
    const onClose = vi.fn();
    const onSend = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <QuickChat onSend={onSend} onClose={onClose} />
      </div>,
      { wrapper: MantineProvider },
    );
    const input = screen.getByLabelText("Message everyone");
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "a" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    // The Esc doesn't reach the player's handler
    expect(outer).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("blur closes it only when empty", () => {
    const onClose = vi.fn();
    render(<QuickChat onSend={() => {}} onClose={onClose} />, {
      wrapper: MantineProvider,
    });
    const input = screen.getByLabelText("Message everyone");
    fireEvent.change(input, { target: { value: "draft" } });
    fireEvent.blur(input);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    expect(onClose).toHaveBeenCalled();
  });

  it("Enter that confirms an input method's candidate doesn't submit", () => {
    render(<QuickChat onSend={() => {}} onClose={() => {}} />, {
      wrapper: MantineProvider,
    });
    const input = screen.getByLabelText("Message everyone");
    fireEvent.change(input, { target: { value: "にほん" } });
    // fireEvent returns false when the default (submitting the form) was prevented
    expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(
      false,
    );
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(
      false,
    );
    expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 13 })).toBe(true);
  });

  it("Enter on whitespace just closes", () => {
    const onClose = vi.fn();
    const onSend = vi.fn();
    render(<QuickChat onSend={onSend} onClose={onClose} />, {
      wrapper: MantineProvider,
    });
    const input = screen.getByLabelText("Message everyone");
    fireEvent.change(input, { target: { value: "  " } });
    fireEvent.submit(input.closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

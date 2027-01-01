import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, act } from "@testing-library/react";
import { ChatOverlay } from "./ChatOverlay";

afterEach(cleanup);

const props = {
  nameMap: { a: "Alex" },
  clientId: "me",
  mediaName: (u?: string) => u ?? "",
  chatting: false,
};

vi.mock("emoji-mart", () => ({
  Picker: class {
    constructor() {
      return document.createElement("div");
    }
  },
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ChatOverlay", () => {
  it("shows lines without a person without a name", () => {
    const { rerender, container } = render(
      <ChatOverlay {...props} chat={[]} />,
    );
    rerender(
      <ChatOverlay
        {...props}
        chat={[
          {
            id: "",
            cmd: "nowPlaying",
            msg: JSON.stringify({ via: "queue", title: "Spring" }),
            timestamp: "t1",
          },
          { id: "a", msg: "hi", timestamp: "t2" },
        ]}
      />,
    );
    expect(
      screen.getByText("Now playing Spring (from the queue)"),
    ).toBeTruthy();
    const names = [...container.querySelectorAll("b")].map(
      (b) => b.textContent,
    );
    expect(names).toEqual(["Alex"]);
  });
});

describe("ChatOverlay", () => {
  const base = {
    nameMap: { a: "Alex" },
    clientId: "me",
    mediaName: (u?: string) => u ?? "",
    chatting: false,
  };
  const line = (n: number, over: Partial<ChatMessage> = {}) =>
    ({ id: "a", msg: `m${n}`, timestamp: `t${n}`, ...over }) as ChatMessage;

  it("doesn't replay history, then shows new lines with names", () => {
    const { rerender, container } = render(
      <ChatOverlay {...base} chat={[line(0)]} />,
    );
    expect(screen.queryByText("m0")).toBeNull();
    rerender(
      <ChatOverlay
        {...base}
        chatting
        chat={[
          line(0),
          line(1, { id: "me" }),
          line(2, { id: "zed" }),
          line(3, { cmd: "pause", msg: "60" }),
          // Unknown commands have no text and are skipped
          line(4, { cmd: "mystery" }),
        ]}
      />,
    );
    const names = [...container.querySelectorAll("b")].map(
      (b) => b.textContent,
    );
    expect(names).toEqual(["You", "Someone", "Alex"]);
    expect(screen.getByText("paused the video at 01:00")).toBeTruthy();
    expect(
      screen.getByText("paused the video at 01:00").getAttribute("data-system"),
    ).toBe("true");
    expect(container.firstElementChild!.getAttribute("data-chatting")).toBe(
      "true",
    );
  });

  it("only unknown commands: nothing to show", () => {
    const { rerender, container } = render(<ChatOverlay {...base} chat={[]} />);
    rerender(<ChatOverlay {...base} chat={[line(1, { cmd: "mystery" })]} />);
    expect(container.firstElementChild!.children).toHaveLength(0);
    // Re-rendering with the same lines adds nothing
    rerender(<ChatOverlay {...base} chat={[line(1, { cmd: "mystery" })]} />);
    expect(container.firstElementChild!.children).toHaveLength(0);
  });

  it("keeps the last 4 and fades each one out", () => {
    vi.useFakeTimers();
    const { rerender, container } = render(<ChatOverlay {...base} chat={[]} />);
    const lines = [1, 2, 3, 4, 5].map((n) => line(n));
    rerender(<ChatOverlay {...base} chat={lines} />);
    const bubbles = () => [...container.firstElementChild!.children];
    expect(bubbles().map((b) => b.textContent)).toEqual([
      "Alexm2",
      "Alexm3",
      "Alexm4",
      "Alexm5",
    ]);
    act(() => {
      vi.advanceTimersByTime(8_000);
    });
    expect(
      bubbles().every((b) => b.getAttribute("data-leaving") === "true"),
    ).toBe(true);
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(bubbles()).toHaveLength(0);
  });

  it("clears its timers on unmount", () => {
    vi.useFakeTimers();
    const clear = vi.spyOn(window, "clearTimeout");
    const { rerender, unmount } = render(<ChatOverlay {...base} chat={[]} />);
    rerender(<ChatOverlay {...base} chat={[line(1)]} />);
    unmount();
    expect(clear).toHaveBeenCalledTimes(2);
  });
});

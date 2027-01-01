// Chat lines, reactions and the unread count.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useStore } from "./useStore";
import { createInitialRoomState, type RoomState } from "../roomState";
import { useChat } from "./useChat";

function useRoomStore(init: Partial<RoomState> = {}) {
  return useStore(() => ({ ...createInitialRoomState(), ...init }));
}

describe("useChat", () => {
  const play = vi.fn(async () => {});
  beforeEach(() => {
    play.mockClear();
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        return { play };
      }),
    );
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function setup(init: Partial<RoomState> = {}) {
    const chatRef = { current: null as any };
    const hook = renderHook(() => {
      const [state, store] = useRoomStore(init);
      return { state, store, chat: useChat({ store, chatRef }) };
    });
    return { ...hook, chatRef };
  }
  const msg = (id: string, ts: string, extra: Partial<ChatMessage> = {}) =>
    ({ id, timestamp: ts, msg: "hi", ...extra }) as ChatMessage;

  it("counts unread messages and plays a sound when the chat tab isn't showing", () => {
    const { result } = setup({ currentTab: "people" });
    act(() => result.current.chat.onMessage(msg("a", "1")));
    expect(result.current.state.unreadCount).toBe(1);
    expect(play).toHaveBeenCalled();
  });

  it("no sound or unread count while reading the chat, and none for system lines", () => {
    const { result } = setup({ currentTab: "chat" });
    act(() => result.current.chat.onMessage(msg("a", "1")));
    expect(result.current.state.unreadCount).toBe(0);
    expect(play).not.toHaveBeenCalled();
    act(() => result.current.store.set({ currentTab: "none" }));
    act(() => result.current.chat.onMessage(msg("a", "2", { system: true })));
    expect(play).not.toHaveBeenCalled();
  });

  it("respects the 'disable chat sound' setting", () => {
    window.localStorage.setItem(
      "watchparty-setting",
      JSON.stringify({ disableChatSound: true }),
    );
    const { result } = setup({ currentTab: "people" });
    act(() => result.current.chat.onMessage(msg("a", "1")));
    expect(play).not.toHaveBeenCalled();
  });

  it("counts chat inits", () => {
    const { result } = setup();
    act(() => result.current.chat.onInit([msg("a", "1")]));
    act(() => result.current.chat.onInit([]));
    expect(result.current.state.chatInitCount).toBe(2);
    expect(result.current.state.chat).toEqual([]);
  });

  it("scrolls down when a reaction lands on the last message near the bottom", () => {
    vi.useFakeTimers();
    const { result, chatRef } = setup({
      chat: [msg("a", "1"), msg("b", "2")],
    });
    const scrollToBottom = vi.fn();
    chatRef.current = { state: { isNearBottom: true }, scrollToBottom };
    const reaction = (msgId: string, ts: string) => ({
      user: "c",
      value: "🎉",
      msgId,
      msgTimestamp: ts,
    });
    // Unknown message: ignored
    act(() => result.current.chat.onAddReaction(reaction("zz", "9")));
    // Not the last message: no scroll
    act(() => result.current.chat.onAddReaction(reaction("a", "1")));
    vi.runAllTimers();
    expect(scrollToBottom).not.toHaveBeenCalled();
    act(() => result.current.chat.onAddReaction(reaction("b", "2")));
    vi.runAllTimers();
    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    expect(result.current.state.chat[1].reactions).toEqual({ "🎉": ["c"] });
  });
});

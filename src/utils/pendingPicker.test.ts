import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PENDING_PICKER_KEY,
  setPendingPicker,
  takePendingPicker,
} from "./pendingPicker";

const target = { kind: "search", query: "" } as const;

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("the pending picker", () => {
  it("is taken once, by its own room", () => {
    setPendingPicker("/brave-otter", target, 1000);
    expect(takePendingPicker("calm-fox", 1000)).toBeNull();
    expect(takePendingPicker("brave-otter", 1000)).toEqual(target);
    expect(takePendingPicker("brave-otter", 1000)).toBeNull();
  });

  it("goes stale after a couple of minutes", () => {
    setPendingPicker("r", target, 0);
    expect(takePendingPicker("r", 3 * 60 * 1000)).toBeNull();
  });

  it("ignores junk and storage that fails", () => {
    window.sessionStorage.setItem(PENDING_PICKER_KEY, "{nope");
    expect(takePendingPicker("r")).toBeNull();
    window.sessionStorage.setItem(
      PENDING_PICKER_KEY,
      JSON.stringify({ roomId: "r", at: Date.now(), target: 5 }),
    );
    expect(takePendingPicker("r")).toBeNull();
    window.sessionStorage.setItem(PENDING_PICKER_KEY, "null");
    expect(takePendingPicker("r")).toBeNull();
    vi.spyOn(window.sessionStorage, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    window.sessionStorage.removeItem(PENDING_PICKER_KEY);
    expect(() => setPendingPicker("r", target)).not.toThrow();
    expect(takePendingPicker("r")).toBeNull();
  });
});

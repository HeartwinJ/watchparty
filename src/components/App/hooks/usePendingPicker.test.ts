import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { setPendingPicker } from "../../../utils/pendingPicker";
import { usePendingPicker } from "./usePendingPicker";

describe("usePendingPicker", () => {
  it("opens the picker Home left for this room, once", () => {
    const target = { kind: "search", query: "heat" } as const;
    setPendingPicker("r1", target);
    const open = vi.fn();
    const { rerender } = renderHook(() => usePendingPicker("r1", open));
    rerender();
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(target);
    const other = vi.fn();
    renderHook(() => usePendingPicker("r2", other));
    expect(other).not.toHaveBeenCalled();
  });
});

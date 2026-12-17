import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.fn();
vi.mock("../../router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../router")>()),
  navigate: (...a: unknown[]) => navigate(...a),
}));
const toast = vi.fn();
vi.mock("../App/ui/toast", () => ({ toast: (...a: unknown[]) => toast(...a) }));
let streams = true;
vi.mock("../../api/addons", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/addons")>()),
  probeAddonsStatus: async () => streams,
}));
const createRoom = vi.fn();
vi.mock("../../utils/rooms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/rooms")>()),
  createRoom: (...a: unknown[]) => createRoom(...a),
}));
const showYourRooms = vi.fn();
vi.mock("../../utils/myRooms", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/myRooms")>()),
  showYourRooms: () => showYourRooms(),
}));

const { watchTitle, focusHomeSearch, HOME_SEARCH_ID } = await import("./watch");
const { RoomLimitError } = await import("../../utils/rooms");
const { takePendingPicker } = await import("../../utils/pendingPicker");

const target = { kind: "search", query: "" } as const;

beforeEach(() => {
  streams = true;
  navigate.mockClear();
  toast.mockClear();
  createRoom.mockReset();
  showYourRooms.mockClear();
  window.sessionStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("watchTitle", () => {
  it("a new room: leaves the picker for it before going there", async () => {
    createRoom.mockImplementation(
      async (o: { beforeNavigate: (id: string) => void }) =>
        o.beforeNavigate("/fresh"),
    );
    expect(await watchTitle(target, "Heat")).toBe(true);
    expect(takePendingPicker("fresh")).toEqual(target);
  });

  it("a chosen room: goes there with the picker", async () => {
    const ask = vi.fn((_t: string, run: (id?: string) => Promise<unknown>) =>
      run("quiet-fox"),
    );
    expect(await watchTitle(target, "Heat", ask as never)).toBe(true);
    expect(ask).toHaveBeenCalledWith("Heat", expect.any(Function));
    expect(navigate).toHaveBeenCalledWith("/watch/quiet-fox");
    expect(createRoom).not.toHaveBeenCalled();
    expect(takePendingPicker("quiet-fox")).toEqual(target);
  });

  it("cancelling does nothing", async () => {
    expect(
      await watchTitle(target, "Heat", (async () => undefined) as never),
    ).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says why a room couldn't be made", async () => {
    createRoom.mockRejectedValue(new RoomLimitError(3));
    expect(await watchTitle(target, "Heat")).toBe(false);
    expect(showYourRooms).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/3 rooms/), {
      tone: "danger",
      id: "wp-create-room",
    });
    createRoom.mockRejectedValue(new Error("500"));
    await watchTitle(target, "Heat");
    expect(toast).toHaveBeenLastCalledWith(
      "Couldn't create a room. Try again in a moment.",
      { tone: "danger", id: "wp-create-room" },
    );
  });

  it("without streams, offers to paste a link", async () => {
    streams = false;
    expect(await watchTitle(target, "Heat")).toBe(false);
    expect(createRoom).not.toHaveBeenCalled();
    const input = document.createElement("input");
    input.id = HOME_SEARCH_ID;
    document.body.append(input);
    toast.mock.calls[0][1].action.onClick();
    expect(document.activeElement).toBe(input);
    input.remove();
    expect(() => focusHomeSearch()).not.toThrow();
  });
});

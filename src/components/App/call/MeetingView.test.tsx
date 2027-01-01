// The meeting view (nothing playing, people in the call): one tile per member with video or avatar, speaking,
// muted, camera off, reconnecting and "You"; the bar's Join call / mic / camera / Play something.
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetingView } from "./MeetingView";
import { initialCallState, type CallUiState } from "./callReducer";
import { useRoomUi } from "../ui/RoomUi";
import { renderWithPlayerRoom } from "../../../test/playerRoom";
import { FakeTrack } from "../../../test/browserFakes";

vi.mock("../ui/toast", () => ({ toast: vi.fn() }));

const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const member = (clientId: string, extra: Partial<CallMember> = {}) => ({
  clientId,
  session: `${clientId.slice(0, 8)}session`,
  muted: false,
  camera: false,
  joinedAt: 1,
  reconnecting: false,
  wantsVideo: true,
  ...extra,
});

/** Shows the RoomUi state the bar changes */
const UiProbe = () => {
  const ui = useRoomUi();
  return (
    <span
      data-testid="ui"
      data-picker={ui.pickerOpen}
      data-call-panel={ui.callPanelOpen}
    />
  );
};

function setup(
  call: Partial<CallUiState>,
  { fullscreen = false, phone = false } = {},
) {
  return renderWithPlayerRoom(
    (room) => (
      <>
        <MeetingView room={room} fullscreen={fullscreen} phone={phone} />
        <UiProbe />
      </>
    ),
    {
      state: {
        roomMedia: "",
        nameMap: { me: "Me", [BOB]: "Bob", [CAT]: "Cat" },
        call: {
          ...initialCallState({ pushToTalk: false, ducking: false }),
          ...call,
        },
      },
    },
  );
}

const tile = (name: RegExp) => screen.getByRole("group", { name });
const tiles = () =>
  [...document.querySelectorAll("[data-client-id]")].map((el) =>
    el.getAttribute("data-client-id"),
  );

beforeEach(() => {
  // happy-dom has no layout: give the grid area a desktop size
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(640);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("MeetingView", () => {
  it("one tile per member in join order, us as You, with mic and camera state", () => {
    setup({
      status: "joined",
      session: "mesession",
      muted: true,
      members: [
        member(BOB, { muted: true }),
        member("me", { session: "mesession" }),
        member(CAT),
      ],
    });
    expect(tiles()).toEqual([BOB, "me", CAT]);
    expect(tile(/^Bob, muted, camera off$/)).toBeTruthy();
    // Our own tile follows this device (muted here), not the server's echo
    expect(tile(/^You, muted, camera off$/)).toBeTruthy();
    expect(tile(/^Cat, camera off$/)).toBeTruthy();
    expect(screen.getByText("3 in the call")).toBeTruthy();
    // 3 people on a landscape player: 2 × 2, 16:9 tiles that fit
    const el = tile(/^Bob/) as HTMLElement;
    const w = parseFloat(el.style.width);
    const h = parseFloat(el.style.height);
    expect(Math.abs(w / h - 16 / 9)).toBeLessThan(0.02);
    expect(2 * h + 8).toBeLessThanOrEqual(640);
  });

  it.each([
    [false, /^You, muted, camera off$/],
    [true, /^You, camera off$/],
  ])("with push to talk our tile follows the key (held: %s)", (held, name) => {
    setup({
      status: "joined",
      session: "mesession",
      pushToTalk: true,
      pttHeld: held,
      members: [member("me", { session: "mesession" })],
    });
    expect(tile(name)).toBeTruthy();
  });

  it("shows live camera video, our own mirrored; an avatar until frames arrive", () => {
    const r = setup({
      status: "joined",
      session: "mesession",
      camera: true,
      members: [
        member("me", { session: "mesession", camera: true }),
        member(BOB, { camera: true }),
        member(CAT, { camera: true }),
      ],
    });
    const bobTrack = new FakeTrack("video");
    const catTrack = new FakeTrack("video");
    catTrack.muted = true;
    act(() => {
      r.call.video.setLocal(new FakeTrack("video") as any);
      r.call.video.addRemote(BOB, bobTrack as any);
      r.call.video.addRemote(CAT, catTrack as any);
    });
    const mine = tile(/^You/).querySelector("video");
    expect(mine?.getAttribute("data-mirrored")).toBe("true");
    expect(tile(/^Bob/).querySelector("video")).not.toBeNull();
    expect(tile(/^Bob/).getAttribute("data-video")).toBe("true");
    // Cat's camera is on but no frames yet: avatar
    expect(tile(/^Cat, camera on/).querySelector("video")).toBeNull();
    act(() => {
      catTrack.muted = false;
      catTrack.dispatch("unmute");
    });
    expect(tile(/^Cat/).querySelector("video")).not.toBeNull();
    // Bob turns the camera off (server state): back to the avatar
    r.setState({
      call: {
        ...r.store().get().call,
        members: [
          member("me", { session: "mesession", camera: true }),
          member(BOB, { camera: false }),
          member(CAT, { camera: true }),
        ],
      },
    });
    expect(tile(/^Bob, camera off/).querySelector("video")).toBeNull();
  });

  it("speaking ring and reconnecting", () => {
    setup({
      status: "joined",
      session: "mesession",
      speaking: [BOB],
      peers: { [CAT]: "reconnecting" },
      members: [
        member("me", { session: "mesession" }),
        member(BOB),
        member(CAT),
      ],
    });
    expect(tile(/^Bob, camera off, speaking$/).dataset.speaking).toBe("true");
    expect(tile(/^Cat, camera off, reconnecting$/).textContent).toContain(
      "Reconnecting…",
    );
    expect(tile(/^You/).dataset.speaking).toBeUndefined();
  });

  it("not in the call: avatars only (no peer connections), Join call opens the call panel", () => {
    const r = setup({ members: [member(BOB, { camera: true })] });
    act(() => r.call.video.addRemote(BOB, new FakeTrack("video") as any));
    expect(tile(/^Bob, camera on$/).querySelector("video")).toBeNull();
    expect(tiles()).toEqual([BOB]);
    expect(screen.queryByRole("button", { name: /microphone/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Join call" }));
    expect(screen.getByTestId("ui").dataset.callPanel).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Play something" }));
    expect(screen.getByTestId("ui").dataset.picker).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Pick together" }));
    expect(r.pick.open).toHaveBeenCalled();
  });

  it("in fullscreen (no top bar) Join call joins right away", () => {
    const r = setup(
      { members: [member(BOB)] },
      { fullscreen: true, phone: true },
    );
    r.call.join = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "Join call" }));
    expect(r.call.join).toHaveBeenCalled();
    expect(screen.getByTestId("ui").dataset.callPanel).toBe("false");
  });

  it("in the call the bar has the mic and the camera", () => {
    const r = setup({
      status: "joined",
      session: "mesession",
      members: [member("me", { session: "mesession" })],
    });
    r.call.toggleCamera.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Turn camera on" }));
    expect(r.call.toggleCamera).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Mute microphone" }));
    expect(r.call.toggleMute).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
  });
});

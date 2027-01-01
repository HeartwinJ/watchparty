// The server closes this tab's connection for good when the same person opens the room in another tab (or they're
// removed): nothing here may go on recording the screen, the camera or the microphone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  FakeStream,
  FakeTrack,
  installAudioContext,
  installMediaDevices,
  installRTCPeerConnection,
  type FakeMediaDevices,
} from "../../../test/browserFakes";

vi.mock(
  "socket.io-client",
  async () => (await import("../../../test/fakeSocket")).socketIoModule,
);
vi.mock("../../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/api")>()),
  apiFetch: async () => new Response("{}"),
}));
vi.mock("../../../utils/generateName", () => ({
  generateName: async () => "Random Name",
}));
vi.mock("../../../utils/iceServers", () => ({ getIceServers: async () => [] }));
vi.mock("../../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/utils")>()),
  testAutoplay: async () => true,
}));

const { sockets, resetSockets } = await import("../../../test/fakeSocket");
const { useRoom } = await import("./useRoom");

const host = (video: string) => ({
  video,
  videoTS: 0,
  subtitle: "",
  paused: false,
  playbackRate: 1,
  loop: false,
});

let devices: FakeMediaDevices;
beforeEach(() => {
  resetSockets();
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.body.innerHTML = '<video id="leftVideo"></video>';
  const video = document.getElementById("leftVideo") as HTMLVideoElement;
  video.play = vi.fn(async () => {});
  video.pause = vi.fn();
  devices = installMediaDevices();
  installAudioContext();
  installRTCPeerConnection();
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup() {
  const hook = renderHook(() => useRoom("taken-over"));
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  await act(async () => socket.receive("connect"));
  const room = () => hook.result.current;
  const takenOver = () =>
    act(async () => socket.receive("disconnect", "io server disconnect"));
  return { socket, room, takenOver };
}
const live = () =>
  devices.tracks.filter((t) => t.readyState === "live").map((t) => t.label);

describe("another tab took over", () => {
  it("a screen share stops recording", async () => {
    const { socket, room, takenOver } = await setup();
    await act(() => room().share.startScreenShare());
    await act(async () =>
      socket.receive("REC:host", host(`screenshare://${room().clientId}`)),
    );
    expect(live()).toEqual(["Screen 1", "Tab audio"]);
    await takenOver();
    expect(live()).toEqual([]);
    expect(room().state.isPublishing).toBe(false);
  });

  it("a screen picked only afterwards isn't recorded", async () => {
    const { room, takenOver } = await setup();
    let pick = (_s: FakeStream) => {};
    devices.getDisplayMedia.mockReturnValueOnce(
      new Promise((resolve) => (pick = resolve)),
    );
    const starting = room().share.startScreenShare();
    await takenOver();
    const screen = new FakeTrack("video", "Screen 2");
    await act(async () => {
      pick(new FakeStream([screen]));
      await starting;
    });
    expect(screen.readyState).toBe("ended");
  });

  it("the camera and microphone of the call stop", async () => {
    const { room, takenOver } = await setup();
    await act(() => room().call.join());
    await act(async () => void (await room().call.setCamera(true)));
    expect(live()).toEqual(["Desk mic", "Desk cam"]);
    await takenOver();
    expect(live()).toEqual([]);
    expect(room().state.call).toMatchObject({ status: "idle", camera: false });
  });

  it("so do those of the preview before joining", async () => {
    const { room, takenOver } = await setup();
    await act(() => room().call.startPreview());
    await act(async () => void (await room().call.setCamera(true)));
    expect(live()).toEqual(["Desk mic", "Desk cam"]);
    await takenOver();
    expect(live()).toEqual([]);
    expect(room().state.call.camera).toBe(false);
  });

  it("and ones that were only just being opened", async () => {
    const { room, takenOver } = await setup();
    const opened: FakeTrack[] = [];
    const waiting: (() => void)[] = [];
    devices.getUserMedia.mockImplementation(
      (c: { audio?: unknown }) =>
        new Promise((resolve) => {
          waiting.push(() => {
            const track = new FakeTrack(c.audio ? "audio" : "video");
            opened.push(track);
            resolve(new FakeStream([track]));
          });
        }),
    );
    const preview = room().call.startPreview();
    const camera = room().call.setCamera(true);
    await waitFor(() => expect(waiting).toHaveLength(2));
    await takenOver();
    await act(async () => {
      waiting.forEach((open) => open());
      await Promise.all([preview, camera]);
    });
    expect(opened.map((t) => t.readyState)).toEqual(["ended", "ended"]);
    expect(room().state.call).toMatchObject({
      camera: false,
      cameraBusy: false,
    });
  });
});

it("a connection that's only interrupted keeps all of them", async () => {
  const { socket, room } = await setup();
  await act(() => room().share.startScreenShare());
  await act(() => room().call.join());
  await act(async () => socket.receive("disconnect", "transport close"));
  expect(live()).toEqual(["Screen 1", "Tab audio", "Desk mic"]);
});

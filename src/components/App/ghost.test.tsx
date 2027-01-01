// Ghost spectate on the room page: after REC:ghost the page is view only (no chat input, queue edits, playback
// controls, picker or call), sends nothing but CMD:askHost, and "Join visibly" reconnects with ?visible=1.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "socket.io-client",
  async () => (await import("../../test/fakeSocket")).socketIoModule,
);
vi.mock("../../utils/generateName", () => ({
  generateName: async () => "Sam",
}));
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: vi.fn(async () => new Response("[]")),
}));
vi.mock("../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/utils")>()),
  testAutoplay: async () => true,
}));

const { sockets, resetSockets, ioMock } = await import("../../test/fakeSocket");
const { App } = await import("./App");
const { AuthContext } = await import("../AuthGate/AuthGate");
const { installHttp, status } = await import("../../test/fakeHttp");
const { createRoomCommands } = await import("./socketEvents");

const VIDEO = "https://example.com/v.mp4";

beforeEach(() => {
  // The player looks into the video first: unreadable, so it plays directly
  installHttp({ [`GET ${VIDEO}`]: () => status(404) });
  resetSockets();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/watch/ghost-room");
});
afterEach(() => cleanup());

async function renderRoom() {
  render(
    <MantineProvider env="test">
      <AuthContext.Provider
        value={{
          authRequired: true,
          role: "account",
          user: { id: "admin", username: "admin", platformOwner: true },
          logout: async () => {},
          login: () => {},
          roomAccessLost: () => {},
        }}
      >
        <App urlRoomId="ghost-room" />
      </AuthContext.Provider>
    </MantineProvider>,
  );
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  await act(async () => socket.receive("connect"));
  await act(async () => {
    socket.receive("REC:roomHost", { isHost: false, canControl: true });
    socket.receive("roster", [{ id: "bob" }]);
    socket.receive("REC:nameMap", { bob: "Bob" });
    socket.receive("playlist", [
      { name: "Next one", channel: "", duration: 0, url: VIDEO, type: "file" },
    ]);
    socket.receive("REC:chat", {
      id: "bob",
      msg: "hi",
      timestamp: new Date().toISOString(),
    });
  });
  return socket;
}

const becomeGhost = async (socket: (typeof sockets)[number]) => {
  await act(async () => socket.receive("REC:ghost", { active: true }));
};

const queryOpt = (index: number) =>
  (ioMock.mock.calls[index]?.[1] as { query: Record<string, string> }).query;

describe("ghost spectate (room page)", () => {
  it("is a normal room until the server says this socket is a ghost", async () => {
    await renderRoom();
    expect(screen.queryByText(/Ghost mode/)).toBeNull();
    expect(screen.getAllByLabelText("Message").length).toBeGreaterThan(0);
    expect(queryOpt(0).visible).toBeUndefined();
  });

  it("goes view only: no chat input, queue edits, picker, call or room settings", async () => {
    const socket = await renderRoom();
    await becomeGhost(socket);
    await act(async () =>
      socket.receive("REC:host", {
        video: "",
        videoTS: 0,
        subtitle: "",
        playbackRate: 1,
        paused: true,
        loop: false,
        subtitleOffset: 0,
        subtitleScale: 1,
      }),
    );
    expect(screen.getByText("Inspecting — nobody can see you")).toBeTruthy();
    expect(screen.queryAllByLabelText("Message")).toEqual([]);
    expect(
      screen.getAllByText("View only: you're inspecting this room.").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Add reaction/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Voice call/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Choose something to watch/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to queue" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Options for Next/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove Next/ })).toBeNull();
    expect(screen.queryByText("Play something")).toBeNull();
    expect(
      screen.getByText("Waiting for someone in the room to play something."),
    ).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getAllByTitle("Room settings")[0]);
    });
    expect(
      await screen.findByText(
        /You're inspecting this room, so you can't change/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Require a password")).toBeNull();
  });

  it("sends nothing the room could notice, but still asks for the host state", async () => {
    const socket = await renderRoom();
    await becomeGhost(socket);
    socket.emitted.length = 0;
    await act(async () => {
      socket.receive("REC:host", {
        video: VIDEO,
        videoTS: 0,
        subtitle: "",
        playbackRate: 1,
        paused: true,
        loop: false,
        subtitleOffset: 0,
        subtitleScale: 1,
      });
    });
    // The player has no controls that act for everyone; the subtitles menu only works on this device
    expect(
      screen.getByRole("toolbar", { name: "Player controls" }),
    ).toBeTruthy();
    for (const name of ["Play", "Pause", "Loop", "Back 10 seconds"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /Playback speed/ })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
    });
    expect(await screen.findByText("Timing offset")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Search subtitles…" }),
    ).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Offset applies to" }),
    ).toBeNull();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Subtitles 0.1 seconds later" }),
      );
    });
    // Keyboard: play/pause, seek, picker, quick chat
    await act(async () => {
      for (const key of ["k", "ArrowRight", "/", "c", "l"]) {
        fireEvent.keyDown(window, { key });
      }
    });
    await act(async () =>
      socket.receive("REC:readyCheck", {
        active: true,
        waitingFor: ["bob"],
        deadline: Date.now() + 30000,
        reason: "buffering",
        trigger: "bob",
      }),
    );
    expect(screen.queryByText(/Resume now/)).toBeNull();
    expect(socket.emitted.filter(([e]) => e !== "CMD:askHost")).toEqual([]);
  });

  it("joins visibly: reconnects with ?visible=1 and keeps it in the URL", async () => {
    const socket = await renderRoom();
    await becomeGhost(socket);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Join visibly" }));
    });
    await waitFor(() => expect(sockets).toHaveLength(2));
    expect(socket.disconnected).toBe(true);
    expect(queryOpt(1).visible).toBe("1");
    expect(window.location.search).toBe("?visible=1");
    expect(screen.queryByText(/Ghost mode/)).toBeNull();
    const visible = sockets[1];
    await act(async () => visible.receive("connect"));
    expect(screen.getAllByLabelText("Message").length).toBeGreaterThan(0);
  });

  it("connects visibly straight away from a ?visible=1 link", async () => {
    window.history.replaceState(null, "", "/watch/ghost-room?visible=1");
    await renderRoom();
    expect(queryOpt(0).visible).toBe("1");
  });
});

describe("createRoomCommands while a ghost", () => {
  it("drops every command but CMD:askHost", () => {
    const emit = vi.fn();
    let ghost = true;
    const cmd = createRoomCommands(
      () => ({ emit }) as never,
      () => ghost,
    );
    cmd.play();
    cmd.sendChat("hi");
    cmd.call({ action: "leave" });
    cmd.reportTime(3);
    cmd.askHost();
    expect(emit.mock.calls).toEqual([["CMD:askHost"]]);
    ghost = false;
    cmd.play();
    expect(emit.mock.calls.at(-1)).toEqual(["CMD:play"]);
  });
});

// Owners vs room guests on the room page: guests don't get room management (settings, room password, removing
// people) or Home links, and never see the room password.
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
const generateName = vi.fn(async () => "Sam");
vi.mock("../../utils/generateName", () => ({
  generateName: () => generateName(),
}));
vi.mock("../../utils/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/api")>()),
  apiFetch: vi.fn(async () => new Response("[]")),
}));
vi.mock("../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/utils")>()),
  testAutoplay: async () => true,
}));

const { sockets } = await import("../../test/fakeSocket");
const { App } = await import("./App");
const { AuthContext } = await import("../AuthGate/AuthGate");

const PASSWORD = "otter-maple-42";

beforeEach(() => {
  sockets.length = 0;
  window.localStorage.clear();
});
afterEach(() => cleanup());

/** "owner" = signed in as the room's host, "member" = signed in, not the host, "guest" = anonymous */
async function renderRoom(
  role: "owner" | "member" | "guest",
  { askName = false }: { askName?: boolean } = {},
) {
  if (!askName) {
    // Guests are asked for a name once per device; most tests skip that
    window.localStorage.setItem("watchparty-name-confirmed", "1");
  }
  render(
    <MantineProvider env="test">
      <AuthContext.Provider
        value={{
          authRequired: true,
          role: role === "guest" ? "guest" : "account",
          user:
            role === "guest"
              ? null
              : { id: "u1", username: "sam", platformOwner: false },
          logout: async () => {},
          login: () => {},
          roomAccessLost: () => {},
        }}
      >
        <App urlRoomId="roles-room" />
      </AuthContext.Provider>
    </MantineProvider>,
  );
  await waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  await act(async () => socket.receive("connect"));
  // useRoom stores its client id in localStorage (getOrCreateClientId)
  const me = window.localStorage.getItem("watchparty-clientid") ?? "me";
  await act(async () => {
    socket.receive("roster", [{ id: me }, { id: "bob" }]);
    socket.receive("REC:nameMap", { [me]: "Sam", bob: "Bob" });
    // What the server sends each role
    socket.receive(
      "REC:roomAccess",
      role === "owner"
        ? { enabled: true, password: PASSWORD }
        : { enabled: true },
    );
    socket.receive("REC:roomHost", {
      isHost: role === "owner",
      canControl: role === "owner",
    });
  });
  return socket;
}

const openPeople = async () => {
  const tab = screen
    .getAllByRole("tab")
    .find((t) => /People/.test(t.textContent ?? ""));
  await act(async () => {
    fireEvent.click(tab!);
  });
};
const openSettings = async () => {
  await act(async () => {
    fireEvent.click(screen.getAllByTitle("Room settings")[0]);
  });
};

describe("room page roles", () => {
  it("owners can remove people, copy links with the password and manage the room password", async () => {
    const socket = await renderRoom("owner");
    await openPeople();
    expect(
      screen.getByRole("button", { name: "Options for Bob" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy with password" }),
    ).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Options for Bob" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText("Remove from room"));
    });
    expect(socket.emitted).toContainEqual([
      "CMD:kickUser",
      { userToBeKicked: "bob" },
    ]);

    await openSettings();
    expect(await screen.findByText("Require a password")).toBeTruthy();
    expect(screen.getByLabelText("Room password (hidden)")).toBeTruthy();
    expect(document.body.textContent).not.toContain(PASSWORD);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    });
    expect(screen.getByLabelText("Room password").textContent).toBe(PASSWORD);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    });
    expect(socket.emitted).toContainEqual([
      "CMD:roomPassword",
      { action: "regenerate" },
    ]);
  });

  it("owners can mute someone in the voice call or remove them from it", async () => {
    const socket = await renderRoom("owner");
    await act(async () =>
      socket.receive("REC:callState", {
        members: [
          {
            clientId: "bob",
            session: "bobsession1",
            muted: false,
            joinedAt: 1,
            reconnecting: false,
          },
        ],
      }),
    );
    await openPeople();
    expect(screen.getByLabelText("In the voice call")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Options for Bob" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText("Mute in call"));
    });
    expect(socket.emitted).toContainEqual([
      "CMD:callModerate",
      { action: "mute", clientId: "bob" },
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Options for Bob" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText("Remove from call"));
    });
    expect(socket.emitted).toContainEqual([
      "CMD:callModerate",
      { action: "remove", clientId: "bob" },
    ]);
  });

  it("guests get no room management, no Home link and never the password", async () => {
    await renderRoom("guest");
    await openPeople();
    expect(
      screen.queryByRole("button", { name: "Options for Bob" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Copy with password" }),
    ).toBeNull();
    expect(
      screen.getByText("They'll need the room password once."),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "WatchParty home" })).toBeNull();

    await openSettings();
    expect(
      await screen.findByText(/Only the room's host can change/),
    ).toBeTruthy();
    expect(screen.queryByText("Require a password")).toBeNull();
    expect(screen.queryByLabelText("Room title")).toBeNull();
    expect(document.body.textContent).not.toContain(PASSWORD);
  });

  it("the ready check switch asks the server and follows its REC:roomSettings", async () => {
    const socket = await renderRoom("owner");
    await openSettings();
    const toggle = (await screen.findByRole("switch", {
      name: /Ready check/,
    })) as HTMLInputElement;
    // On by default
    expect(toggle.checked).toBe(true);
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(socket.emitted).toContainEqual([
      "CMD:roomSettings",
      { readyCheck: false },
    ]);
    await act(async () => {
      socket.receive("REC:roomSettings", {
        title: "",
        readyCheck: false,
        nextEpisodeOffset: 25,
        autoSyncSubtitles: false,
        skipIntro: false,
        skipIntroFallback: 0,
      });
    });
    expect(
      (screen.getByRole("switch", { name: /Ready check/ }) as HTMLInputElement)
        .checked,
    ).toBe(false);
  });

  it("the auto-sync subtitles switch is a room setting for owners", async () => {
    const socket = await renderRoom("owner");
    await openSettings();
    const toggle = (await screen.findByRole("switch", {
      name: /Auto-sync subtitles/,
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(socket.emitted).toContainEqual([
      "CMD:roomSettings",
      { autoSyncSubtitles: true },
    ]);
    await act(async () => {
      socket.receive("REC:roomSettings", {
        title: "",
        readyCheck: false,
        nextEpisodeOffset: 25,
        autoSyncSubtitles: true,
      });
    });
    expect(
      (
        screen.getByRole("switch", {
          name: /Auto-sync subtitles/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    cleanup();
    sockets.length = 0;
    await renderRoom("guest");
    await openSettings();
    await screen.findByText(/Only the room's host can change/);
    expect(
      screen.queryByRole("switch", { name: /Auto-sync subtitles/ }),
    ).toBeNull();
  });

  it("owners can delete the room after confirming; guests can't", async () => {
    const socket = await renderRoom("owner");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText("Delete room"));
    });
    expect(
      await screen.findByText(/Everyone in it will be sent out/),
    ).toBeTruthy();
    expect(socket.emitted.some(([e]) => e === "CMD:deleteRoom")).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete room" }));
    });
    expect(socket.emitted).toContainEqual(["CMD:deleteRoom"]);

    cleanup();
    sockets.length = 0;
    await renderRoom("guest");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More options" }));
    });
    await screen.findByText("Room settings", { selector: "[role=menuitem] *" });
    expect(screen.queryByText("Delete room")).toBeNull();
  });

  it("shows everyone else that the room was deleted and forgets it", async () => {
    const socket = await renderRoom("guest");
    expect(window.localStorage.getItem("wp-recent-rooms")).toContain(
      "roles-room",
    );
    await act(async () => {
      socket.receive("REC:roomDeleted", { by: { id: "bob", name: "Bob" } });
    });
    expect(await screen.findByText("This room was deleted")).toBeTruthy();
    expect(screen.getByText(/Bob deleted this room/)).toBeTruthy();
    // Guests can't go Home
    expect(screen.queryByRole("button", { name: "Go home" })).toBeNull();
    expect(window.localStorage.getItem("wp-recent-rooms")).not.toContain(
      "roles-room",
    );
  });

  it("signed-in people who aren't the host get Home but no room controls", async () => {
    await renderRoom("member");
    await openPeople();
    expect(
      screen.queryByRole("button", { name: "Options for Bob" }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "WatchParty home" })).toBeTruthy();
    await openSettings();
    expect(
      await screen.findByText(/Only the room's host can change/),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(PASSWORD);
  });

  it("the host sees who's host and can make a signed-in person the host", async () => {
    const socket = await renderRoom("owner");
    const me = window.localStorage.getItem("watchparty-clientid")!;
    await act(async () => {
      socket.receive("roster", [
        { id: me, isAccount: true, isHost: true },
        { id: "bob", isAccount: true },
        { id: "ann", isAccount: false },
      ]);
      socket.receive("REC:nameMap", { [me]: "Sam", bob: "Bob", ann: "Ann" });
    });
    await openPeople();
    expect(screen.getByTitle("Room host")).toBeTruthy();
    // Anonymous guests can't become the host
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Options for Ann" }));
    });
    expect(await screen.findByText("Remove from room")).toBeTruthy();
    expect(screen.queryByText("Make host")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Options for Bob" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText("Make host"));
    });
    expect(socket.emitted).toContainEqual([
      "CMD:transferHost",
      { clientId: "bob" },
    ]);
    // The server moves the controls
    await act(async () => {
      socket.receive("REC:roomHost", { isHost: false, canControl: false });
      socket.receive("REC:chat", {
        id: me,
        cmd: "hostTransfer",
        msg: "bob",
        timestamp: new Date().toISOString(),
      });
    });
    expect(
      screen.queryByRole("button", { name: "Options for Bob" }),
    ).toBeNull();
  });

  it("asks an anonymous guest for a display name once, prefilled, and sends it", async () => {
    const socket = await renderRoom("guest", { askName: true });
    const dialog = await screen.findByRole("dialog", {
      name: "What should we call you?",
    });
    const input = screen.getByLabelText("Your name") as HTMLInputElement;
    // Prefilled with the random name
    expect(input.value).toBe("Sam");
    const join = screen.getByRole("button", { name: "Join the room" });
    await act(async () => {
      fireEvent.change(input, { target: { value: "   " } });
    });
    expect((join as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Enter a name")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Random name" }));
    });
    expect(input.value).toBe("Sam");
    await act(async () => {
      fireEvent.change(input, { target: { value: "  Popcorn Pete " } });
    });
    await act(async () => {
      fireEvent.click(join);
    });
    expect(socket.emitted).toContainEqual(["CMD:name", "Popcorn Pete"]);
    expect(window.localStorage.getItem("watchparty-name-confirmed")).toBe("1");
    expect(window.localStorage.getItem("watchparty-username")).toBe(
      "Popcorn Pete",
    );
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  });

  it("a random name that arrives after the guest typed their own doesn't replace it", async () => {
    await renderRoom("guest", { askName: true });
    const input = (await screen.findByLabelText(
      "Your name",
    )) as HTMLInputElement;
    let arrive!: (name: string) => void;
    generateName.mockImplementationOnce(
      () => new Promise((resolve) => (arrive = resolve)),
    );
    fireEvent.click(screen.getByRole("button", { name: "Random name" }));
    fireEvent.change(input, { target: { value: "Popcorn Pat" } });
    await act(async () => arrive("Icky Kite"));
    expect(input.value).toBe("Popcorn Pat");
  });

  it("doesn't ask signed-in people for a name", async () => {
    await renderRoom("member", { askName: true });
    expect(
      screen.queryByRole("dialog", { name: "What should we call you?" }),
    ).toBeNull();
  });

  it("takes the owner who deleted it Home", async () => {
    window.history.replaceState(null, "", "/watch/roles-room");
    const socket = await renderRoom("owner");
    const me = window.localStorage.getItem("watchparty-clientid");
    await act(async () => {
      socket.receive("REC:roomDeleted", { by: { id: me, name: "Sam" } });
    });
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByText("This room was deleted")).toBeNull();
  });
});

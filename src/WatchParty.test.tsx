// The whole app in one piece, every page and the real login, router and requests against a stand-in server: getting in
// (login, room password, invite, reset), what each role sees, and moving between pages.
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER, openApp, OWNER, quiet } from "./test/fakeApp";
import { offline, status } from "./test/fakeHttp";
import { sockets } from "./test/fakeSocket";

const ROOMS = {
  "brave-otter": { title: "Movie night", password: "popcorn", host: "sam" },
  "open-heron": { title: "Open house", password: null, host: "sam" },
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  quiet();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const button = (name: string | RegExp) => screen.findByRole("button", { name });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { selector: "input" }), {
    target: { value },
  });
const loginPage = () => button("Log in");
const homePage = () => button(/Create room/);
const roomPage = () => screen.findByText("Joining the room…");

async function logIn(username: string, password: string) {
  await loginPage();
  type("Username", username);
  type("Password", password);
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
}
const wrongLogin = () =>
  screen.findByText("Wrong username or password. Try again.");
async function enterPassword(password: string) {
  await button("Join room");
  type("Room password", password);
  fireEvent.click(screen.getByRole("button", { name: "Join room" }));
}

describe("signing in", () => {
  it("Home needs an account; a wrong password says so, the right one opens it", async () => {
    await openApp("/");
    await logIn("sam", "wrong");
    await wrongLogin();
    await logIn(MEMBER.username, MEMBER.password);
    expect(await homePage()).toBeTruthy();
  });

  it("logging in on a deep link opens that page, not Home", async () => {
    await openApp("/admin", {
      http: { "GET /admin/*": () => status(500) },
    });
    await logIn(OWNER.username, OWNER.password);
    await waitFor(() => expect(document.title).toBe("Admin · WatchParty"), {
      timeout: 5000,
    });
    expect(window.location.pathname).toBe("/admin");
  });

  it("open mode has no login anywhere", async () => {
    const app = await openApp("/", { open: true });
    await homePage();
    expect(app.http.to("POST /login")).toEqual([]);
  });

  it("logging out goes to the login, and the next person gets their own Home", async () => {
    await openApp("/", { as: MEMBER });
    await homePage();
    fireEvent.click(screen.getByRole("button", { name: /More options/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log out" }));
    await logIn(OWNER.username, OWNER.password);
    await homePage();
    expect(screen.getByText("olga")).toBeTruthy();
  });

  it("a session that ended shows the login on the next request", async () => {
    const app = await openApp("/", { as: MEMBER });
    await homePage();
    app.server.me = null;
    fireEvent.click(screen.getByRole("button", { name: /Create room/ }));
    await loginPage();
    expect(window.location.pathname).toBe("/");
  });

  it("without the server there's a card with Retry, which gets in once it's back", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const app = await openApp("/", {
      as: MEMBER,
      http: { "GET /session": offline },
    });
    expect(await screen.findByText("Couldn't reach the server")).toBeTruthy();
    app.http.on("GET /session", {
      authRequired: true,
      authenticated: true,
      user: { id: "1", username: "sam", platformOwner: false },
      guestRooms: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await homePage();
  });
});

describe("a room link", () => {
  it("asks a visitor for the room's password, and only then connects", async () => {
    const app = await openApp("/watch/brave-otter", { rooms: ROOMS });
    expect(await screen.findByText("Join Movie night")).toBeTruthy();
    await enterPassword("wrong");
    await screen.findByText("Wrong password. Try again.");
    expect(sockets).toHaveLength(0);
    await enterPassword("popcorn");
    await roomPage();
    await app.connect();
    expect(screen.queryByText("Joining the room…")).toBeNull();
    // A guest is asked who they are
    expect(await screen.findByText("What should we call you?")).toBeTruthy();
  });

  // Opening a link with the right one: WatchParty.link.test.tsx
  it("with an outdated #pw= asks for the new one", async () => {
    await openApp("/watch/brave-otter", { rooms: ROOMS });
    await button("Join room");
    await act(async () => {
      window.location.hash = "#pw=old";
      window.dispatchEvent(new Event("hashchange"));
    });
    await screen.findByText(/The password in your link didn't work/);
    expect(window.location.hash).toBe("");
    await enterPassword("popcorn");
    await roomPage();
  });

  it("to a room without a password opens it", async () => {
    await openApp("/watch/open-heron", { rooms: ROOMS });
    await roomPage();
  });

  it("opens for an account without a password", async () => {
    const app = await openApp("/watch/brave-otter", {
      as: OWNER,
      rooms: ROOMS,
    });
    await roomPage();
    expect(app.http.to("POST /rooms/brave-otter/join")).toEqual([]);
  });

  it("to a room that doesn't exist says so, to visitors and to accounts", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const visitor = await openApp("/watch/gone", { rooms: ROOMS });
    expect(await screen.findByText("Room not found")).toBeTruthy();
    visitor.unmount();
    const app = await openApp("/watch/gone", { as: MEMBER, rooms: ROOMS });
    const socket = await app.socket();
    await act(async () => socket.refuse("Invalid namespace"));
    const card = await screen.findByRole("alertdialog");
    expect(within(card).getByText("Couldn't load this room.")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Go home" }));
    await homePage();
  });

  it("a guest's access ending mid-film asks for the password again, and lets them back in", async () => {
    const app = await openApp("/watch/brave-otter", {
      rooms: ROOMS,
      guestOf: ["brave-otter"],
    });
    const socket = await app.connect();
    app.server.rooms.set("brave-otter", { password: "changed" });
    app.server.guestOf.clear();
    await act(async () => socket.receive("REC:accessRevoked"));
    await enterPassword("changed");
    await waitFor(() => expect(sockets).toHaveLength(2));
    expect(socket.disconnected).toBe(true);
  });

  it("a guest can log in from the room and comes back to it as the account", async () => {
    const app = await openApp("/watch/brave-otter", {
      rooms: ROOMS,
      guestOf: ["brave-otter"],
    });
    window.localStorage.setItem("watchparty-name-confirmed", "1");
    await app.connect();
    fireEvent.click(
      await screen.findByRole("button", { name: "More options" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Log in" }));
    await logIn(MEMBER.username, MEMBER.password);
    await waitFor(() => expect(sockets).toHaveLength(2));
    const again = await app.connect();
    expect(window.location.pathname).toBe("/watch/brave-otter");
    expect(again.emits("CMD:name").at(-1)).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "More options" }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Log out" }),
    ).toBeTruthy();
  });
});

describe("invite links", () => {
  it("make an account, sign it in and go Home; the link is dead afterwards", async () => {
    const app = await openApp("/invite/tok", { invites: { tok: "valid" } });
    await button("Create account");
    type("Username", "nina");
    type("Password", "ninas-password");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await homePage();
    expect(window.location.pathname).toBe("/");
    expect(screen.getByText("nina")).toBeTruthy();
    app.unmount();
    await openApp("/invite/tok", { invites: app.server.invites });
    expect((await screen.findByRole("heading")).textContent).toMatch(/used/i);
  });

  it("a taken username can be changed without starting over", async () => {
    await openApp("/invite/tok", { invites: { tok: "valid" } });
    await button("Create account");
    type("Username", "sam");
    type("Password", "long-enough-1");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() =>
      expect(
        screen
          .getByLabelText("Username", { selector: "input" })
          .getAttribute("aria-invalid"),
      ).toBe("true"),
    );
    type("Username", "sammy");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await homePage();
  });

  it.each(["used", "expired", "not_found"])(
    "one that is %s offers the login instead of the form",
    async (state) => {
      await openApp("/invite/tok", { invites: { tok: state } });
      fireEvent.click(await loginPage());
      expect(await screen.findByLabelText("Username")).toBeTruthy();
      expect(window.location.pathname).toBe("/");
    },
  );
});

describe("password reset links", () => {
  const setPassword = async (password: string, repeat = password) => {
    await screen.findByLabelText("New password", { selector: "input" });
    type("New password", password);
    type("Repeat it", repeat);
    fireEvent.submit(
      screen
        .getByLabelText("Repeat it", { selector: "input" })
        .closest("form")!,
    );
  };

  it("set the password, which then logs in; the old one doesn't", async () => {
    await openApp("/reset/tok", { resets: { tok: "valid" } });
    await setPassword("a-new-password");
    fireEvent.click(await loginPage());
    await logIn(MEMBER.username, MEMBER.password);
    await wrongLogin();
    await logIn(MEMBER.username, "a-new-password");
    await homePage();
  });

  it("two different passwords change nothing", async () => {
    const app = await openApp("/reset/tok", { resets: { tok: "valid" } });
    await setPassword("a-new-password", "another-password");
    expect(await screen.findByText("The passwords don't match.")).toBeTruthy();
    expect(app.http.to("POST /passwordReset/tok")).toEqual([]);
  });

  it.each(["used", "expired", "not_found"])(
    "one that is %s has no form",
    async (state) => {
      await openApp("/reset/tok", { resets: { tok: state } });
      expect(await screen.findByText("Can't reset the password")).toBeTruthy();
      expect(screen.queryByLabelText("New password")).toBeNull();
    },
  );
});

describe("who sees which page", () => {
  it.each([
    ["a member", MEMBER],
    ["a visitor", null],
  ])("/admin is nothing for %s", async (_who, as) => {
    const app = await openApp("/admin", { as });
    await (as ? screen.findByText("Page not found") : loginPage());
    expect(app.http.requests.filter((r) => r.route.includes("/admin"))).toEqual(
      [],
    );
  });

  it("an unknown address says so, and leads Home", async () => {
    await openApp("/nope/nope", { as: MEMBER });
    expect(await screen.findByText("Page not found")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /home/i }));
    await homePage();
  });
});

describe("moving around", () => {
  it("Home, a room, back and forward: each time its own page, title and connection", async () => {
    const app = await openApp("/", { as: MEMBER, rooms: ROOMS });
    const homeTitle = document.title;
    await homePage();
    fireEvent.click(screen.getByRole("button", { name: /Create room/ }));
    await roomPage();
    expect(window.location.pathname).toBe("/watch/new-room-3");
    const first = await app.connect();
    await waitFor(() => expect(document.title).not.toBe(homeTitle));
    await act(async () => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await homePage();
    expect(first.disconnected).toBe(true);
    expect(document.title).toBe(homeTitle);
    await act(async () => {
      window.history.replaceState(null, "", "/watch/new-room-3");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await app.connect();
    expect(sockets).toHaveLength(2);
  });

  it("from one room straight to another: nothing of the first is left", async () => {
    const app = await openApp("/watch/brave-otter", {
      as: MEMBER,
      rooms: ROOMS,
    });
    const first = await app.connect();
    await act(async () =>
      first.receive("REC:chat", {
        id: "x",
        timestamp: "2027-01-01T10:00:00Z",
        msg: "only for otters",
      }),
    );
    expect(screen.getAllByText("only for otters").length).toBeGreaterThan(0);
    const { navigate } = await import("./router");
    await act(async () => navigate("/watch/open-heron"));
    await waitFor(() => expect(sockets).toHaveLength(2));
    await app.connect();
    expect(first.disconnected).toBe(true);
    expect(screen.queryByText("only for otters")).toBeNull();
  });
});

describe("the account dialog on Home", () => {
  it("closes with Escape and gives the keyboard focus back to the menu's button", async () => {
    await openApp("/", {
      as: MEMBER,
      http: { "GET /account": { ...MEMBER, createdAt: 1 } },
    });
    const more = await button("More options");
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Account/ }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});

describe("making a room", () => {
  it("a double click makes one", async () => {
    let made!: (r: unknown) => void;
    const app = await openApp("/", {
      as: MEMBER,
      http: {
        "POST /createRoom": () => new Promise((resolve) => (made = resolve)),
      },
    });
    const create = await homePage();
    fireEvent.click(create);
    fireEvent.click(create);
    await act(async () => made({ name: "/one" }));
    expect(app.http.to("POST /createRoom")).toHaveLength(1);
    expect(window.location.pathname).toBe("/watch/one");
  });

  it("/create replaces itself with the room, so Back doesn't make another", async () => {
    const app = await openApp("/create?video=https%3A%2F%2Fh%2Fa.mp4", {
      as: MEMBER,
    });
    const entries = window.history.length;
    await roomPage();
    expect(app.http.to("POST /createRoom")[0].body).toEqual({
      video: "https://h/a.mp4",
    });
    expect(window.history.length).toBe(entries);
  });

  it("/create at the room limit says that, not that the server is down", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    await openApp("/create", {
      as: MEMBER,
      http: {
        "POST /createRoom": () =>
          status(403, { error: "room_limit", limit: 3 }),
      },
    });
    expect(await screen.findByText(/You already host 3 rooms/)).toBeTruthy();
    expect(screen.queryByText(/server didn't respond/)).toBeNull();
  });

  it("/create failing can be tried again", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const app = await openApp("/create", {
      as: MEMBER,
      http: { "POST /createRoom": () => status(500) },
    });
    const again = await button("Try again");
    app.http.on("POST /createRoom", { name: "/second-try" });
    fireEvent.click(again);
    await waitFor(() =>
      expect(window.location.pathname).toBe("/watch/second-try"),
    );
  });
});

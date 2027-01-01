// The room's connection through the real useRoom: joining, names, losing and regaining the connection, messages,
// being kicked, deleted rooms, and leaving the page.
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoplay } from "../../../test/browserFakes";
import { offline, status } from "../../../test/fakeHttp";
import { ioMock, resetSockets, sockets } from "../../../test/fakeSocket";
import {
  hostState,
  MOVIE,
  openRoom,
  ROOM,
  type OpenOptions,
} from "../../../test/roomHarness";
import { onUnauthorized } from "../../../utils/api";
import { useRoom } from "./useRoom";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `/watch/${ROOM}`);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const query = () =>
  (ioMock.mock.calls.at(-1)![1] as { query: Record<string, string> }).query;

describe("joining", () => {
  it("connects to the room's namespace with the client id and the cookies", async () => {
    const { me } = await openRoom({ connect: false });
    expect(ioMock).toHaveBeenCalledTimes(1);
    expect(ioMock.mock.calls[0][0]).toMatch(new RegExp(`/${ROOM}$`));
    expect(ioMock.mock.calls[0][1]).toMatchObject({
      transports: ["websocket"],
      withCredentials: true,
      query: { clientId: me, roomId: ROOM },
    });
    expect(query().visible).toBeUndefined();
  });

  it("another room in the same tab starts over: its own connection, and nothing goes to the old one", async () => {
    const r = await openRoom();
    const [old] = sockets;
    r.rerender({ roomId: "calm-heron" });
    expect(old.disconnected).toBe(true);
    expect(ioMock.mock.calls.at(-1)![0]).toMatch(/\/calm-heron$/);
    await r.connect();
    old.emitted.length = 0;
    await r.does((room) => room.cmd.sendChat("hello"));
    expect(r.sent("CMD:chat")).toEqual([["hello"]]);
    expect(old.emitted).toEqual([]);
  });

  it("gives guests a random name, keeps it on this device and uses it again next time", async () => {
    const r = await openRoom({ role: "guest" });
    await waitFor(() => expect(r.sent("CMD:name")).toEqual([["Quiet Heron"]]));
    expect(r.state().connection).toBe("connected");
    r.unmount();
    const again = await openRoom({
      role: "guest",
      http: { "GET /generateName": () => new Response("Other Name") },
    });
    expect(again.sent("CMD:name")).toEqual([["Quiet Heron"]]);
    expect(again.http.to("GET /generateName")).toEqual([]);
  });

  it("signed-in people start with their username, or the name they chose here", async () => {
    const r = await openRoom();
    expect(r.sent("CMD:name")).toEqual([["sam"]]);
    await r.does((room) => room.updateName("Kim"));
    r.unmount();
    const again = await openRoom();
    expect(again.sent("CMD:name")).toEqual([["Kim"]]);
  });

  it("open mode has no username to start with", async () => {
    const r = await openRoom({ role: "open" });
    await waitFor(() => expect(r.sent("CMD:name")).toEqual([["Quiet Heron"]]));
  });

  it("a guest's typed name survives the random one that arrives late", async () => {
    let arrive!: (r: Response) => void;
    const r = await openRoom({
      role: "guest",
      http: {
        "GET /generateName": () =>
          new Promise<Response>((resolve) => (arrive = resolve)),
      },
    });
    await r.does((room) => room.updateName("Popcorn Pat"));
    await act(async () => arrive(new Response("Icky Kite")));
    expect(r.state().myName).toBe("Popcorn Pat");
    expect(window.localStorage.getItem("watchparty-username")).toBe(
      "Popcorn Pat",
    );
    expect(r.sent("CMD:name")).toEqual([["Popcorn Pat"]]);
  });

  it("doesn't connect when the page was left during the autoplay check", async () => {
    let answer!: (allowed: boolean) => void;
    autoplay.allowed = new Promise((resolve) => (answer = resolve));
    resetSockets();
    const hook = renderHook(() => useRoom(ROOM));
    hook.unmount();
    await act(async () => answer(true));
    expect(sockets).toHaveLength(0);
  });

  it("remembers whether the browser blocks sound", async () => {
    autoplay.allowed = false;
    const r = await openRoom();
    expect(r.state().isAutoPlayable).toBe(false);
  });

  it("a chat line written before the first connection goes out with it", async () => {
    const r = await openRoom({ connect: false });
    await r.does((room) => room.cmd.sendChat("hi"));
    expect(r.socket().emitted).toEqual([]);
    await r.connect();
    expect(r.sent("CMD:chat")).toEqual([["hi"]]);
    expect(screen.queryByText(/You're offline/)).toBeNull();
  });
});

describe("before the first connection", () => {
  const OTHER = "https://media.example.com/other.mp4";
  const META = { source: "aiostreams", title: "Movie" } as unknown as VideoMeta;
  const notices = () => screen.queryAllByText(/You're offline/);
  /** The page is there but still finds out about autoplay, so it has no socket */
  async function early(
    press: (room: ReturnType<typeof useRoom>) => unknown,
    opts: OpenOptions = {},
  ) {
    let answer!: (allowed: boolean) => void;
    autoplay.allowed = new Promise((resolve) => (answer = resolve));
    return openRoom({
      connect: false,
      ...opts,
      early: async (room) => {
        expect(sockets).toHaveLength(0);
        await press(room);
        answer(true);
      },
    });
  }

  it("a video picked before there is a socket plays once the room let us in, exactly once", async () => {
    const r = await early(({ cmd }) => {
      expect(cmd.setMedia(MOVIE)).toBe(true);
      cmd.setVideoMeta(MOVIE, META);
    });
    expect(notices()).toEqual([]);
    await r.receive("connect");
    // Not yet known whether we're a ghost
    expect(r.sent("CMD:host")).toEqual([]);
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([[MOVIE]]);
    expect(r.sent("CMD:videoMeta")).toEqual([[{ url: MOVIE, meta: META }]]);
    const names = r.socket().emitted.map(([event]) => event);
    expect(names.indexOf("CMD:videoMeta")).toBeGreaterThan(
      names.indexOf("CMD:host"),
    );
    // Neither the room's next video nor a reconnect sends it again
    await r.receive("REC:host", hostState({ video: MOVIE }));
    await r.drop();
    await r.connect({ video: MOVIE });
    expect(r.sent("CMD:host")).toHaveLength(1);
    expect(r.sent("CMD:videoMeta")).toHaveLength(1);
  });

  it("only the last choice counts, whether or not the socket was there, with its own title only", async () => {
    const r = await early(({ cmd }) => {
      cmd.setMedia(MOVIE);
      cmd.setVideoMeta(MOVIE, META);
    });
    await r.does(({ cmd }) => {
      cmd.setMedia("https://media.example.com/second.mp4");
      cmd.setMedia(OTHER);
    });
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([[OTHER]]);
    expect(r.sent("CMD:videoMeta")).toEqual([]);
  });

  it("stopping the video takes the choice back", async () => {
    const r = await early(({ cmd }) => {
      cmd.setMedia(MOVIE);
      cmd.stopVideo();
    });
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([[""]]);
  });

  it("waits through failed attempts, and through a drop before the room answered", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const r = await early(({ cmd }) => cmd.setMedia(MOVIE));
    await r.receive("connect_error", new Error("websocket error"));
    await r.receive("connect");
    await r.drop();
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([[MOVIE]]);
  });

  it("a ghost's choice is forgotten, also when it joins visibly afterwards", async () => {
    const r = await early(({ cmd }) => cmd.setMedia(MOVIE), { role: "ghost" });
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([]);
    await r.does((room) => room.joinVisibly());
    await r.connect({}, "platformOwner");
    expect(r.sent("CMD:host")).toEqual([]);
  });

  it.each(["unauthorized", "kicked", "Invalid namespace"])(
    "a refusal (%s) forgets it",
    async (reason) => {
      vi.spyOn(console, "error").mockReturnValue();
      const r = await early(({ cmd }) => cmd.setMedia(MOVIE));
      await act(async () => r.socket().refuse(reason));
      await r.connect();
      expect(r.sent("CMD:host")).toEqual([]);
    },
  );

  it("another tab taking over before the room answered forgets it", async () => {
    const r = await early(({ cmd }) => cmd.setMedia(MOVIE));
    await r.receive("connect");
    await r.drop("io server disconnect");
    await r.connect();
    expect(r.sent("CMD:host")).toEqual([]);
  });

  it("leaving for another room forgets it, before and after the socket is there", async () => {
    const before = await early(({ cmd }) => cmd.setMedia(MOVIE));
    before.rerender({ roomId: "calm-heron" });
    await before.connect();
    expect(before.sent("CMD:host")).toEqual([]);
    before.unmount();

    autoplay.allowed = true;
    const after = await openRoom({ connect: false });
    await after.does(({ cmd }) => cmd.setMedia(MOVIE));
    after.rerender({ roomId: "calm-heron" });
    await after.connect();
    expect(after.sent("CMD:host")).toEqual([]);
  });

  it("anything else a person presses before there is a socket says it didn't work", async () => {
    const results: unknown[] = [];
    const r = await early(({ cmd }) => {
      results.push(cmd.blockedOffline(), cmd.playlistAdd(MOVIE));
    });
    expect(results).toEqual([true, false]);
    expect(notices()).toHaveLength(1);
    expect(r.state().playerNotice?.text).toMatch(/You're offline/);
    await r.connect();
    expect(r.sent("CMD:playlistAdd")).toEqual([]);
  });

  it("what the page sends by itself needs no notice, and the History tab still gets its list", async () => {
    const r = await early(({ cmd }) => {
      cmd.setName("Kim");
      cmd.reportTime(5);
      cmd.watchlist({ action: "list" });
      cmd.historyList();
      cmd.historyList();
    });
    expect(notices()).toEqual([]);
    await r.connect();
    expect(r.sent("CMD:historyList")).toHaveLength(1);
    expect(r.sent("CMD:ts")).toEqual([]);
  });
});

describe("refused or failing connections", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockReturnValue());

  it("an ended session goes back to the login instead of showing a card", async () => {
    const loggedOut = vi.fn();
    const off = onUnauthorized(loggedOut);
    const r = await openRoom({ connect: false });
    await act(async () => r.socket().refuse("unauthorized"));
    off();
    expect(loggedOut).toHaveBeenCalledTimes(1);
    expect(r.socket().disconnected).toBe(true);
    expect(r.state().overlayMsg).toBe("");
  });

  it.each([
    ["Invalid namespace", "Couldn't load this room."],
    ["password", "This room has a password, which isn't supported."],
    [
      "wrong_origin",
      "This page's address isn't the one the server is reached at, so it refused the connection. The person who runs it can check the proxy settings.",
    ],
    ["boom", "boom"],
  ])("a refusal (%s) is explained", async (reason, text) => {
    const r = await openRoom({ connect: false });
    await act(async () => r.socket().refuse(reason));
    expect(r.state().overlayMsg).toBe(text);
  });

  it("keeps the card while the first connection keeps failing, and clears it once connected", async () => {
    const r = await openRoom({ connect: false });
    await r.receive("connect_error", new Error("websocket error"));
    expect(r.state().overlayMsg).toBe("websocket error");
    await r.connect();
    expect(r.state().overlayMsg).toBe("");
  });

  it("during the film it only says it's reconnecting, but a deleted room shows the card", async () => {
    const r = await openRoom();
    await r.play();
    await r.drop();
    await r.receive("connect_error", new Error("websocket error"));
    await r.receive("connect_error", new Error("timeout"));
    expect(r.state().overlayMsg).toBe("");
    expect(r.state().warningMessage).toBe("Reconnecting...");
    expect(r.state().syncStatus).toEqual({ kind: "reconnecting" });
    // The film plays on meanwhile
    expect(r.video.el.paused).toBe(false);
    await r.connect({ video: MOVIE });
    expect(r.state().warningMessage).toBe("");
    expect(r.state().syncStatus.kind).not.toBe("reconnecting");

    await r.drop();
    await act(async () => r.socket().refuse("Invalid namespace"));
    expect(r.state().overlayMsg).toBe("Couldn't load this room.");
  });

  it("another tab taking over shows the card", async () => {
    const r = await openRoom();
    await r.drop("io server disconnect");
    expect(r.state().overlayMsg).toBe("Disconnected from server.");
    expect(r.state().warningMessage).toBe("");
  });
});

describe("with the connection gone", () => {
  const notices = () => screen.queryAllByText(/You're offline/);
  async function dropped() {
    const r = await openRoom();
    await r.play();
    await r.drop();
    r.clearSent();
    return r;
  }

  it("a pause stays here, says so, and never reaches the room", async () => {
    const r = await dropped();
    await r.does((room) => room.player.roomPause());
    expect(r.video.el.paused).toBe(true);
    expect(notices()).toHaveLength(1);
    // Toasts don't show in fullscreen
    expect(r.state().playerNotice?.text).toMatch(/You're offline/);
    await r.connect({ video: MOVIE, paused: false });
    expect(r.sent("CMD:pause")).toEqual([]);
    expect(r.state().roomPaused).toBe(false);
    await r.does((room) => room.cmd.pause());
    expect(r.sent("CMD:pause")).toHaveLength(1);
  });

  const pressed: [string, (room: ReturnType<typeof useRoom>) => unknown][] = [
    ["seek", (r) => r.player.roomSeek(300)],
    ["speed", (r) => r.player.roomSetPlaybackRate(2)],
    ["loop", (r) => r.player.roomSetLoop(true)],
    ["another video", (r) => r.cmd.setMedia("https://h/other.mp4")],
    ["queue", (r) => r.playlist.add("https://h/queued.mp4")],
    ["subtitles", (r) => r.cmd.setSubtitle("/subtitle/x")],
    ["subtitle offset", (r) => r.cmd.setSubtitleOffset(1)],
    ["skip the ready check", (r) => r.cmd.skipReadyCheck()],
    ["Skip intro", (r) => r.cmd.episodeSkipNow("intro")],
    ["undo a sponsor skip", (r) => r.cmd.sponsorUndo("s1")],
    ["Play next", (r) => r.cmd.nextEpisode({ action: "playNow" })],
    ["remove someone", (r) => r.cmd.kickUser("bob")],
    ["reaction", (r) => r.chatRef.current ?? r.cmd.addReaction({} as never)],
  ];
  it.each(pressed)("%s: dropped with a notice", async (_what, press) => {
    const r = await dropped();
    await r.does(press);
    expect(notices()).toHaveLength(1);
    await r.connect();
    // Connecting itself only sends our name
    expect(r.socket().emitted).toEqual([["CMD:name", "sam"]]);
  });

  it("chat goes out after reconnecting", async () => {
    const r = await dropped();
    const reply = { msg: "a reply", replyToId: "bob", replyToTimestamp: "1" };
    await r.does((room) => {
      room.cmd.sendChat("typed in a tunnel");
      room.cmd.sendChatV2(reply);
    });
    expect(notices()).toEqual([]);
    await r.connect();
    expect(r.socket().emitted).toEqual([
      ["CMD:chat", "typed in a tunnel"],
      ["CMD:chatV2", reply],
      ["CMD:name", "sam"],
    ]);
  });

  it("the page's own reports are dropped without a notice; the History tab's request waits", async () => {
    const r = await dropped();
    await r.does(({ cmd }) => {
      cmd.setName("Kim");
      cmd.reportTime(5);
      cmd.reportDuration(100);
      cmd.reportReadyState({ ready: true });
      cmd.askHost();
      cmd.playlistNext(MOVIE);
      cmd.sponsorSkip("s1");
      cmd.episodeSkip("i1");
      cmd.nextEpisode({ action: "ended", url: MOVIE });
      cmd.watchlist({ action: "list" });
      cmd.call({ action: "leave" });
      cmd.historyList();
    });
    expect(notices()).toEqual([]);
    await r.connect();
    expect(r.socket().emitted.map(([event]) => event)).toEqual([
      "CMD:historyList",
      "CMD:name",
    ]);
  });

  it("also drops what socket.io buffered itself just before it noticed (an overdue ping)", async () => {
    const r = await openRoom();
    r.clearSent();
    r.socket().sendBuffer.push(
      { data: ["CMD:pause"] },
      { data: ["CMD:chat", "still here"] },
    );
    await r.drop("ping timeout");
    await r.connect();
    expect(r.socket().emitted).toEqual([
      ["CMD:chat", "still here"],
      ["CMD:name", "sam"],
    ]);
  });

  it("letting go of Space offline puts this player back to normal speed", async () => {
    const r = await openRoom();
    await r.play();
    await r.receive("REC:playbackRate", 2);
    expect(r.video.el.playbackRate).toBe(2);
    await r.drop();
    await r.does((room) =>
      room.player.roomSetPlaybackRate(1, { hold: true, end: true }),
    );
    expect(r.video.el.playbackRate).toBe(1);
    expect(r.state().roomPlaybackRate).toBe(1);
  });
});

describe("messages", () => {
  it("go away after 3 s, each by its own clock", async () => {
    const r = await openRoom();
    vi.useFakeTimers();
    await r.receive("errorMessage", "First");
    await r.receive("successMessage", "Saved");
    const count = r.state().errorMessageCount;
    act(() => vi.advanceTimersByTime(2000));
    await r.receive("errorMessage", "Second");
    act(() => vi.advanceTimersByTime(1000));
    expect(r.state().successMessage).toBe("");
    expect(r.state().errorMessage).toBe("Second");
    // The same message again is a new one, for its full time
    await r.receive("errorMessage", "Second");
    expect(r.state().errorMessageCount).toBe(count + 2);
    act(() => vi.advanceTimersByTime(2999));
    expect(r.state().errorMessage).toBe("Second");
    act(() => vi.advanceTimersByTime(1));
    expect(r.state().errorMessage).toBe("");
  });
});

describe("losing access", () => {
  it("a kicked guest goes back to the room's password screen", async () => {
    const r = await openRoom({ role: "guest" });
    await r.receive("kicked");
    expect(r.roomAccessLost).toHaveBeenLastCalledWith(ROOM, "kicked");
    expect(window.location.pathname).toBe(`/watch/${ROOM}`);
  });

  it("a kicked account goes Home and is told why", async () => {
    const r = await openRoom({ role: "member" });
    await r.receive("kicked");
    expect(window.location.pathname).toBe("/");
    expect(screen.getByText("You were removed from this room.")).toBeTruthy();
    expect(r.roomAccessLost).not.toHaveBeenCalled();
  });

  it("someone kicked before can't reconnect: treated like the kick, without more retries", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    const r = await openRoom({ role: "guest", connect: false });
    await act(async () => r.socket().refuse("kicked"));
    expect(r.socket().disconnected).toBe(true);
    expect(r.roomAccessLost).toHaveBeenCalledWith(ROOM, "kicked");
  });

  it("a changed password asks guests for the new one", async () => {
    const r = await openRoom({ role: "guest" });
    await r.receive("REC:accessRevoked");
    expect(r.roomAccessLost).toHaveBeenLastCalledWith(ROOM, "passwordChanged");
  });

  const remembered = () => window.localStorage.getItem("wp-recent-rooms");
  it("whoever deleted the room goes Home; the room is forgotten", async () => {
    window.localStorage.setItem(
      "wp-recent-rooms",
      JSON.stringify([{ roomId: ROOM, lastVisited: 1 }]),
    );
    const r = await openRoom();
    await r.receive("REC:roomDeleted", { by: { id: r.me, name: "Me" } });
    expect(screen.getByText("Room deleted.")).toBeTruthy();
    expect(window.location.pathname).toBe("/");
    expect(r.state().roomDeleted).toBeNull();
    expect(remembered()).not.toContain(ROOM);
  });

  it.each([
    ["by the name shown in the room", { id: "bob", name: "B" }, "Bob"],
    ["by someone who isn't here", { id: "zed", name: "Zed" }, "Zed"],
    ["by nobody we know", null, null],
  ])("the others see it was deleted %s", async (_how, by, shown) => {
    const r = await openRoom();
    await r.receive("REC:roomDeleted", { by });
    expect(r.state().roomDeleted).toEqual({ by: shown });
    expect(window.location.pathname).toBe(`/watch/${ROOM}`);
  });
});

describe("ghost spectate", () => {
  it("joining visibly reconnects as a normal member with the controls back", async () => {
    const r = await openRoom({ role: "ghost" });
    expect(r.state().ghost).toBe(true);
    await r.does((room) => room.cmd.pause());
    expect(r.sent("CMD:pause")).toEqual([]);
    const first = r.socket();
    await r.does((room) => room.joinVisibly());
    expect(first.disconnected).toBe(true);
    expect(query().visible).toBe("1");
    // A reload of the page stays visible
    expect(window.location.search).toBe("?visible=1");
    await r.connect({}, "platformOwner");
    expect(r.state().ghost).toBe(false);
    await r.does((room) => room.cmd.pause());
    expect(r.sent("CMD:pause")).toHaveLength(1);
  });

  it("the same connection coming back as a member (spectating switched off) gives the controls back", async () => {
    const r = await openRoom({ role: "ghost" });
    await r.drop();
    await r.connect({}, "platformOwner");
    expect(r.state().ghost).toBe(false);
    await r.does((room) => room.player.roomPause());
    expect(r.sent("CMD:pause")).toHaveLength(1);
  });

  it("a ghost sends no name and no position", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await openRoom({ role: "ghost" });
    await r.play();
    await act(async () => vi.advanceTimersByTime(3000));
    expect(r.sent("CMD:ts")).toEqual([]);
  });
});

describe("leaving and staying", () => {
  it("disconnects when the page is left", async () => {
    const r = await openRoom();
    r.unmount();
    expect(r.socket().disconnected).toBe(true);
  });

  it("pings the server every 10 minutes until the page is left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const r = await openRoom();
    const pings = () => r.http.to("GET /ping").length;
    await act(async () => vi.advanceTimersByTime(9 * 60_000));
    expect(pings()).toBe(0);
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(pings()).toBe(1);
    r.unmount();
    await act(async () => vi.advanceTimersByTime(20 * 60_000));
    expect(pings()).toBe(1);
  });

  it.each([
    ["no connection", offline],
    ["a server error", () => status(500, { error: "internal" })],
  ])(
    "a random name that can't be had (%s) leaves the guest without one until the next connection",
    async (_why, answer) => {
      vi.spyOn(console, "warn").mockReturnValue();
      const r = await openRoom({
        role: "guest",
        http: { "GET /generateName": answer },
      });
      expect(r.sent("CMD:name")).toEqual([]);
      expect(window.localStorage.getItem("watchparty-username")).toBeNull();
      r.http.on("GET /generateName", () => new Response("Calm Otter"));
      await r.drop();
      await r.connect();
      await waitFor(() => expect(r.sent("CMD:name")).toEqual([["Calm Otter"]]));
    },
  );
});

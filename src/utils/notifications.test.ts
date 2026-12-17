import { afterEach, describe, expect, it, vi } from "vitest";
import {
  badgeEnabled,
  callNotification,
  callStarter,
  chatNotification,
  createNotifyLimiter,
  homeJoinNotification,
  isPersonMessage,
  joinedPeople,
  joinNotification,
  newChatMessages,
  NOTIFY_PREF_KEY,
  notifyPermission,
  notifyStatus,
  readNotifyPref,
  readyCheckNotification,
  readyCheckWaitsForMe,
  roomsSomeoneJoined,
  safeText,
  scheduleNotification,
  shouldPollHome,
  showNotification,
  titleWithBadge,
  truncate,
  videoNotification,
  videoTitle,
  writeNotifyPref,
} from "./notifications";
import * as pwa from "../pwa/pwa";

const msg = (over: Partial<ChatMessage>): ChatMessage => ({
  id: "alex",
  msg: "hi",
  timestamp: "2026-01-01T00:00:00.000Z",
  ...over,
});

const member = (clientId: string): CallMember =>
  ({
    clientId,
    session: "s-" + clientId,
    muted: false,
    camera: false,
    wantsVideo: true,
    joinedAt: 1,
    reconnecting: false,
  }) as CallMember;

const room = (over: Partial<AccountRoom>): AccountRoom => ({
  roomId: "calm-fox",
  title: "",
  lastUpdateTime: 1,
  createdAt: 1,
  peopleNow: 0,
  nowPlaying: null,
  passwordEnabled: true,
  schedule: null,
  notifications: true,
  lastPlayed: null,
  poster: null,
  art: null,
  people: [],
  hostName: null,
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("notifyStatus", () => {
  const base = {
    roomEnabled: true,
    ghost: false,
    pref: null,
    permission: "default",
  } as const;
  it("is off when the room setting is off or for ghosts", () => {
    expect(notifyStatus({ ...base, roomEnabled: false })).toBe("off");
    expect(
      notifyStatus({ ...base, ghost: true, pref: "on", permission: "granted" }),
    ).toBe("off");
  });
  it("asks once, then follows the choice and the permission", () => {
    expect(notifyStatus(base)).toBe("ask");
    expect(notifyStatus({ ...base, permission: "granted" })).toBe("ask");
    expect(notifyStatus({ ...base, pref: "on", permission: "granted" })).toBe(
      "on",
    );
    expect(notifyStatus({ ...base, pref: "on", permission: "default" })).toBe(
      "ask",
    );
    expect(notifyStatus({ ...base, pref: "off", permission: "granted" })).toBe(
      "declined",
    );
  });
  it("never nags when the browser blocks it", () => {
    expect(notifyStatus({ ...base, pref: "on", permission: "denied" })).toBe(
      "denied",
    );
    expect(notifyStatus({ ...base, permission: "denied" })).toBe("declined");
    expect(notifyStatus({ ...base, permission: "unsupported" })).toBe(
      "unsupported",
    );
  });
  it("counts unread unless off or declined", () => {
    expect(badgeEnabled("on")).toBe(true);
    expect(badgeEnabled("ask")).toBe(true);
    expect(badgeEnabled("unsupported")).toBe(true);
    expect(badgeEnabled("denied")).toBe(true);
    expect(badgeEnabled("off")).toBe(false);
    expect(badgeEnabled("declined")).toBe(false);
  });
});

describe("prefs and permission", () => {
  it("stores the per-device choice", () => {
    expect(readNotifyPref()).toBeNull();
    writeNotifyPref("on");
    expect(window.localStorage.getItem(NOTIFY_PREF_KEY)).toBe("on");
    expect(readNotifyPref()).toBe("on");
    window.localStorage.setItem(NOTIFY_PREF_KEY, "maybe");
    expect(readNotifyPref()).toBeNull();
  });
  it("survives blocked storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(readNotifyPref()).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(() => writeNotifyPref("off")).not.toThrow();
  });
  it("reads the permission, unsupported without the API", () => {
    vi.stubGlobal("Notification", { permission: "granted" });
    expect(notifyPermission()).toBe("granted");
    const saved = (window as any).Notification;
    delete (window as any).Notification;
    expect(notifyPermission()).toBe("unsupported");
    (window as any).Notification = saved;
  });
});

describe("text", () => {
  it("badges the title", () => {
    expect(titleWithBadge("Room · WatchParty", 0)).toBe("Room · WatchParty");
    expect(titleWithBadge("Room", 3)).toBe("(3) Room");
    expect(titleWithBadge("Room", 150)).toBe("(99+) Room");
  });
  it("truncates by code point and hides links", () => {
    expect(truncate("  a \n b ")).toBe("a b");
    expect(truncate("😀".repeat(10), 5)).toBe("😀😀😀😀…");
    expect(safeText("look https://aio.example.com/p/SECRET?x=1 now")).toBe(
      "look [link] now",
    );
  });
});

describe("chat", () => {
  it("counts only messages people wrote, not ours, system or personless lines", () => {
    expect(isPersonMessage(msg({}), "me")).toBe(true);
    expect(isPersonMessage(msg({ id: "me" }), "me")).toBe(false);
    expect(isPersonMessage(msg({ cmd: "host" }), "me")).toBe(false);
    expect(isPersonMessage(msg({ id: "", cmd: "nowPlaying" }), "me")).toBe(
      false,
    );
    expect(isPersonMessage(msg({ system: true }), "me")).toBe(false);
  });
  it("finds new messages, not reactions to old ones", () => {
    const a = msg({});
    const b = msg({ timestamp: "2026-01-01T00:00:01.000Z", msg: "yo" });
    expect(newChatMessages([a], [a])).toEqual([]);
    const reacted = { ...a, reactions: { "👍": ["kim"] } };
    expect(newChatMessages([a], [reacted, b])).toEqual([b]);
    const prev = [a];
    expect(newChatMessages(prev, prev)).toEqual([]);
  });
  it("names the sender, or summarises a burst", () => {
    expect(chatNotification([], {}, "Room")).toBeNull();
    expect(
      chatNotification(
        [msg({ msg: "see https://x.example/a" })],
        { alex: "Alex" },
        "Room",
      ),
    ).toEqual({ kind: "chat", title: "Alex · Room", body: "see [link]" });
    expect(
      chatNotification(
        [msg({}), msg({ id: "kim", msg: "ok" })],
        { kim: "Kim" },
        "Room",
      ),
    ).toEqual({
      kind: "chat",
      title: "2 new messages · Room",
      body: "Kim: ok",
    });
    expect(chatNotification([msg({})], {}, "Room")?.title).toBe(
      "Someone · Room",
    );
  });
});

describe("joins, video, ready check, call, schedule", () => {
  it("lists new people but never us", () => {
    expect(
      joinedPeople([{ id: "me" }], [{ id: "me" }, { id: "kim" }], "me"),
    ).toEqual(["kim"]);
    expect(joinedPeople([], [{ id: "me" }], "me")).toEqual([]);
  });
  it("names who joined", () => {
    const names = { a: "Ann", b: "Bo", c: "Cy" };
    expect(joinNotification([], names, "R")).toBeNull();
    expect(joinNotification(["a"], names, "R")?.body).toBe("Ann joined");
    expect(joinNotification(["a", "b"], names, "R")?.body).toBe(
      "Ann and Bo joined",
    );
    expect(joinNotification(["a", "b", "c"], names, "R")?.body).toBe(
      "Ann and 2 others joined",
    );
    expect(joinNotification(["x"], names, "R")?.body).toBe("Someone joined");
  });
  it("names the video without ever showing a URL", () => {
    const meta = {
      title: "Example Show",
      season: 2,
      episode: 4,
    } as VideoMeta;
    const secret = "https://aio.example.com/api/v1/debrid/playback/SECRET";
    expect(
      videoTitle({
        media: secret,
        meta,
        attachedName: "x",
        sharerName: undefined,
      }),
    ).toBe("Example Show S02E04");
    expect(
      videoTitle({
        media: secret,
        meta: { ...meta, season: null, episode: null },
        attachedName: undefined,
        sharerName: undefined,
      }),
    ).toBe("Example Show");
    expect(
      videoTitle({
        media: secret,
        meta: null,
        attachedName: "Spring",
        sharerName: undefined,
      }),
    ).toBe("Spring");
    expect(
      videoTitle({
        media: secret,
        meta: null,
        attachedName: secret,
        sharerName: undefined,
      }),
    ).toBe("a new video");
    expect(
      videoTitle({
        media: secret,
        meta: null,
        attachedName: undefined,
        sharerName: undefined,
      }),
    ).toBe("a new video");
    expect(
      videoTitle({
        media: "https://www.youtube.com/watch?v=abc",
        meta: null,
        attachedName: undefined,
        sharerName: undefined,
      }),
    ).toBe("a YouTube video");
    expect(
      videoTitle({
        media: "screenshare://kim",
        meta: null,
        attachedName: undefined,
        sharerName: "Kim",
      }),
    ).toBe("Kim's screen");
    expect(
      videoTitle({
        media: "screenshare://kim",
        meta: null,
        attachedName: undefined,
        sharerName: undefined,
      }),
    ).toBe("a shared screen");
    expect(
      videoTitle({
        media: "fileshare://kim",
        meta: null,
        attachedName: undefined,
        sharerName: "Kim",
      }),
    ).toBe("Kim's file");
    expect(
      videoTitle({
        media: "fileshare://kim",
        meta: null,
        attachedName: undefined,
        sharerName: undefined,
      }),
    ).toBe("a shared file");
    expect(videoNotification("Spring", "Room")).toEqual({
      kind: "video",
      title: "Room",
      body: "Now playing Spring",
    });
  });
  it("notices a ready check that starts waiting for us", () => {
    const waiting = { active: true, waitingFor: ["me"] };
    expect(readyCheckWaitsForMe(null, waiting, "me")).toBe(true);
    expect(readyCheckWaitsForMe(waiting, waiting, "me")).toBe(false);
    expect(
      readyCheckWaitsForMe(null, { active: true, waitingFor: ["kim"] }, "me"),
    ).toBe(false);
    expect(
      readyCheckWaitsForMe(null, { active: false, waitingFor: ["me"] }, "me"),
    ).toBe(false);
    expect(readyCheckNotification("R").kind).toBe("readyCheck");
  });
  it("notices a call starting without us", () => {
    expect(callStarter([], [member("kim")], "me")).toBe("kim");
    expect(
      callStarter([member("kim")], [member("kim"), member("bo")], "me"),
    ).toBeNull();
    expect(callStarter([], [], "me")).toBeNull();
    expect(callStarter([], [member("me")], "me")).toBeNull();
    expect(callNotification("Kim", "R").body).toBe("Kim started a call");
    expect(callNotification(undefined, "R").body).toBe(
      "Someone started a call",
    );
  });
  it("announces the scheduled start", () => {
    expect(scheduleNotification("It's time: Movie night")).toEqual({
      kind: "schedule",
      title: "WatchParty",
      body: "It's time: Movie night",
    });
  });
});

describe("createNotifyLimiter", () => {
  it("allows one per kind per gap and a few per minute", () => {
    const l = createNotifyLimiter({
      perKindMs: 1000,
      max: 3,
      windowMs: 10_000,
    });
    expect(l.allow("chat", 0)).toBe(true);
    expect(l.allow("chat", 500)).toBe(false);
    expect(l.waitFor("chat", 500)).toBe(500);
    expect(l.allow("join", 500)).toBe(true);
    expect(l.allow("chat", 1000)).toBe(true);
    expect(l.allow("video", 1500)).toBe(false);
    expect(l.waitFor("video", 1500)).toBe(8500);
    expect(l.waitFor("other", 10_001)).toBe(0);
    expect(l.allow("video", 10_001)).toBe(true);
  });
  it("uses sane defaults", () => {
    const l = createNotifyLimiter();
    expect(l.allow("chat", 0)).toBe(true);
    expect(l.allow("chat", 7_999)).toBe(false);
    expect(l.allow("chat", 8_000)).toBe(true);
  });
});

describe("showNotification", () => {
  it("replaces per room and kind, and focuses the tab on click", () => {
    const created: any[] = [];
    vi.stubGlobal(
      "Notification",
      class {
        onclick: (() => void) | null = null;
        close = vi.fn();
        constructor(
          public title: string,
          public opts: NotificationOptions,
        ) {
          created.push(this);
        }
      },
    );
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const n = showNotification(
      { kind: "chat", title: "Alex · Room", body: "hi" },
      "calm-fox",
    );
    expect(n).toBe(created[0]);
    expect(created[0].opts.tag).toBe("wp:calm-fox:chat");
    created[0].onclick();
    expect(focus).toHaveBeenCalled();
    expect(created[0].close).toHaveBeenCalled();
  });
  it("swallows errors (Android only allows them from a service worker)", () => {
    vi.stubGlobal(
      "Notification",
      class {
        constructor() {
          throw new TypeError("Illegal constructor");
        }
      },
    );
    expect(
      showNotification({ kind: "chat", title: "t", body: "b" }, "r"),
    ).toBeNull();
  });
});

describe("showNotification through the service worker", () => {
  afterEach(() => vi.restoreAllMocks());

  it("uses the registration (Android) with the page to focus on click", async () => {
    const closeA = vi.fn();
    const registration = {
      showNotification: vi.fn(async () => {}),
      getNotifications: vi.fn(async () => [{ close: closeA }]),
    };
    vi.spyOn(pwa, "getSwRegistration").mockReturnValue(
      registration as unknown as ServiceWorkerRegistration,
    );
    const ctor = vi.fn();
    vi.stubGlobal("Notification", ctor);
    const n = showNotification(
      { kind: "join", title: "Room", body: "Alex joined" },
      "home:calm-fox",
      "/watch/calm-fox",
    );
    expect(ctor).not.toHaveBeenCalled();
    expect(registration.showNotification).toHaveBeenCalledWith("Room", {
      body: "Alex joined",
      tag: "wp:home:calm-fox:join",
      icon: "/icons/icon-192.png",
      data: { url: "/watch/calm-fox" },
    });
    n!.close();
    await vi.waitFor(() => expect(closeA).toHaveBeenCalled());
    expect(registration.getNotifications).toHaveBeenCalledWith({
      tag: "wp:home:calm-fox:join",
    });
  });

  it("defaults to this page and swallows the registration's errors", async () => {
    const registration = {
      showNotification: vi.fn(async () => {
        throw new TypeError("no permission");
      }),
      getNotifications: vi.fn(async () => {
        throw new TypeError("gone");
      }),
    };
    vi.spyOn(pwa, "getSwRegistration").mockReturnValue(
      registration as unknown as ServiceWorkerRegistration,
    );
    window.history.replaceState(null, "", "/watch/a");
    const n = showNotification({ kind: "chat", title: "t", body: "b" }, "a");
    expect(registration.showNotification).toHaveBeenCalledWith(
      "t",
      expect.objectContaining({ data: { url: "/watch/a" } }),
    );
    n!.close();
    await Promise.resolve();
    window.history.replaceState(null, "", "/");
  });
});

describe("Home", () => {
  it("finds rooms with notifications on that went from empty to someone", () => {
    const prev = [
      room({ roomId: "a" }),
      room({ roomId: "b", notifications: false }),
      room({ roomId: "c", peopleNow: 1 }),
    ];
    const next = [
      room({ roomId: "a", peopleNow: 2 }),
      room({ roomId: "b", peopleNow: 1, notifications: false }),
      room({ roomId: "c", peopleNow: 3 }),
      room({ roomId: "d", peopleNow: 1 }),
    ];
    expect(roomsSomeoneJoined(prev, next).map((r) => r.roomId)).toEqual(["a"]);
    expect(roomsSomeoneJoined(null, next)).toEqual([]);
    expect(homeJoinNotification(room({ peopleNow: 1 }), "Calm fox").body).toBe(
      "Someone joined your room",
    );
    expect(homeJoinNotification(room({ peopleNow: 2 }), "Calm fox").body).toBe(
      "2 people are in your room",
    );
  });
  it("polls only when it could notify", () => {
    const opts = {
      hidden: true,
      permission: "granted",
      pref: null,
      hosted: [room({})],
    } as const;
    expect(shouldPollHome(opts)).toBe(true);
    expect(shouldPollHome({ ...opts, hidden: false })).toBe(false);
    expect(shouldPollHome({ ...opts, permission: "default" })).toBe(false);
    expect(shouldPollHome({ ...opts, pref: "off" })).toBe(false);
    expect(
      shouldPollHome({ ...opts, hosted: [room({ notifications: false })] }),
    ).toBe(false);
  });
});

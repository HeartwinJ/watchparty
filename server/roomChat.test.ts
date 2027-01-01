// Names, pictures, chat, replies and reactions between three people.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Room } from "./room.ts";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let roomId: string;
let room: Room;
let host: Person;
let b: Person;
let c: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  room = app.room(roomId);
  host = await app.connect(browser, roomId);
  b = await app.connect(await app.guest(roomId), roomId);
  c = await app.connect(await app.guest(roomId), roomId);
  [host, b, c].forEach((p) => p.clear());
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

/** Messages are told apart by author and time, so each gets its own millisecond */
async function say(p: Person, msg: unknown) {
  p.emit("CMD:chatV2", typeof msg === "string" ? { msg } : msg);
  await app.advance(5);
  return room.chat.at(-1)!;
}
const texts = () => room.chat.map((m) => m.msg);

describe("names and pictures", () => {
  it("reach everyone, and the others' stay", async () => {
    b.emit("CMD:name", "Kim");
    c.emit("CMD:name", "Lou");
    b.emit("CMD:picture", "https://example.com/kim.png");
    await app.settle();
    for (const p of [host, b, c]) {
      expect(p.last("REC:nameMap")).toEqual({
        [b.clientId]: "Kim",
        [c.clientId]: "Lou",
      });
      expect(p.last("REC:pictureMap")).toEqual({
        [b.clientId]: "https://example.com/kim.png",
      });
    }
  });

  it("can be up to 50 characters, and 10,000 for a picture", async () => {
    b.emit("CMD:name", "");
    b.emit("CMD:name", "x".repeat(51));
    b.emit("CMD:picture", "x".repeat(10_001));
    await app.settle();
    expect(host.heard()).toEqual([]);
    b.emit("CMD:name", "x".repeat(50));
    b.emit("CMD:picture", "x".repeat(10_000));
    await app.settle();
    expect(host.events()).toEqual(["REC:nameMap", "REC:pictureMap"]);
  });
});

describe("messages", () => {
  it("reach everyone once, from who sent them, with their position in the video", async () => {
    host.emit("CMD:host", "https://example.com/a.mp4");
    await app.advance(2000);
    b.emit("CMD:ts", 30);
    await app.settle();
    [host, b, c].forEach((p) => p.clear());
    const at = room.tsMap[b.clientId];
    await say(b, { msg: "nice", id: host.clientId, cmd: "kick", junk: 1 });
    const message = {
      id: b.clientId,
      msg: "nice",
      timestamp: expect.stringMatching(/^\d{4}-.*Z$/),
      videoTS: at,
    };
    for (const p of [host, b, c]) {
      expect(p.heard()).toEqual([{ event: "REC:chat", args: [message] }]);
    }
    // Older pages send the text alone
    c.emit("CMD:chat", "hello");
    await app.settle();
    expect(host.last("REC:chat")).toMatchObject({
      id: c.clientId,
      msg: "hello",
    });
  });

  it("have a limit of 10,000 characters, and a room keeps the last 100", async () => {
    await say(b, "x".repeat(10_001));
    await say(b, { msg: "" });
    await say(b, { msg: 5 });
    expect(texts()).toEqual([]);
    await say(b, "x".repeat(10_000));
    for (let i = 0; i < 104; i++) {
      if (i % 10 === 0) {
        // No faster than one person may (floodLimits.test.ts)
        await app.advance(10_000);
      }
      b.emit("CMD:chat", "m" + i);
    }
    await app.settle();
    expect(texts()).toHaveLength(100);
    expect(texts()[0]).toBe("m4");
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.last("chatinit")).toHaveLength(100);
  });

  it("a reply quotes what it answers, or is a plain message when that's gone", async () => {
    const target = await say(b, "original");
    await say(c, {
      msg: "reply",
      replyToId: target.id,
      replyToTimestamp: target.timestamp,
      // Made up by the sender
      replyToMsg: "something else",
      replyToUserId: host.clientId,
    });
    expect(host.last("REC:chat")).toMatchObject({
      id: c.clientId,
      msg: "reply",
      replyToId: b.clientId,
      replyToUserId: b.clientId,
      replyToTimestamp: target.timestamp,
      replyToMsg: "original",
    });
    await say(c, {
      msg: "orphan",
      replyToId: target.id,
      replyToTimestamp: "1999-01-01T00:00:00.000Z",
    });
    expect(Object.keys(host.last<ChatMessage>("REC:chat")!).sort()).toEqual([
      "id",
      "msg",
      "timestamp",
    ]);
    host.clear();
    await say(c, { msg: "half", replyToId: target.id });
    await say(c, { msg: "half", replyToTimestamp: target.timestamp });
    expect(host.heard()).toEqual([]);
  });
});

describe("reactions", () => {
  let on: { msgId: string; msgTimestamp: string };
  beforeEach(async () => {
    const { id, timestamp } = await say(host, "react to me");
    on = { msgId: id, msgTimestamp: timestamp };
    [host, b, c].forEach((p) => p.clear());
  });

  it("are from who sent them, once per person, and taking one back leaves the others'", async () => {
    b.emit("CMD:addReaction", { value: "👍", ...on });
    b.emit("CMD:addReaction", { value: "👍", ...on });
    c.emit("CMD:addReaction", { value: "👍", ...on, user: b.clientId, x: 1 });
    await app.settle();
    const added = (p: Person) => ({
      event: "REC:addReaction",
      args: [{ user: p.clientId, value: "👍", ...on }],
    });
    expect(host.heard()).toEqual([added(b), added(c)]);
    expect(room.chat[0].reactions).toEqual({ "👍": [b.clientId, c.clientId] });
    host.clear();
    b.emit("CMD:removeReaction", { value: "👍", ...on, user: c.clientId });
    await app.settle();
    expect(host.heard()).toEqual([
      {
        event: "REC:removeReaction",
        args: [{ user: b.clientId, value: "👍", ...on }],
      },
    ]);
    expect(room.chat[0].reactions).toEqual({ "👍": [c.clientId] });
    const late = await app.connect(await app.guest(roomId), roomId);
    expect(late.last("chatinit")[0].reactions).toEqual({ "👍": [c.clientId] });
  });

  it("must be a short text on a message that exists", async () => {
    for (const bad of [
      { value: ["👍"] },
      { value: { length: 1 } },
      { value: "x".repeat(9) },
      { value: "toString" },
      { value: "__proto__" },
      { value: "👍", msgTimestamp: "nope" },
      { value: "👍", msgId: c.clientId },
      { value: "👍", msgId: null },
    ]) {
      b.emit("CMD:addReaction", { ...on, ...bad });
      b.emit("CMD:removeReaction", { ...on, ...bad });
    }
    // Nobody reacted with this one
    b.emit("CMD:removeReaction", { value: "🎉", ...on });
    await app.settle();
    expect(host.heard()).toEqual([]);
    expect(room.chat[0].reactions ?? {}).toEqual({});
  });

  it("a message takes 20 different ones, and one taken back makes room", async () => {
    for (let i = 0; i < 25; i++) {
      b.emit("CMD:addReaction", { value: "r" + i, ...on });
    }
    // One that's there already still works
    c.emit("CMD:addReaction", { value: "r0", ...on });
    await app.settle();
    expect(Object.keys(room.chat[0].reactions!)).toHaveLength(20);
    expect(room.chat[0].reactions!.r0).toEqual([b.clientId, c.clientId]);
    b.emit("CMD:removeReaction", { value: "r1", ...on });
    c.emit("CMD:addReaction", { value: "🎉", ...on });
    await app.settle();
    const values = Object.keys(room.chat[0].reactions!);
    expect(values).toHaveLength(20);
    expect(values).toContain("🎉");
  });
});

describe("deleting, by the host", () => {
  it("one message, one person's, or all of them; everyone gets what's left, and it's saved", async () => {
    await say(host, "h1");
    const b1 = await say(b, "b1");
    await say(b, "b2");
    await say(c, "c1");
    const left = async (data: unknown) => {
      c.clear();
      host.emit("CMD:deleteChatMessages", data);
      await app.advance(5);
      const chat = c.last<ChatMessage[]>("chatinit")!.map((m) => m.msg);
      expect(app.saved(roomId).chat.map((m: ChatMessage) => m.msg)).toEqual(
        chat,
      );
      return chat;
    };
    expect(await left({ author: b.clientId, timestamp: b1.timestamp })).toEqual(
      ["h1", "b2", "c1"],
    );
    expect(await left({ author: b.clientId })).toEqual(["h1", "c1"]);
    expect(await left({})).toEqual([]);
  });
});

// Deleting chat messages: what was deleted must not live on as the quote in someone's reply.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let roomId: string;
let owner: Person;
let guest: Person;
let other: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  roomId = await app.createRoom(browser);
  owner = await app.connect(browser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  other = await app.connect(await app.guest(roomId), roomId);
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

async function say(person: Person, msg: string, to?: ChatMessage) {
  // Messages are told apart by their time
  await app.advance(10);
  person.emit("CMD:chatV2", {
    msg,
    ...(to ? { replyToId: to.id, replyToTimestamp: to.timestamp } : {}),
  });
  await app.settle();
  return person.last<ChatMessage>("REC:chat")!;
}

const chat = () =>
  other
    .last<ChatMessage[]>("chatinit")!
    .map((m) => [m.msg, m.replyToMsg] as const);

it("deleting one message blanks the quote in its replies, also in what's saved", async () => {
  const secret = await say(guest, "my address");
  const fine = await say(guest, "hi all");
  await say(owner, "don't post that", secret);
  await say(owner, "hi", fine);
  owner.emit("CMD:deleteChatMessages", {
    author: secret.id,
    timestamp: secret.timestamp,
  });
  await app.settle();
  expect(chat()).toEqual([
    ["hi all", undefined],
    ["don't post that", ""],
    ["hi", "hi all"],
  ]);
  expect(JSON.stringify(app.saved(roomId).chat)).not.toContain("my address");
});

it("deleting all of someone's messages blanks every quote of theirs", async () => {
  const one = await say(guest, "first secret");
  const two = await say(guest, "second secret");
  const mine = await say(owner, "what?", one);
  await say(other, "stop it", two);
  await say(other, "indeed", mine);
  owner.emit("CMD:deleteChatMessages", { author: guest.clientId });
  await app.settle();
  expect(chat()).toEqual([
    ["what?", ""],
    ["stop it", ""],
    ["indeed", "what?"],
  ]);
  expect(JSON.stringify(app.saved(roomId).chat)).not.toContain("secret");
});

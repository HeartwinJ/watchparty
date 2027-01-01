// The "changed the subtitle offset" chat line, which waits until the offset stops changing.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startApp,
  stopApps,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let owner: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp({ clock: true });
  const browser = await app.owner();
  owner = await app.connect(browser, await app.createRoom(browser));
  owner.emit("CMD:host", "https://example.com/one.mp4");
  await app.settle();
});

afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const offsetLines = () =>
  owner
    .got<ChatMessage>("REC:chat")
    .filter((m) => m.cmd === "subtitleOffset")
    .map((m) => m.msg);

it("is posted once the offset settles", async () => {
  owner.emit("CMD:subtitleOffset", 1);
  owner.emit("CMD:subtitleOffset", 1.5);
  await app.settle();
  expect(offsetLines()).toEqual([]);
  await app.advance(2000);
  expect(offsetLines()).toEqual(["1.5"]);
});

it("is dropped when the video changes first", async () => {
  owner.emit("CMD:subtitleOffset", 1.5);
  await app.settle();
  owner.emit("CMD:host", "https://example.com/two.mp4");
  await app.settle();
  await app.advance(3000);
  expect(offsetLines()).toEqual([]);
  // The next one works as usual
  owner.emit("CMD:subtitleOffset", 2);
  await app.settle();
  await app.advance(2000);
  expect(offsetLines()).toEqual(["2"]);
});

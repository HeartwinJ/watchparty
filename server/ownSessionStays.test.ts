// "Sign out others" and a password change give this browser a new cookie, while its room page keeps the connection it
// opened with the old one: that connection is still this browser's, however often it happens.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMBER_PASSWORD,
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let browser: Browser;
let roomId: string;
let here: Person;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  browser = await app.member("sam");
  roomId = await app.createRoom(browser);
  here = await app.connect(browser, roomId);
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

let password = MEMBER_PASSWORD;
const signOutOthers = async () =>
  expect((await browser.post("/account/signOutOthers")).status).toBe(204);
const changePassword = async () => {
  const newPassword = password + "x";
  const reply = await browser.post("/account/password", {
    currentPassword: password,
    newPassword,
  });
  expect(reply.status).toBe(204);
  password = newPassword;
};
beforeEach(() => {
  password = MEMBER_PASSWORD;
});
const isConnected = async (p: Person) => {
  await app.settle();
  return p.socket.connected;
};

describe("this browser's room stays connected", () => {
  it.each([
    ["signing out others three times", [signOutOthers, signOutOthers]],
    ["changing the password twice", [changePassword, changePassword]],
    ["one after the other", [changePassword, signOutOthers, changePassword]],
  ])("after %s", async (_how, steps) => {
    for (const step of [signOutOthers, ...steps]) {
      const elsewhere = await app.connect(
        await app.signIn("sam", password),
        roomId,
      );
      await step();
      expect(await isConnected(here)).toBe(true);
      expect(await isConnected(elsewhere)).toBe(false);
    }
    here.emit("CMD:host", "https://example.com/a.mp4");
    await app.settle();
    expect(app.room(roomId).video).toBe("https://example.com/a.mp4");
  });
});

it("a tab opened in between, with the newer cookie, stays too", async () => {
  await signOutOthers();
  const tab = await app.connect(browser, roomId);
  await signOutOthers();
  expect([await isConnected(here), await isConnected(tab)]).toEqual([
    true,
    true,
  ]);
});

it("logging out afterwards still ends it", async () => {
  await signOutOthers();
  await browser.post("/logout");
  expect(await isConnected(here)).toBe(false);
});

it("signing out from another device does too", async () => {
  await signOutOthers();
  const other = await app.signIn("sam");
  await other.post("/account/signOutOthers");
  expect(await isConnected(here)).toBe(false);
});

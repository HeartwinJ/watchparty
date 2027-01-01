// Accounts that lose their sessions leave the voice call at once (no "reconnecting" grace period), like a kick.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPasswordReset } from "./utils/passwordResets.ts";
import {
  MEMBER_PASSWORD,
  startApp,
  stopApps,
  type Browser,
  type Person,
  type TestApp,
} from "./test/harness.ts";

let app: TestApp;
let roomId: string;
let ownerBrowser: Browser;
let samBrowser: Browser & { userId: string };
let owner: Person;
let sam: Person;
let guest: Person;

const join = (p: Person) =>
  p.emit("CMD:call", {
    action: "join",
    session: `session-${p.clientId.slice(0, 8)}`,
    muted: false,
    camera: false,
  });
const inCall = (p: Person) =>
  p
    .last<CallState>("REC:callState")!
    .members.map((m) => [m.clientId, m.reconnecting]);

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  app = await startApp();
  ownerBrowser = await app.owner();
  samBrowser = await app.member("sam");
  roomId = await app.createRoom(ownerBrowser);
  owner = await app.connect(ownerBrowser, roomId);
  sam = await app.connect(samBrowser, roomId);
  guest = await app.connect(await app.guest(roomId), roomId);
  for (const p of [owner, sam, guest]) {
    join(p);
    await app.settle();
  }
  expect(inCall(guest)).toHaveLength(3);
});
afterEach(async () => {
  await stopApps();
  vi.restoreAllMocks();
});

const everywhere: [string, () => Promise<unknown>][] = [
  [
    "disabled",
    () =>
      ownerBrowser.patch(`/admin/users/${samBrowser.userId}`, {
        disabled: true,
      }),
  ],
  ["deleted", () => ownerBrowser.delete(`/admin/users/${samBrowser.userId}`)],
  [
    "signed out everywhere",
    () => ownerBrowser.post(`/admin/users/${samBrowser.userId}/signout`),
  ],
  [
    "given a new password by a reset link",
    () =>
      app
        .browser()
        .post(
          `/passwordReset/${createPasswordReset(app.db, samBrowser.userId).token}`,
          { password: "brand-new-password" },
        ),
  ],
];

describe.each(everywhere)("an account that is %s", (_name, act) => {
  it("is out of the call at once, the others stay", async () => {
    guest.clear();
    await act();
    await vi.waitFor(() => expect(sam.socket.connected).toBe(false));
    await app.settle();
    expect(inCall(guest)).toEqual([
      [owner.clientId, false],
      [guest.clientId, false],
    ]);
    // Never shown as reconnecting in between
    for (const state of guest.got<CallState>("REC:callState")) {
      expect(state.members.some((m) => m.reconnecting)).toBe(false);
    }
  });

  it("is out even while it was reconnecting", async () => {
    await app.leave(sam);
    expect(inCall(guest)).toContainEqual([sam.clientId, true]);
    await act();
    await app.settle();
    expect(inCall(guest)).toEqual([
      [owner.clientId, false],
      [guest.clientId, false],
    ]);
  });
});

it.each([
  ["signing out other devices", "/account/signOutOthers", {}],
  [
    "changing the password",
    "/account/password",
    { currentPassword: MEMBER_PASSWORD, newPassword: "brand-new-password" },
  ],
])("%s takes only those out of the call", async (_name, path, body) => {
  const phone = await app.connect(await app.signIn("sam"), roomId);
  join(phone);
  await app.settle();
  expect(inCall(guest)).toHaveLength(4);
  expect((await samBrowser.post(path, body)).status).toBe(204);
  await vi.waitFor(() => expect(phone.socket.connected).toBe(false));
  await app.settle();
  expect(inCall(guest)).toEqual([
    [owner.clientId, false],
    [sam.clientId, false],
    [guest.clientId, false],
  ]);
});

it("a dropped connection still gets its grace period", async () => {
  await app.leave(sam);
  expect(inCall(guest)).toContainEqual([sam.clientId, true]);
});
